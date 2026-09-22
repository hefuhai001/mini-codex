//! MCP 的 Streamable HTTP 传输。
//!
//! 一次请求的流程：
//! 1. POST 一条 JSON-RPC 消息，`Accept` 同时声明 json 与 sse；
//! 2. 若响应是 `text/event-stream`，就边读边找 id 匹配的那条事件；
//! 3. `initialize` 的响应头里会带回 `Mcp-Session-Id`，后续请求要带上。

use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};

use super::{parse_call_result, parse_tools, pick, McpCallResult, McpTool, PROTOCOL_VERSION};
use crate::settings::McpServer;

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))
}

struct Session {
    client: reqwest::Client,
    url: String,
    token: String,
    session_id: Option<String>,
    next_id: u64,
}

impl Session {
    fn new(server: &McpServer) -> Result<Self, String> {
        let url = server.url.trim().to_string();
        if url.is_empty() {
            return Err("没有填写 MCP 服务地址".to_string());
        }
        Ok(Self {
            client: build_client()?,
            url,
            token: server.auth_token.trim().to_string(),
            session_id: None,
            next_id: 1,
        })
    }

    fn post(&self, body: &Value) -> reqwest::RequestBuilder {
        let mut request = self
            .client
            .post(&self.url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .json(body);

        if !self.token.is_empty() {
            request = request.bearer_auth(&self.token);
        }
        if let Some(session_id) = &self.session_id {
            request = request.header("Mcp-Session-Id", session_id.clone());
        }
        request
    }

    async fn send(&mut self, body: &Value) -> Result<reqwest::Response, String> {
        let response = self
            .post(body)
            .send()
            .await
            .map_err(|e| format!("连接 MCP 服务失败：{e}"))?;

        if let Some(session_id) = response
            .headers()
            .get("mcp-session-id")
            .and_then(|value| value.to_str().ok())
        {
            self.session_id = Some(session_id.to_string());
        }

        let status = response.status();
        if !status.is_success() {
            let raw = response.text().await.unwrap_or_default();
            return Err(format!("MCP 服务返回 {status}：{}", first_line(&raw)));
        }
        Ok(response)
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;

        let response = self
            .send(&json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params,
            }))
            .await?;

        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        if content_type.contains("text/event-stream") {
            read_sse(response, id).await
        } else {
            let raw = response
                .text()
                .await
                .map_err(|e| format!("读取 MCP 响应失败：{e}"))?;
            let value: Value =
                serde_json::from_str(&raw).map_err(|e| format!("MCP 响应不是合法 JSON：{e}"))?;
            pick(value, id)
        }
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        // 通知没有 id，服务端通常回 202 且没有响应体
        let response = self
            .send(&json!({
                "jsonrpc": "2.0",
                "method": method,
                "params": params,
            }))
            .await?;
        // 有些实现会顺手返回一个 SSE 流，这里只需要把响应体丢掉
        let _ = response.bytes().await;
        Ok(())
    }

    async fn initialize(&mut self) -> Result<Value, String> {
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": { "name": "mini-codex", "version": env!("CARGO_PKG_VERSION") },
                }),
            )
            .await?;
        self.notify("notifications/initialized", json!({})).await?;
        Ok(result)
    }
}

pub async fn probe(server: &McpServer) -> Result<(Value, Vec<McpTool>), String> {
    let mut session = Session::new(server)?;
    let info = session.initialize().await?;
    let result = session.request("tools/list", json!({})).await?;
    Ok((info, parse_tools(&result)))
}

pub async fn call_tool(
    server: &McpServer,
    tool: &str,
    args: &Value,
) -> Result<McpCallResult, String> {
    let mut session = Session::new(server)?;
    session.initialize().await?;
    let result = session
        .request(
            "tools/call",
            json!({ "name": tool, "arguments": args }),
        )
        .await?;
    Ok(parse_call_result(&result))
}

/// 从 SSE 流里挑出 id 匹配的 JSON-RPC 响应
async fn read_sse(response: reqwest::Response, id: u64) -> Result<Value, String> {
    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取 MCP 事件流失败：{e}"))?;
        buffer.extend_from_slice(&chunk);

        while let Some(position) = find_subslice(&buffer, b"\n\n") {
            let raw: Vec<u8> = buffer.drain(..position + 2).collect();
            let text = String::from_utf8_lossy(&raw);

            let data = text
                .lines()
                .filter_map(|line| line.trim_start().strip_prefix("data:"))
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join("\n");

            if data.is_empty() {
                continue;
            }

            if let Ok(value) = serde_json::from_str::<Value>(&data) {
                if value.get("id").and_then(Value::as_u64) == Some(id) {
                    return pick(value, id);
                }
            }
        }
    }

    Err("MCP 事件流在返回结果前就结束了".to_string())
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn first_line(raw: &str) -> String {
    let text = raw.trim();
    let line = text.lines().next().unwrap_or("").trim();
    if line.chars().count() > 300 {
        line.chars().take(300).collect::<String>() + "…"
    } else {
        line.to_string()
    }
}
