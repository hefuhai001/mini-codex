use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::ipc::Channel;
use tauri::State;

use crate::settings::Provider;

/// 记录被用户取消的请求，避免继续把 token 推给前端
#[derive(Default)]
pub struct ChatState {
    cancelled: Mutex<HashSet<String>>,
}

impl ChatState {
    pub(crate) fn reset(&self, id: &str) {
        if let Ok(mut set) = self.cancelled.lock() {
            set.remove(id);
        }
    }

    pub(crate) fn mark(&self, id: &str) {
        if let Ok(mut set) = self.cancelled.lock() {
            set.insert(id.to_string());
        }
    }

    pub(crate) fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled
            .lock()
            .map(|set| set.contains(id))
            .unwrap_or(false)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatTurn {
    pub role: String,
    /// assistant 触发工具调用时 content 可能为空
    #[serde(default)]
    pub content: Option<String>,
    /// assistant 发起的工具调用，原样透传给厂商。
    /// 同时接受 snake_case，避免前后端命名约定不一致时被静默丢弃。
    #[serde(default, alias = "tool_calls")]
    pub tool_calls: Option<Value>,
    /// role = "tool" 时，对应的是哪一次调用
    #[serde(default, alias = "tool_call_id")]
    pub tool_call_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    /// 用于取消本次请求
    pub request_id: String,
    /// 直接带上厂商配置，这样界面上还没保存的改动也能立即生效
    pub provider: Provider,
    pub model: String,
    pub messages: Vec<ChatTurn>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub stream: Option<bool>,
    /// OpenAI 格式的 tools 数组；为 None 时就是普通对话
    #[serde(default)]
    pub tools: Option<Value>,
}

/// 模型请求调用某个工具
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// 原始 JSON 字符串，模型是逐片拼出来的
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum ChatEvent {
    /// 正文增量
    Delta { text: String },
    /// 思维链增量（DeepSeek R1 等会返回 reasoning_content）
    Reasoning { text: String },
    /// 本轮模型要求调用的工具（流结束后一次性给出完整参数）
    ToolCalls { calls: Vec<ToolCall> },
    Done {
        finish_reason: Option<String>,
        usage: Option<Value>,
    },
    Error {
        message: String,
    },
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

/// 统一拼接请求地址，兼容 base_url 结尾带不带斜杠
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

/// 把「可选的 system 前缀 + 对话历史」转成厂商需要的 OpenAI 消息格式。
///
/// 单轮对话（`chat_stream`）和 ReAct 循环（`agent`）都走这里，
/// 保证两条链路发出的消息结构完全一致（尤其是 tool / tool_calls 的字段）。
pub(crate) fn build_turns(system: Option<&str>, turns: &[ChatTurn]) -> Result<Vec<Value>, String> {
    let mut messages: Vec<Value> = Vec::with_capacity(turns.len() + 1);
    if let Some(system) = system.map(str::trim).filter(|s| !s.is_empty()) {
        messages.push(json!({ "role": "system", "content": system }));
    }

    for (index, turn) in turns.iter().enumerate() {
        let text = turn.content.clone().unwrap_or_default();
        let mut message = Map::new();
        message.insert("role".into(), json!(turn.role));

        match turn.role.as_str() {
            // 工具返回：必须带上 tool_call_id，否则厂商会直接 400
            "tool" => {
                let id = turn
                    .tool_call_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        format!(
                            "内部错误：第 {} 条 tool 消息缺少 tool_call_id，已中止请求。\
                             请把这条对话截图反馈一下。",
                            index
                        )
                    })?;
                message.insert("content".into(), json!(text));
                message.insert("tool_call_id".into(), json!(id));
            }
            // 助手发起工具调用：content 允许为 null
            "assistant" if turn.tool_calls.is_some() => {
                message.insert(
                    "content".into(),
                    if text.is_empty() {
                        Value::Null
                    } else {
                        json!(text)
                    },
                );
                message.insert(
                    "tool_calls".into(),
                    turn.tool_calls.clone().unwrap_or(Value::Null),
                );
            }
            _ => {
                message.insert("content".into(), json!(text));
            }
        }

        messages.push(Value::Object(message));
    }

    Ok(messages)
}

fn build_messages(request: &ChatRequest) -> Result<Vec<Value>, String> {
    build_turns(request.system_prompt.as_deref(), &request.messages)
}

/// 把 tools 塞进请求体，没有就用普通对话模式
fn apply_tools(body: &mut Map<String, Value>, request: &ChatRequest) {
    if let Some(tools) = request.tools.as_ref().filter(|t| !t.is_null()) {
        body.insert("tools".into(), tools.clone());
        body.insert("tool_choice".into(), json!("auto"));
    }
}

/// 流式响应里 tool_calls 是按 index 分片到达的，这里做累积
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

/// 从错误响应体里尽量抽出可读信息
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

fn auth_request(builder: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    let key = api_key.trim();
    if key.is_empty() {
        // 本地推理服务（Ollama 等）通常不校验 Key
        builder
    } else {
        builder.bearer_auth(key)
    }
}

#[tauri::command]
pub fn cancel_chat(state: State<'_, ChatState>, request_id: String) {
    state.mark(&request_id);
}

/// 拉取厂商的模型列表（GET /models）
#[tauri::command]
pub async fn list_models(provider: Provider) -> Result<Vec<String>, String> {
    let url = endpoint(&provider.base_url, "models");
    let client = build_client()?;
    let response = auth_request(client.get(&url), &provider.api_key)
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(describe_error(status, &body));
    }

    let value: Value = serde_json::from_str(&body)
        .map_err(|e| format!("响应不是合法 JSON，可能 Base URL 不对：{e}"))?;

    let mut models: Vec<String> = value
        .get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    models.sort();
    models.dedup();

    if models.is_empty() {
        return Err("接口没有返回任何模型，请手动填写模型名".to_string());
    }
    Ok(models)
}

/// 用一次极小的真实请求验证厂商配置是否可用
#[tauri::command]
pub async fn test_provider(provider: Provider, model: String) -> Result<String, String> {
    if model.trim().is_empty() {
        return Err("请先填写模型名".to_string());
    }
    if provider.base_url.trim().is_empty() {
        return Err("请先填写 Base URL".to_string());
    }

    let url = endpoint(&provider.base_url, "chat/completions");
    let body = json!({
        "model": model.trim(),
        "messages": [{ "role": "user", "content": "ping" }],
        "max_tokens": 8,
        "stream": false,
    });

    let client = build_client()?;
    let response = auth_request(client.post(&url).json(&body), &provider.api_key)
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;

    let status = response.status();
    let raw = response.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(describe_error(status, &raw));
    }

    let value: Value = serde_json::from_str(&raw).map_err(|e| format!("响应解析失败：{e}"))?;
    let reply = value
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .unwrap_or("(空回复)");

    Ok(format!("连接正常，模型返回：{}", truncate(reply, 60)))
}

fn send_event(channel: &Channel<ChatEvent>, event: ChatEvent) {
    let _ = channel.send(event);
}

/// 非流式：一次性拿完整结果再推给前端
async fn run_once(
    client: &reqwest::Client,
    request: &ChatRequest,
    on_event: &Channel<ChatEvent>,
) -> Result<(), String> {
    let url = endpoint(&request.provider.base_url, "chat/completions");

    let mut body = Map::new();
    body.insert("model".into(), json!(request.model));
    body.insert("messages".into(), json!(build_messages(request)?));
    body.insert("stream".into(), json!(false));
    apply_tools(&mut body, request);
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
    let raw = response.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(describe_error(status, &raw));
    }

    let value: Value = serde_json::from_str(&raw).map_err(|e| format!("响应解析失败：{e}"))?;
    if let Some(message) = value.pointer("/error/message").and_then(Value::as_str) {
        return Err(message.to_string());
    }

    if let Some(calls) = value
        .pointer("/choices/0/message/tool_calls")
        .and_then(Value::as_array)
    {
        let list: Vec<ToolCall> = calls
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
            .collect();
        if !list.is_empty() {
            send_event(on_event, ChatEvent::ToolCalls { calls: list });
        }
    }

    if let Some(reasoning) = value
        .pointer("/choices/0/message/reasoning_content")
        .or_else(|| value.pointer("/choices/0/message/reasoning"))
        .and_then(Value::as_str)
    {
        if !reasoning.is_empty() {
            send_event(
                on_event,
                ChatEvent::Reasoning {
                    text: reasoning.to_string(),
                },
            );
        }
    }

    let content = value
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !content.is_empty() {
        send_event(
            on_event,
            ChatEvent::Delta {
                text: content.to_string(),
            },
        );
    }

    send_event(
        on_event,
        ChatEvent::Done {
            finish_reason: value
                .pointer("/choices/0/finish_reason")
                .and_then(Value::as_str)
                .map(str::to_string),
            usage: value.get("usage").filter(|u| !u.is_null()).cloned(),
        },
    );

    Ok(())
}

/// 流式：逐块推送 SSE 增量
async fn run_stream(
    client: &reqwest::Client,
    state: &ChatState,
    request: &ChatRequest,
    on_event: &Channel<ChatEvent>,
) -> Result<(), String> {
    let url = endpoint(&request.provider.base_url, "chat/completions");

    let mut body = Map::new();
    body.insert("model".into(), json!(request.model));
    body.insert("messages".into(), json!(build_messages(request)?));
    body.insert("stream".into(), json!(true));
    apply_tools(&mut body, request);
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

    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();
    let mut finish_reason: Option<String> = None;
    let mut usage: Option<Value> = None;
    let mut got_done_marker = false;
    let mut tool_calls: BTreeMap<usize, PartialToolCall> = BTreeMap::new();

    'outer: while let Some(chunk) = stream.next().await {
        if state.is_cancelled(&request.request_id) {
            break;
        }

        let chunk = chunk.map_err(|e| format!("读取响应流失败：{e}"))?;
        buffer.extend_from_slice(&chunk);

        // SSE 事件之间以空行分隔
        while let Some(position) = find_subslice(&buffer, b"\n\n") {
            let raw_event: Vec<u8> = buffer.drain(..position + 2).collect();
            let text = String::from_utf8_lossy(&raw_event);

            for line in text.lines() {
                let line = line.trim_start_matches('\u{feff}').trim();
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data.is_empty() {
                    continue;
                }
                if data == "[DONE]" {
                    got_done_marker = true;
                    break 'outer;
                }

                let Ok(value) = serde_json::from_str::<Value>(data) else {
                    continue;
                };

                if let Some(message) = value.pointer("/error/message").and_then(Value::as_str) {
                    return Err(message.to_string());
                }
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    return Err(error.to_string());
                }

                if let Some(text) = value
                    .pointer("/choices/0/delta/content")
                    .and_then(Value::as_str)
                {
                    if !text.is_empty() {
                        send_event(
                            on_event,
                            ChatEvent::Delta {
                                text: text.to_string(),
                            },
                        );
                    }
                }

                accumulate_tool_calls(&value, &mut tool_calls);

                if let Some(text) = value
                    .pointer("/choices/0/delta/reasoning_content")
                    .or_else(|| value.pointer("/choices/0/delta/reasoning"))
                    .and_then(Value::as_str)
                {
                    if !text.is_empty() {
                        send_event(
                            on_event,
                            ChatEvent::Reasoning {
                                text: text.to_string(),
                            },
                        );
                    }
                }

                if let Some(reason) = value
                    .pointer("/choices/0/finish_reason")
                    .and_then(Value::as_str)
                {
                    finish_reason = Some(reason.to_string());
                }
                if let Some(found) = value.get("usage").filter(|u| !u.is_null()) {
                    usage = Some(found.clone());
                }
            }
        }
    }

    // 流结束后把累积完整的工具调用一次性推给前端
    let calls = finish_tool_calls(tool_calls);
    if !calls.is_empty() {
        send_event(on_event, ChatEvent::ToolCalls { calls });
    }

    if state.is_cancelled(&request.request_id) {
        state.reset(&request.request_id);
        send_event(
            on_event,
            ChatEvent::Done {
                finish_reason: Some("cancelled".to_string()),
                usage: None,
            },
        );
        return Ok(());
    }

    send_event(
        on_event,
        ChatEvent::Done {
            finish_reason: finish_reason.or_else(|| {
                if got_done_marker {
                    None
                } else {
                    Some("eof".to_string())
                }
            }),
            usage,
        },
    );

    Ok(())
}

#[tauri::command]
pub async fn chat_stream(
    state: State<'_, ChatState>,
    request: ChatRequest,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    if request.provider.base_url.trim().is_empty() {
        return Err("请先在设置里填写该厂商的 Base URL".to_string());
    }
    if request.model.trim().is_empty() {
        return Err("还没有选择模型".to_string());
    }

    state.reset(&request.request_id);

    let client = build_client()?;
    let result = if request.stream.unwrap_or(true) {
        run_stream(&client, &state, &request, &on_event).await
    } else {
        run_once(&client, &request, &on_event).await
    };

    if let Err(message) = &result {
        send_event(
            &on_event,
            ChatEvent::Error {
                message: message.clone(),
            },
        );
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request_with(messages: Value) -> ChatRequest {
        serde_json::from_value(json!({
            "requestId": "req-1",
            "provider": {
                "id": "p1",
                "name": "DeepSeek",
                "baseUrl": "https://api.deepseek.com/v1",
                "apiKey": "sk-test",
                "models": ["deepseek-chat"]
            },
            "model": "deepseek-chat",
            "messages": messages,
            "temperature": 0.7,
            "maxTokens": null,
            "systemPrompt": null,
            "stream": true
        }))
        .expect("请求 JSON 应该能解析")
    }

    /// 回归测试：前端用 camelCase 发 toolCalls / toolCallId，
    /// 曾经因为 serde 期望 camelCase 但它们写成 snake_case 而被静默丢弃，
    /// 导致发给厂商的 tool 消息缺少 tool_call_id，直接 400。
    #[test]
    fn keeps_tool_fields_from_camel_case_input() {
        let request = request_with(json!([
            { "role": "user", "content": "帮我建个文件" },
            {
                "role": "assistant",
                "content": null,
                "toolCalls": [{
                    "id": "call_abc",
                    "type": "function",
                    "function": { "name": "list_dir", "arguments": "{}" }
                }]
            },
            { "role": "tool", "toolCallId": "call_abc", "content": "共 4 项" }
        ]));

        let messages = build_messages(&request).expect("应该构建成功");

        assert_eq!(messages.len(), 3);
        assert_eq!(messages[1]["tool_calls"][0]["id"], json!("call_abc"));
        assert_eq!(messages[1]["content"], Value::Null);
        assert_eq!(messages[2]["role"], json!("tool"));
        assert_eq!(messages[2]["tool_call_id"], json!("call_abc"));
    }

    /// snake_case 仍然兼容（alias 生效）
    #[test]
    fn still_accepts_snake_case() {
        let request = request_with(json!([
            { "role": "tool", "tool_call_id": "call_xyz", "content": "ok" }
        ]));
        let messages = build_messages(&request).expect("alias 应该生效");
        assert_eq!(messages[0]["tool_call_id"], json!("call_xyz"));
    }

    /// 缺字段时给出明确的中文错误，而不是让厂商返回晦涩的 400
    #[test]
    fn reports_missing_tool_call_id() {
        let request = request_with(json!([{ "role": "tool", "content": "结果" }]));
        let error = build_messages(&request).expect_err("应该报错");
        assert!(
            error.contains("tool_call_id"),
            "错误信息应指出缺失字段，实际是：{error}"
        );
    }

    #[test]
    fn puts_system_prompt_first() {
        let mut request = request_with(json!([{ "role": "user", "content": "hi" }]));
        request.system_prompt = Some("你是助手".into());
        let messages = build_messages(&request).unwrap();
        assert_eq!(messages[0]["role"], json!("system"));
        assert_eq!(messages[0]["content"], json!("你是助手"));
        assert_eq!(messages[1]["role"], json!("user"));
    }
}
