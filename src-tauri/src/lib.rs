//! Tauri 后端入口。
//!
//! - `settings`：厂商、API Key 与工作空间的本地持久化
//! - `storage`：聊天记录的本地持久化
//! - `llm`：OpenAI 兼容的流式对话、工具调用、模型列表与连通性测试
//! - `workspace`：工作区路径沙箱
//! - `tools`：文件读写、搜索、命令执行等 Agent 工具（下分 fs / search / shell）
//! - `agent`：后端 ReAct 循环与工作模式（agent / plan / readonly）
//! - `mcp`：外部 MCP 服务客户端（Streamable HTTP / stdio），把远端工具接进 Agent
//! - `browser`：右侧面板的内嵌浏览器（子 Webview，绕开 X-Frame-Options）

mod agent;
mod browser;
mod llm;
mod mcp;
mod settings;
mod storage;
mod tools;
mod workspace;

use llm::ChatState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ChatState::default())
        .invoke_handler(tauri::generate_handler![
            settings::load_settings,
            settings::save_settings,
            settings::settings_file_path,
            settings::open_data_dir,
            settings::open_project_dir,
            storage::load_chat_store,
            storage::save_chat_store,
            storage::clear_chat_store,
            storage::chat_store_path,
            llm::chat_stream,
            llm::cancel_chat,
            llm::list_models,
            llm::test_provider,
            mcp::mcp_test_server,
            tools::ws_info,
            tools::fs::ws_list_dir,
            tools::fs::ws_read_file,
            tools::fs::ws_read_image,
            tools::fs::ws_read_document,
            tools::fs::ws_write_file,
            tools::fs::ws_edit_file,
            tools::search::ws_search_files,
            tools::search::ws_grep,
            tools::shell::ws_run_command,
            tools::shell::ws_shell_label,
            agent::agent_run,
            browser::browser_file_url,
            browser::browser_open,
            browser::browser_set_bounds,
            browser::browser_action,
            browser::browser_set_visible,
            browser::browser_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
