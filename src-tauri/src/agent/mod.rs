//! 后端 ReAct Agent。
//!
//! 与旧的「前端驱动」流程相比，这里把整个
//! 「请求模型 → 解析工具调用 → 执行工具 → 回灌结果 → 再请求」的循环搬到了 Rust 侧：
//!
//! - `mode`：工作模式（agent / plan / readonly），决定可用工具与提示词
//! - `prompt`：ReAct 风格的 system prompt 组装
//! - `registry`：工具 schema 与后端执行逻辑
//! - `react`：主循环、单轮流式请求、长任务上下文压缩
//! - `event`：推给前端的事件流

mod event;
mod mode;
mod prompt;
mod react;
mod registry;

use tauri::ipc::Channel;
use tauri::State;

use crate::llm::ChatState;

pub use event::AgentEvent;
pub use react::AgentRunRequest;

/// 启动一次任务执行。前端调用一次，后续全部通过事件流驱动界面。
#[tauri::command]
pub async fn agent_run(
    state: State<'_, ChatState>,
    request: AgentRunRequest,
    on_event: Channel<AgentEvent>,
) -> Result<(), String> {
    if request.provider.base_url.trim().is_empty() {
        return Err("请先在设置里填写该厂商的 Base URL".to_string());
    }
    if request.model.trim().is_empty() {
        return Err("还没有选择模型".to_string());
    }

    state.reset(&request.request_id);

    let result = react::run(&state, request, &on_event).await;
    if let Err(message) = &result {
        event::send(
            &on_event,
            AgentEvent::Error {
                message: message.clone(),
            },
        );
    }
    result
}
