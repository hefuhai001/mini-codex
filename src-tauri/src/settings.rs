use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// 一个模型厂商。任何兼容 OpenAI Chat Completions 协议的端点都能用。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    /// 展示名，例如 "DeepSeek"
    pub name: String,
    /// 形如 https://api.deepseek.com/v1
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    /// 用户维护的模型名列表
    #[serde(default)]
    pub models: Vec<String>,
}

/// 一个已添加的工作目录（项目）。id 直接用目录绝对路径，
/// 移除后重新添加同一目录即可找回它名下的对话。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    /// 侧栏展示名，默认取目录名，可重命名
    pub name: String,
    /// 工作目录绝对路径
    pub path: String,
    #[serde(default)]
    pub created_at: u64,
}

/// 一个外部 MCP 服务。工具在 Agent 运行时动态拉取并注册。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub id: String,
    /// 展示名，同时被压成 slug 用于生成 `mcp__<slug>__<tool>` 形式的工具名
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 传输方式：http（Streamable HTTP）| stdio
    #[serde(default = "default_transport")]
    pub transport: String,
    /// http 传输的服务地址，例如 http://127.0.0.1:8000/mcp
    #[serde(default)]
    pub url: String,
    /// 可选鉴权：会以 Authorization: Bearer <token> 发送
    #[serde(default)]
    pub auth_token: String,
    /// stdio 传输要拉起的命令，例如 npx / uv / python
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// 只读 / 规划模式下是否也允许调用该服务的工具
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub providers: Vec<Provider>,
    #[serde(default)]
    pub active_provider_id: String,
    #[serde(default)]
    pub active_model: String,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default = "default_true")]
    pub stream: bool,
    /// 当前选中的工作空间根目录（绝对路径），跟随激活的项目
    #[serde(default)]
    pub workspace_path: String,
    /// 已添加的项目列表（工作目录）
    #[serde(default)]
    pub projects: Vec<Project>,
    /// 当前激活的项目 id（目录路径）；空表示默认项目（无工作目录）
    #[serde(default)]
    pub active_project_id: String,
    /// Agent 单次提问最多执行多少轮工具调用
    #[serde(default = "default_max_turns")]
    pub max_turns: u32,
    /// 终端 / run_command 使用的 shell：auto | powershell | pwsh | cmd | bash
    #[serde(default = "default_shell")]
    pub shell: String,
    /// Agent 工作模式：agent | plan | readonly
    #[serde(default = "default_mode")]
    pub mode: String,
    /// 外部 MCP 服务列表
    #[serde(default)]
    pub mcp_servers: Vec<McpServer>,
}

fn default_temperature() -> f32 {
    0.7
}

fn default_transport() -> String {
    "http".to_string()
}

fn default_true() -> bool {
    true
}

fn default_max_turns() -> u32 {
    12
}

fn default_shell() -> String {
    "auto".to_string()
}

fn default_mode() -> String {
    "agent".to_string()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            providers: Vec::new(),
            active_provider_id: String::new(),
            active_model: String::new(),
            temperature: default_temperature(),
            max_tokens: None,
            system_prompt: String::new(),
            stream: true,
            workspace_path: String::new(),
            projects: Vec::new(),
            active_project_id: String::new(),
            max_turns: default_max_turns(),
            shell: default_shell(),
            mode: default_mode(),
            mcp_servers: Vec::new(),
        }
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法定位配置目录：{e}"))?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
pub fn load_settings(app: AppHandle) -> Result<Settings, String> {
    let path = settings_path(&app)?;
    if !path.exists() {
        return Ok(Settings::default());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取配置失败：{e}"))?;
    if raw.trim().is_empty() {
        return Ok(Settings::default());
    }
    serde_json::from_str(&raw).map_err(|e| format!("配置文件格式有误：{e}"))
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let path = settings_path(&app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
    }
    let raw = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, raw).map_err(|e| format!("写入配置失败：{e}"))?;
    Ok(())
}

/// 用系统文件管理器（Windows 下是资源管理器）打开指定目录
#[tauri::command]
pub fn open_project_dir(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let dir = std::path::PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("目录不存在：{path}"));
    }
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("打开目录失败：{e}"))
}

/// 返回配置文件绝对路径，方便用户在界面里直接打开查看
#[tauri::command]
pub fn settings_file_path(app: AppHandle) -> Result<String, String> {
    Ok(settings_path(&app)?.to_string_lossy().to_string())
}

/// 在系统文件管理器里打开应用数据目录（settings.json 与 conversations.json 所在目录）。
///
/// 该目录在用户从未保存过配置时并不存在，若直接交给文件管理器会报 “path doesn't exist”，
/// 所以这里先按需补建目录，再打开它本身（而不是打开某个文件）。
#[tauri::command]
pub fn open_data_dir(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法定位数据目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("打开数据目录失败：{e}"))
}
