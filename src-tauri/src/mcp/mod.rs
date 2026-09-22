//! MCP（Model Context Protocol）客户端。
//!
//! 目标是把用户配置的 MCP 服务里的工具，动态接进后端 ReAct 循环，
//! 让模型像调用内置工具一样调用它们。
//!
//! 支持两种传输：
//! - `http`：Streamable HTTP。JSON-RPC 走 POST，响应可能是 `application/json`，
//!   也可能是 `text/event-stream`（此时从 SSE 里挑出 id 匹配的那条）。
//! - `stdio`：拉起本地子进程，用换行分隔的 JSON-RPC 通信。
//!
//! 每次调用都会新建一个会话（`initialize` → `notifications/initialized` → 真正的请求）。
//! 这样后端完全无状态，不必维护跨请求的连接池、也不会因为进程残留而泄漏；
//! 代价是每次多两次握手的往返，对本地服务可以接受。

mod http;
mod stdio;

use serde::Serialize;
use serde_json::{json, Value};

use crate::settings::McpServer;

/// 客户端声明的协议版本。服务端不支持时会回它自己的版本，我们不做强校验。
pub const PROTOCOL_VERSION: &str = "2025-06-18";

/// 一次 `tools/list` 拿回来的工具定义
#[derive(Debug, Clone)]
pub struct McpTool {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

/// 一次 `tools/call` 的结果
#[derive(Debug, Clone)]
pub struct McpCallResult {
    pub text: String,
    /// 服务端标记 `isError`，或者是协议层返回了错误
    pub is_error: bool,
}

/// 一个已经登记到模型工具表里的 MCP 工具
#[derive(Debug, Clone)]
pub struct McpBinding {
    /// 对模型暴露的函数名：`mcp__<服务 slug>__<工具名>`
    pub exposed: String,
    pub server: McpServer,
    /// 服务端原始工具名
    pub tool: String,
    /// 该服务是否允许在只读 / 规划模式下调用
    pub read_only: bool,
    /// 喂给模型的 OpenAI tools schema
    pub schema: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTestResult {
    pub server_name: String,
    pub server_version: String,
    pub protocol_version: String,
    pub instructions: String,
    pub tools: Vec<McpToolInfo>,
}

fn is_stdio(server: &McpServer) -> bool {
    server.transport.trim().eq_ignore_ascii_case("stdio")
}

/// 服务展示名：优先用用户填的名字，没填就退回地址 / 命令
pub fn display_name(server: &McpServer) -> String {
    let name = server.name.trim();
    if !name.is_empty() {
        return name.to_string();
    }
    if is_stdio(server) {
        let command = server.command.trim();
        if command.is_empty() {
            "未命名 MCP 服务".to_string()
        } else {
            command.to_string()
        }
    } else if server.url.trim().is_empty() {
        "未命名 MCP 服务".to_string()
    } else {
        server.url.trim().to_string()
    }
}

/// 把服务名压成能放进函数名的 slug：只保留 [a-z0-9_]
pub fn slugify(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "server".to_string()
    } else {
        trimmed.chars().take(24).collect()
    }
}

/// 工具名清洗：OpenAI 只接受 `[a-zA-Z0-9_-]`
fn sanitize_tool(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "tool".to_string()
    } else {
        cleaned
    }
}

/// 组装一个 MCP 工具的绑定与 schema
pub fn build_binding(server: &McpServer, slug: &str, tool: McpTool) -> McpBinding {
    let tool_name = sanitize_tool(&tool.name);
    let mut exposed = format!("mcp__{slug}__{tool_name}");
    // 函数名有 64 字符上限，超了就从尾部截断
    if exposed.chars().count() > 64 {
        exposed = exposed.chars().take(64).collect();
    }

    let description = tool.description.trim();
    let description = if description.is_empty() {
        format!("MCP 服务「{}」提供的工具。", display_name(server))
    } else {
        format!("[MCP · {}] {}", display_name(server), description)
    };

    let mut schema = tool.input_schema;
    if !schema.is_object() {
        schema = json!({ "type": "object" });
    }
    if schema.get("type").is_none() {
        schema["type"] = json!("object");
    }

    McpBinding {
        exposed: exposed.clone(),
        server: server.clone(),
        tool: tool.name,
        read_only: server.read_only,
        schema: json!({
            "type": "function",
            "function": {
                "name": exposed,
                "description": description,
                "parameters": schema,
            }
        }),
    }
}

/// 握手并拉取工具列表，同时把服务端自报的信息带回来（用于「测试连接」）。
pub async fn probe(server: &McpServer) -> Result<(Value, Vec<McpTool>), String> {
    if is_stdio(server) {
        let owned = server.clone();
        tokio::task::spawn_blocking(move || stdio::probe(&owned))
            .await
            .map_err(|e| format!("MCP 子进程任务失败：{e}"))?
    } else {
        http::probe(server).await
    }
}

/// 拉取某个服务的工具列表
pub async fn list_tools(server: &McpServer) -> Result<Vec<McpTool>, String> {
    Ok(probe(server).await?.1)
}

/// 调用某个服务上的工具
pub async fn call_tool(
    server: &McpServer,
    tool: &str,
    args: &Value,
) -> Result<McpCallResult, String> {
    if is_stdio(server) {
        let owned = server.clone();
        let tool = tool.to_string();
        let args = args.clone();
        tokio::task::spawn_blocking(move || stdio::call_tool(&owned, &tool, &args))
            .await
            .map_err(|e| format!("MCP 子进程任务失败：{e}"))?
    } else {
        http::call_tool(server, tool, args).await
    }
}

/// 「测试连接」：返回服务信息与工具清单
#[tauri::command]
pub async fn mcp_test_server(server: McpServer) -> Result<McpTestResult, String> {
    let (info, tools) = probe(&server).await?;
    let server_info = info.get("serverInfo").cloned().unwrap_or(Value::Null);

    Ok(McpTestResult {
        server_name: server_info
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        server_version: server_info
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        protocol_version: info
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or(PROTOCOL_VERSION)
            .to_string(),
        instructions: info
            .get("instructions")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        tools: tools
            .into_iter()
            .map(|tool| McpToolInfo {
                name: tool.name,
                description: tool.description,
                read_only: server.read_only,
            })
            .collect(),
    })
}

/* --------------------------------------------------------------------- */
/* 两种传输共用的解析逻辑                                                  */
/* --------------------------------------------------------------------- */

/// 从 `tools/list` 的结果里取出工具
pub(crate) fn parse_tools(result: &Value) -> Vec<McpTool> {
    result
        .get("tools")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get("name").and_then(Value::as_str)?.to_string();
                    Some(McpTool {
                        name,
                        description: item
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        input_schema: item
                            .get("inputSchema")
                            .cloned()
                            .unwrap_or_else(|| json!({ "type": "object" })),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 把 `tools/call` 的结果摊平成给模型看的文本
pub(crate) fn parse_call_result(result: &Value) -> McpCallResult {
    let is_error = result
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut parts: Vec<String> = Vec::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for item in content {
            match item.get("type").and_then(Value::as_str) {
                Some("text") => {
                    if let Some(text) = item.get("text").and_then(Value::as_str) {
                        parts.push(text.to_string());
                    }
                }
                Some("resource") => {
                    if let Some(text) = item.pointer("/resource/text").and_then(Value::as_str) {
                        parts.push(text.to_string());
                    } else {
                        parts.push(item.to_string());
                    }
                }
                _ => parts.push(item.to_string()),
            }
        }
    }

    if let Some(structured) = result.get("structuredContent").filter(|value| !value.is_null()) {
        parts.push(format!(
            "structuredContent:\n{}",
            serde_json::to_string_pretty(structured).unwrap_or_default()
        ));
    }

    if parts.is_empty() {
        parts.push(if is_error {
            "MCP 工具返回了错误，但没有附带说明。".to_string()
        } else {
            "（MCP 工具没有任何输出）".to_string()
        });
    }

    McpCallResult {
        text: parts.join("\n\n"),
        is_error,
    }
}

/// 从一条 JSON-RPC 消息里取出 result；有 error 则转成 Err。
pub(crate) fn pick(message: Value, id: u64) -> Result<Value, String> {
    let target = match message {
        Value::Array(items) => items
            .into_iter()
            .find(|item| item.get("id").and_then(Value::as_u64) == Some(id)),
        other => Some(other),
    };

    let Some(message) = target else {
        return Err("MCP 响应里没有匹配的请求 id".to_string());
    };

    if let Some(error) = message.get("error") {
        let text = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("未知错误");
        let code = error.get("code").and_then(Value::as_i64);
        return Err(match code {
            Some(code) => format!("MCP 错误 {code}：{text}"),
            None => format!("MCP 错误：{text}"),
        });
    }

    Ok(message.get("result").cloned().unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(name: &str, transport: &str) -> McpServer {
        McpServer {
            id: "s1".into(),
            name: name.into(),
            enabled: true,
            transport: transport.into(),
            url: "http://127.0.0.1:8000/mcp".into(),
            auth_token: String::new(),
            command: String::new(),
            args: Vec::new(),
            env: Default::default(),
            read_only: false,
        }
    }

    #[test]
    fn slug_handles_cjk_and_symbols() {
        assert_eq!(slugify("Word 转 PDF"), "word_pdf");
        assert_eq!(slugify("  "), "server");
        assert_eq!(slugify("a//b::c"), "a_b_c");
    }

    #[test]
    fn binding_exposes_sanitized_name() {
        let tool = McpTool {
            name: "word_to_pdf".into(),
            description: "把 Word 转成 PDF".into(),
            input_schema: json!({ "type": "object" }),
        };
        let binding = build_binding(&server("word2pdf", "http"), "word2pdf", tool);
        assert_eq!(binding.exposed, "mcp__word2pdf__word_to_pdf");
        assert_eq!(binding.tool, "word_to_pdf");
        assert!(binding.schema["function"]["description"]
            .as_str()
            .unwrap()
            .contains("word2pdf"));
    }

    #[test]
    fn binding_keeps_original_tool_name_separately() {
        let tool = McpTool {
            name: "read/file".into(),
            description: String::new(),
            input_schema: Value::Null,
        };
        let binding = build_binding(&server("fs", "stdio"), "fs", tool);
        assert_eq!(binding.exposed, "mcp__fs__read_file");
        // 真正发给服务端的仍然是原名
        assert_eq!(binding.tool, "read/file");
        assert_eq!(binding.schema["function"]["parameters"]["type"], "object");
    }

    #[test]
    fn parses_tool_call_text_content() {
        let result = json!({
            "content": [
                { "type": "text", "text": "第一段" },
                { "type": "text", "text": "第二段" }
            ]
        });
        let parsed = parse_call_result(&result);
        assert!(!parsed.is_error);
        assert_eq!(parsed.text, "第一段\n\n第二段");
    }

    #[test]
    fn surfaces_protocol_errors() {
        let raw = json!({ "jsonrpc": "2.0", "id": 3, "error": { "code": -32601, "message": "Method not found" } });
        let err = pick(raw, 3).unwrap_err();
        assert!(err.contains("-32601"));
        assert!(err.contains("Method not found"));
    }

    #[test]
    fn picks_matching_id_from_batch() {
        let raw = json!([
            { "jsonrpc": "2.0", "id": 1, "result": { "a": 1 } },
            { "jsonrpc": "2.0", "id": 2, "result": { "a": 2 } }
        ]);
        assert_eq!(pick(raw, 2).unwrap()["a"], 2);
    }

    /// 对着一个真实跑起来的 MCP 服务做联调，默认忽略。
    ///
    /// ```powershell
    /// $env:MINI_CODEX_TEST_MCP_URL = "http://127.0.0.1:8000/mcp"
    /// cargo test --lib live_probe -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore = "需要本机已经启动一个 MCP 服务"]
    fn live_probe() {
        let url = std::env::var("MINI_CODEX_TEST_MCP_URL").unwrap_or_default();
        if url.trim().is_empty() {
            eprintln!("未设置 MINI_CODEX_TEST_MCP_URL，跳过联调");
            return;
        }

        let server = McpServer {
            id: "live".into(),
            name: "live".into(),
            enabled: true,
            transport: "http".into(),
            url,
            auth_token: std::env::var("MINI_CODEX_TEST_MCP_TOKEN").unwrap_or_default(),
            command: String::new(),
            args: Vec::new(),
            env: Default::default(),
            read_only: false,
        };

        let (info, tools) = tauri::async_runtime::block_on(probe(&server)).expect("握手失败");
        println!("serverInfo = {}", info.get("serverInfo").unwrap_or(&Value::Null));
        let names: Vec<&str> = tools.iter().map(|tool| tool.name.as_str()).collect();
        println!("tools = {names:?}");
        assert!(!tools.is_empty(), "服务没有暴露任何工具");

        let bindings: Vec<McpBinding> = tools
            .into_iter()
            .map(|tool| build_binding(&server, "live", tool))
            .collect();
        println!(
            "exposed = {:?}",
            bindings.iter().map(|item| &item.exposed).collect::<Vec<_>>()
        );

        // 挑一个只读工具真的调一次，验证 tools/call 链路
        if let Some(binding) = bindings.iter().find(|item| item.exposed.contains("conversion_engines")) {
            let result = tauri::async_runtime::block_on(call_tool(&server, &binding.tool, &json!({})))
                .expect("tools/call 失败");
            println!("call result = {}", result.text);
            assert!(!result.is_error);
        }
    }
}
