//! Agent 工具集：文件读写、搜索与命令执行。
//!
//! 按职责拆成三个子模块：
//! - `fs`：列目录、读文件、写文件、按片段替换
//! - `search`：文件名 glob 搜索、内容检索
//! - `shell`：子进程命令执行与 shell 选择
//!
//! 本文件只放跨模块复用的常量、编码/截断小工具，以及对外暴露的 Tauri 命令。

pub mod fs;
pub mod search;
pub mod shell;

use crate::workspace;

/// 单条输出最多保留的字符数，避免一次性把上下文打爆
pub const MAX_OUTPUT_CHARS: usize = 100_000;
/// 单行最多保留的字符数
pub const MAX_LINE_CHARS: usize = 2_000;

/// Windows 上取系统 ANSI 代码页，用来解码 GBK / Big5 / Shift-JIS 之类的本地编码输出
#[cfg(windows)]
fn system_encoding() -> &'static encoding_rs::Encoding {
    extern "system" {
        fn GetACP() -> u32;
    }
    match unsafe { GetACP() } {
        950 => encoding_rs::BIG5,
        932 => encoding_rs::SHIFT_JIS,
        949 => encoding_rs::EUC_KR,
        866 => encoding_rs::IBM866,
        1251 => encoding_rs::WINDOWS_1251,
        // 简体中文（936）以及其它情况统一按 GBK 处理
        _ => encoding_rs::GBK,
    }
}

/// 把子进程输出 / 文件字节解成文本。
///
/// 中文 Windows 下 `cmd.exe` 的内建提示走 ANSI 代码页（GBK），
/// 而 cargo、node 这类程序输出的是 UTF-8。所以先做严格 UTF-8 解码，
/// 失败再按系统代码页回退，避免「不是内部或外部命令」变成乱码。
pub fn decode_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }

    #[cfg(windows)]
    {
        let (decoded, _, _) = system_encoding().decode(bytes);
        decoded.into_owned()
    }

    #[cfg(not(windows))]
    {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

pub fn clamp(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}\n…（已截断，原始长度 {} 字符）", text.chars().count())
}

pub fn short_line(line: &str) -> String {
    if line.chars().count() <= MAX_LINE_CHARS {
        return line.to_string();
    }
    let head: String = line.chars().take(MAX_LINE_CHARS).collect();
    format!("{head} …（该行过长已截断）")
}

/// 把所有阻塞型操作丢到独立线程，避免卡住主线程
pub async fn blocking<T, F>(task: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

/// 给前端展示用：确认工作区可访问，并给出目录名
#[tauri::command]
pub async fn ws_info(workspace: String) -> Result<String, String> {
    blocking(move || {
        let root = workspace::canonical_root(&workspace)?;
        Ok(root.display().to_string())
    })
    .await
}
