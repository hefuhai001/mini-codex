//! 后端 Agent 推给前端的事件流。
//!
//! 与旧版 `ChatEvent` 的区别：旧版只描述「一次模型请求」，
//! 这里描述「一次完整的任务执行」，因此多了步骤、工具起止这些循环信息。

use serde::Serialize;
use serde_json::Value;

use crate::tools::fs::FileChange;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum AgentEvent {
    /// 正文增量
    Delta { text: String },
    /// 思维链增量（DeepSeek R1 等模型返回 reasoning_content）
    Reasoning { text: String },
    /// 新的一轮开始
    Step {
        turn: usize,
        max_turns: usize,
        mode: String,
    },
    /// 某一轮模型要求调用工具，即将执行
    ToolStart {
        call_id: String,
        name: String,
        /// 模型给出的原始 arguments JSON 字符串
        args: String,
    },
    /// 工具执行结束
    ToolEnd {
        call_id: String,
        name: String,
        /// done | error | denied
        status: String,
        /// 回灌给模型的文本结果
        output: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        change: Option<FileChange>,
    },
    /// 提示性文案，例如达到轮次上限、上下文被裁剪
    Notice { text: String },
    Done {
        finish_reason: Option<String>,
        usage: Option<Value>,
        /// 实际执行了多少轮
        turns: usize,
        /// 是否被用户中断
        stopped: bool,
        mode: String,
    },
    Error {
        message: String,
    },
}

pub fn send(channel: &tauri::ipc::Channel<AgentEvent>, event: AgentEvent) {
    let _ = channel.send(event);
}
