//! MCP 的 stdio 传输。
//!
//! 拉起用户填写的命令，通过子进程的 stdin / stdout 收发换行分隔的 JSON-RPC。
//! 调用结束后进程会被回收，不跨请求复用。
//!
//! Windows 上统一借 `cmd /C` 启动：`npx`、`uv` 这类命令实际是 `.cmd` 脚本，
//! `CreateProcess` 不会去查 PATHEXT，直接 spawn 会失败，交给 cmd 最省心。

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{json, Value};

use super::{parse_call_result, parse_tools, pick, McpCallResult, McpTool, PROTOCOL_VERSION};
use crate::settings::McpServer;

struct Session {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl Session {
    fn spawn(server: &McpServer) -> Result<Self, String> {
        let command = server.command.trim();
        if command.is_empty() {
            return Err("没有填写 MCP 启动命令".to_string());
        }

        let mut process = build_command(command);
        process
            .args(&server.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // stderr 不消费会有写满管道把子进程卡死的风险，直接丢弃
            .stderr(Stdio::null());
        for (key, value) in &server.env {
            process.env(key, value);
        }

        let mut child = process
            .spawn()
            .map_err(|e| format!("启动 MCP 进程失败（{command}）：{e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 MCP 进程的 stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取 MCP 进程的 stdout".to_string())?;

        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
        })
    }

    fn send(&mut self, message: &Value) -> Result<(), String> {
        let line = serde_json::to_string(message).map_err(|e| e.to_string())?;
        let mut payload = line.into_bytes();
        payload.push(b'\n');
        self.stdin
            .write_all(&payload)
            .map_err(|e| format!("写入 MCP 进程失败：{e}"))?;
        self.stdin
            .flush()
            .map_err(|e| format!("刷新 MCP 进程输入失败：{e}"))
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;

        self.send(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))?;

        loop {
            let mut line = String::new();
            let read = self
                .stdout
                .read_line(&mut line)
                .map_err(|e| format!("读取 MCP 进程输出失败：{e}"))?;
            if read == 0 {
                return Err("MCP 进程在响应前已退出".to_string());
            }

            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            // 进程往 stdout 打日志时会混进非 JSON 行，跳过即可
            let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if message.get("id").and_then(Value::as_u64) == Some(id) {
                return pick(message, id);
            }
        }
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.send(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
    }

    fn initialize(&mut self) -> Result<Value, String> {
        let result = self.request(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "mini-codex", "version": env!("CARGO_PKG_VERSION") },
            }),
        )?;
        self.notify("notifications/initialized", json!({}))?;
        Ok(result)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(windows)]
fn build_command(command: &str) -> Command {
    use std::os::windows::process::CommandExt;
    /// 不弹黑框
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut process = Command::new("cmd");
    process.arg("/C").arg(command);
    process.creation_flags(CREATE_NO_WINDOW);
    process
}

#[cfg(not(windows))]
fn build_command(command: &str) -> Command {
    Command::new(command)
}

pub fn probe(server: &McpServer) -> Result<(Value, Vec<McpTool>), String> {
    let mut session = Session::spawn(server)?;
    let info = session.initialize()?;
    let result = session.request("tools/list", json!({}))?;
    Ok((info, parse_tools(&result)))
}

pub fn call_tool(server: &McpServer, tool: &str, args: &Value) -> Result<McpCallResult, String> {
    let mut session = Session::spawn(server)?;
    session.initialize()?;
    let result = session.request("tools/call", json!({ "name": tool, "arguments": args }))?;
    Ok(parse_call_result(&result))
}
