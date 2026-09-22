//! ReAct 主循环：思考 → 行动 → 观察，直到模型给出最终答复。
//!
//! 循环完全跑在后端，前端只负责把事件画出来。
//! 这样即便界面短暂卡顿、或者任务本身有很多步，也不会打断执行。

use std::collections::BTreeMap;
use std::time::Duration;

use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tauri::ipc::Channel;

use super::event::{self, AgentEvent};
use super::mode::AgentMode;
use super::prompt;
use super::registry::{self, ToolContext};
use crate::llm::{build_turns, ChatState, ChatTurn, ToolCall};
use crate::mcp::{self, McpBinding};
use crate::settings::{McpServer, Provider};

/// 默认轮次上限，与设置里的默认值保持一致
const DEFAULT_MAX_TURNS: u32 = 12;
/// 上下文超过这个体量就折叠较早的工具输出
const CONTEXT_CHAR_BUDGET: usize = 120_000;
/// 折叠时始终保留最近多少条消息
const CONTEXT_KEEP_TAIL: usize = 12;

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunRequest {
    /// 用于取消本次执行
    pub request_id: String,
    pub provider: Provider,
    pub model: String,
    /// 已经发生过的一段对话（含本次用户输入）
    #[serde(default)]
    pub messages: Vec<ChatTurn>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// 用户在设置里写的自定义提示词，会拼在 ReAct 说明前面
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default = "default_true")]
    pub stream: bool,
    /// agent | plan | readonly
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub max_turns: Option<u32>,
    /// 工作空间根目录，空表示未选择
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub shell: Option<String>,
    /// 用户配置的外部 MCP 服务；只有 enabled 的会被连接
    #[serde(default)]
    pub mcp_servers: Vec<McpServer>,
}

/// 单轮请求的结果
struct Completion {
    text: String,
    tool_calls: Vec<ToolCall>,
    finish_reason: Option<String>,
    usage: Option<Value>,
}

pub async fn run(
    state: &ChatState,
    request: AgentRunRequest,
    channel: &Channel<AgentEvent>,
) -> Result<(), String> {
    let mode = AgentMode::parse(&request.mode);
    let max_turns = request
        .max_turns
        .unwrap_or(DEFAULT_MAX_TURNS)
        .clamp(1, 40) as usize;
    let workspace = request.workspace.clone().unwrap_or_default();
    let shell = request
        .shell
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "auto".to_string());

    // 连接启用的 MCP 服务并登记它们的工具；失败的服务只提示、不阻断本次任务
    let (mcp_bindings, mcp_failures) = load_mcp_tools(&request.mcp_servers).await;
    for failure in mcp_failures {
        event::send(channel, AgentEvent::Notice { text: failure });
    }

    let system = prompt::build_system_prompt(
        request.system_prompt.as_deref().unwrap_or(""),
        &workspace,
        mode,
        mcp_bindings.len(),
    );
    let mut messages = build_turns(Some(&system), &request.messages)?;

    let ctx = ToolContext {
        workspace: &workspace,
        shell: &shell,
        mcp: &mcp_bindings,
    };
    // 内置工具依赖工作空间；MCP 工具不依赖，所以只要有一方可用就暴露 tools
    let tools = if workspace.trim().is_empty() && mcp_bindings.is_empty() {
        None
    } else {
        Some(registry::schemas(mode, &mcp_bindings))
    };

    let client = build_client()?;
    let mut turns_used = 0usize;
    let mut finish_reason: Option<String> = None;
    let mut usage: Option<Value> = None;

    for turn in 0..max_turns {
        if state.is_cancelled(&request.request_id) {
            break;
        }
        turns_used = turn + 1;

        event::send(
            channel,
            AgentEvent::Step {
                turn: turns_used,
                max_turns,
                mode: mode.as_str().to_string(),
            },
        );

        let completion = stream_turn(
            &client,
            &request,
            &messages,
            tools.as_ref(),
            channel,
            state,
        )
        .await?;

        if completion.finish_reason.is_some() {
            finish_reason = completion.finish_reason.clone();
        }
        if completion.usage.is_some() {
            usage = completion.usage.clone();
        }

        if state.is_cancelled(&request.request_id) {
            break;
        }
        // 没有工具调用 → 模型已经给出最终回答
        if completion.tool_calls.is_empty() {
            break;
        }

        messages.push(json!({
            "role": "assistant",
            "content": if completion.text.trim().is_empty() {
                Value::Null
            } else {
                json!(completion.text)
            },
            "tool_calls": completion
                .tool_calls
                .iter()
                .map(|call| json!({
                    "id": call.id,
                    "type": "function",
                    "function": { "name": call.name, "arguments": call.arguments },
                }))
                .collect::<Vec<_>>(),
        }));

        for call in &completion.tool_calls {
            if state.is_cancelled(&request.request_id) {
                break;
            }

            event::send(
                channel,
                AgentEvent::ToolStart {
                    call_id: call.id.clone(),
                    name: call.name.clone(),
                    args: call.arguments.clone(),
                },
            );

            // 参数不是合法 JSON 时按空对象处理，由工具本身报「缺少参数」
            let parsed = serde_json::from_str::<Value>(&call.arguments).unwrap_or_else(|_| json!({}));
            let outcome = registry::execute(mode, &call.name, &parsed, &ctx).await;

            event::send(
                channel,
                AgentEvent::ToolEnd {
                    call_id: call.id.clone(),
                    name: call.name.clone(),
                    status: outcome.status.as_str().to_string(),
                    output: outcome.output.clone(),
                    error: outcome.error.clone(),
                    change: outcome.change.clone(),
                },
            );

            messages.push(json!({
                "role": "tool",
                "tool_call_id": call.id,
                "content": outcome.output,
            }));
        }

        if state.is_cancelled(&request.request_id) {
            break;
        }

        if let Some(note) = compact(&mut messages) {
            event::send(channel, AgentEvent::Notice { text: note });
        }

        if turn + 1 == max_turns {
            event::send(
                channel,
                AgentEvent::Notice {
                    text: format!(
                        "已达到单次提问的轮次上限（{max_turns} 轮），先停在这里。可以继续追问让我接着做。"
                    ),
                },
            );
        }
    }

    let stopped = state.is_cancelled(&request.request_id);
    if stopped {
        state.reset(&request.request_id);
    }

    event::send(
        channel,
        AgentEvent::Done {
            finish_reason: if stopped {
                Some("cancelled".to_string())
            } else {
                finish_reason
            },
            usage,
            turns: turns_used,
            stopped,
            mode: mode.as_str().to_string(),
        },
    );

    Ok(())
}

/* --------------------------------------------------------------------- */
/* MCP 工具登记                                                           */
/* --------------------------------------------------------------------- */

/// 连接所有启用的 MCP 服务，把它们的工具登记成后端可执行的绑定。
///
/// 各服务并发握手，单个服务失败只记一条提示，不影响其它服务与内置工具。
async fn load_mcp_tools(servers: &[McpServer]) -> (Vec<McpBinding>, Vec<String>) {
    let enabled: Vec<McpServer> = servers
        .iter()
        .filter(|server| server.enabled)
        .cloned()
        .collect();

    if enabled.is_empty() {
        return (Vec::new(), Vec::new());
    }

    let probed = futures_util::future::join_all(enabled.into_iter().map(|server| async move {
        let tools = mcp::list_tools(&server).await;
        (server, tools)
    }))
    .await;

    let mut bindings: Vec<McpBinding> = Vec::new();
    let mut failures: Vec<String> = Vec::new();
    let mut used_slugs: Vec<String> = Vec::new();

    for (server, result) in probed {
        let label = mcp::display_name(&server);
        match result {
            Ok(tools) => {
                let slug = unique_slug(&label, &mut used_slugs);
                for tool in tools {
                    bindings.push(mcp::build_binding(&server, &slug, tool));
                }
            }
            Err(message) => failures.push(format!(
                "MCP 服务「{label}」连接失败：{message}（本次任务将跳过它的工具）"
            )),
        }
    }

    (bindings, failures)
}

/// 服务重名时给 slug 加序号，避免不同服务的工具撞名
fn unique_slug(label: &str, used: &mut Vec<String>) -> String {
    let base = mcp::slugify(label);
    let mut candidate = base.clone();
    let mut index = 2;
    while used.contains(&candidate) {
        candidate = format!("{base}{index}");
        index += 1;
    }
    used.push(candidate.clone());
    candidate
}

/* --------------------------------------------------------------------- */
/* 单轮请求                                                               */
/* --------------------------------------------------------------------- */

async fn stream_turn(
    client: &reqwest::Client,
    request: &AgentRunRequest,
    messages: &[Value],
    tools: Option<&Value>,
    channel: &Channel<AgentEvent>,
    state: &ChatState,
) -> Result<Completion, String> {
    let url = endpoint(&request.provider.base_url, "chat/completions");

    let mut body = Map::new();
    body.insert("model".into(), json!(request.model));
    body.insert("messages".into(), Value::Array(messages.to_vec()));
    body.insert("stream".into(), json!(request.stream));
    if let Some(tools) = tools.filter(|value| !value.is_null()) {
        body.insert("tools".into(), tools.clone());
        body.insert("tool_choice".into(), json!("auto"));
    }
    if let Some(temperature) = request.temperature {
        body.insert("temperature".into(), json!(temperature));
    }
    if let Some(max_tokens) = request.max_tokens {
        body.insert("max_tokens".into(), json!(max_tokens));
    }

    let response = auth_request(
        client.post(&url).json(&Value::Object(body)),
        &request.provider.api_key,
    )
    .send()
    .await
    .map_err(|e| format!("请求失败：{e}"))?;

    let status = response.status();
    if !status.is_success() {
        let raw = response.text().await.unwrap_or_default();
        return Err(describe_error(status, &raw));
    }

    if request.stream {
        read_stream(response, channel, state, &request.request_id).await
    } else {
        read_once(response, channel).await
    }
}

/// 流式：边收边把增量推给前端
async fn read_stream(
    response: reqwest::Response,
    channel: &Channel<AgentEvent>,
    state: &ChatState,
    request_id: &str,
) -> Result<Completion, String> {
    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();
    let mut text = String::new();
    let mut finish_reason: Option<String> = None;
    let mut usage: Option<Value> = None;
    let mut partials: BTreeMap<usize, PartialToolCall> = BTreeMap::new();
    let mut done_marker = false;

    'outer: while let Some(chunk) = stream.next().await {
        if state.is_cancelled(request_id) {
            break;
        }

        let chunk = chunk.map_err(|e| format!("读取响应流失败：{e}"))?;
        buffer.extend_from_slice(&chunk);

        while let Some(position) = find_subslice(&buffer, b"\n\n") {
            let raw_event: Vec<u8> = buffer.drain(..position + 2).collect();
            let raw_text = String::from_utf8_lossy(&raw_event);

            for line in raw_text.lines() {
                let line = line.trim_start_matches('\u{feff}').trim();
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data.is_empty() {
                    continue;
                }
                if data == "[DONE]" {
                    done_marker = true;
                    break 'outer;
                }

                let Ok(value) = serde_json::from_str::<Value>(data) else {
                    continue;
                };

                if let Some(message) = value.pointer("/error/message").and_then(Value::as_str) {
                    return Err(message.to_string());
                }

                if let Some(part) = value
                    .pointer("/choices/0/delta/content")
                    .and_then(Value::as_str)
                {
                    if !part.is_empty() {
                        text.push_str(part);
                        event::send(channel, AgentEvent::Delta { text: part.to_string() });
                    }
                }

                if let Some(part) = value
                    .pointer("/choices/0/delta/reasoning_content")
                    .or_else(|| value.pointer("/choices/0/delta/reasoning"))
                    .and_then(Value::as_str)
                {
                    if !part.is_empty() {
                        event::send(
                            channel,
                            AgentEvent::Reasoning {
                                text: part.to_string(),
                            },
                        );
                    }
                }

                accumulate_tool_calls(&value, &mut partials);

                if let Some(reason) = value
                    .pointer("/choices/0/finish_reason")
                    .and_then(Value::as_str)
                {
                    finish_reason = Some(reason.to_string());
                }
                if let Some(found) = value.get("usage").filter(|value| !value.is_null()) {
                    usage = Some(found.clone());
                }
            }
        }
    }

    if finish_reason.is_none() && !done_marker {
        finish_reason = Some("eof".to_string());
    }

    Ok(Completion {
        text,
        tool_calls: finish_tool_calls(partials),
        finish_reason,
        usage,
    })
}

/// 非流式：一次性拿完整结果再拆分推送
async fn read_once(
    response: reqwest::Response,
    channel: &Channel<AgentEvent>,
) -> Result<Completion, String> {
    let raw = response.text().await.unwrap_or_default();
    let value: Value = serde_json::from_str(&raw).map_err(|e| format!("响应解析失败：{e}"))?;

    if let Some(message) = value.pointer("/error/message").and_then(Value::as_str) {
        return Err(message.to_string());
    }

    if let Some(reasoning) = value
        .pointer("/choices/0/message/reasoning_content")
        .or_else(|| value.pointer("/choices/0/message/reasoning"))
        .and_then(Value::as_str)
    {
        if !reasoning.is_empty() {
            event::send(
                channel,
                AgentEvent::Reasoning {
                    text: reasoning.to_string(),
                },
            );
        }
    }

    let text = value
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if !text.is_empty() {
        event::send(
            channel,
            AgentEvent::Delta {
                text: text.clone(),
            },
        );
    }

    let tool_calls = value
        .pointer("/choices/0/message/tool_calls")
        .and_then(Value::as_array)
        .map(|calls| {
            calls
                .iter()
                .filter_map(|call| {
                    let name = call.pointer("/function/name").and_then(Value::as_str)?;
                    Some(ToolCall {
                        id: call
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("call_unknown")
                            .to_string(),
                        name: name.to_string(),
                        arguments: call
                            .pointer("/function/arguments")
                            .and_then(Value::as_str)
                            .unwrap_or("{}")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(Completion {
        text,
        tool_calls,
        finish_reason: value
            .pointer("/choices/0/finish_reason")
            .and_then(Value::as_str)
            .map(str::to_string),
        usage: value.get("usage").filter(|value| !value.is_null()).cloned(),
    })
}

/* --------------------------------------------------------------------- */
/* 上下文压缩                                                             */
/* --------------------------------------------------------------------- */

/// 长任务跑久了消息会很长。这里只把较早的工具输出折叠掉，
/// 不动消息结构（assistant 的 tool_calls 与 tool 结果必须成对出现，否则厂商会 400）。
fn compact(messages: &mut [Value]) -> Option<String> {
    let total: usize = messages.iter().map(|message| message.to_string().len()).sum();
    if total <= CONTEXT_CHAR_BUDGET {
        return None;
    }

    let keep_from = messages.len().saturating_sub(CONTEXT_KEEP_TAIL);
    let mut folded = 0usize;
    for message in messages.iter_mut().take(keep_from) {
        if message.get("role").and_then(Value::as_str) != Some("tool") {
            continue;
        }
        let long = message
            .get("content")
            .and_then(Value::as_str)
            .map(|content| content.chars().count() > 400)
            .unwrap_or(false);
        if long {
            message["content"] = json!("[较早的工具结果已省略，如仍需要请重新调用该工具]");
            folded += 1;
        }
    }

    if folded == 0 {
        None
    } else {
        Some(format!(
            "上下文较长，已省略 {folded} 条较早的工具结果，避免超出模型窗口。"
        ))
    }
}

/* --------------------------------------------------------------------- */
/* HTTP / SSE 小工具                                                      */
/* --------------------------------------------------------------------- */

#[derive(Default)]
struct PartialToolCall {
    id: String,
    name: String,
    arguments: String,
}

fn accumulate_tool_calls(chunk: &Value, buffer: &mut BTreeMap<usize, PartialToolCall>) {
    let Some(calls) = chunk
        .pointer("/choices/0/delta/tool_calls")
        .and_then(Value::as_array)
    else {
        return;
    };

    for call in calls {
        let index = call.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
        let entry = buffer.entry(index).or_default();

        if let Some(id) = call.get("id").and_then(Value::as_str) {
            if !id.is_empty() {
                entry.id = id.to_string();
            }
        }
        if let Some(name) = call.pointer("/function/name").and_then(Value::as_str) {
            if !name.is_empty() && !entry.name.ends_with(name) {
                entry.name.push_str(name);
            }
        }
        if let Some(args) = call.pointer("/function/arguments").and_then(Value::as_str) {
            entry.arguments.push_str(args);
        }
    }
}

fn finish_tool_calls(buffer: BTreeMap<usize, PartialToolCall>) -> Vec<ToolCall> {
    buffer
        .into_values()
        .filter(|call| !call.name.is_empty())
        .map(|call| ToolCall {
            id: if call.id.is_empty() {
                format!("call_{}", call.name)
            } else {
                call.id
            },
            name: call.name,
            arguments: if call.arguments.trim().is_empty() {
                "{}".to_string()
            } else {
                call.arguments
            },
        })
        .collect()
}

fn endpoint(base_url: &str, path: &str) -> String {
    format!("{}/{}", base_url.trim().trim_end_matches('/'), path)
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))
}

fn auth_request(builder: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    let key = api_key.trim();
    if key.is_empty() {
        // 本地推理服务（Ollama 等）通常不校验 Key
        builder
    } else {
        builder.bearer_auth(key)
    }
}

fn describe_error(status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        if let Some(message) = value
            .pointer("/error/message")
            .or_else(|| value.get("message"))
            .and_then(Value::as_str)
        {
            return format!("{status} - {message}");
        }
    }
    let detail = truncate(body, 400);
    if detail.is_empty() {
        format!("{status}")
    } else {
        format!("{status} - {detail}")
    }
}

fn truncate(input: &str, max: usize) -> String {
    let trimmed = input.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let cut: String = trimmed.chars().take(max).collect();
    format!("{cut}…")
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_only_old_tool_outputs() {
        let mut messages: Vec<Value> = Vec::new();
        messages.push(json!({ "role": "system", "content": "sys" }));
        messages.push(json!({ "role": "user", "content": "做点事" }));
        for index in 0..40 {
            messages.push(json!({
                "role": "assistant",
                "content": null,
                "tool_calls": [{ "id": format!("call_{index}"), "type": "function",
                                 "function": { "name": "read_file", "arguments": "{}" } }],
            }));
            messages.push(json!({
                "role": "tool",
                "tool_call_id": format!("call_{index}"),
                "content": "x".repeat(5_000),
            }));
        }

        let note = compact(&mut messages).expect("应该触发折叠");
        assert!(note.contains("省略"));

        // 结构不变：assistant 的 tool_calls 仍然有配对的 tool 消息
        for (index, message) in messages.iter().enumerate() {
            if message.get("tool_calls").is_some() {
                assert!(messages[index + 1].get("tool_call_id").is_some());
            }
            assert_eq!(message.get("role").and_then(Value::as_str) != Some("tool") || message.get("tool_call_id").is_some(), true);
        }
        // 最近的消息保持原样
        assert!(messages.last().unwrap()["content"].as_str().unwrap().len() > 400);
    }

    #[test]
    fn skips_compaction_when_small() {
        let mut messages = vec![json!({ "role": "user", "content": "hi" })];
        assert!(compact(&mut messages).is_none());
    }
}
