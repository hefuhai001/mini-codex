use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Serialize;
use similar::{ChangeTag, TextDiff};
use walkdir::WalkDir;

use crate::workspace::{self, DEFAULT_READ_LINES, MAX_READ_LINES};

/// 单条输出最多保留的字符数，避免一次性把上下文打爆
const MAX_OUTPUT_CHARS: usize = 100_000;
const MAX_COMMAND_OUTPUT_CHARS: usize = 60_000;
/// 超过这个大小的文件不参与搜索
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LINE_CHARS: usize = 2_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResult {
    pub path: String,
    pub content: String,
    pub offset: usize,
    pub total_lines: usize,
    pub truncated: bool,
    pub binary: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// create | modify
    pub kind: String,
    pub diff: String,
    pub added: usize,
    pub removed: usize,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub command: String,
    pub cwd: String,
    /// 实际使用的 shell，例如 PowerShell / cmd
    pub shell: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub duration_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatch {
    pub path: String,
    pub line: usize,
    pub text: String,
}

/* --------------------------------------------------------------------- */
/* 公共小工具                                                             */
/* --------------------------------------------------------------------- */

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
fn decode_bytes(bytes: &[u8]) -> String {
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

fn clamp(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}\n…（已截断，原始长度 {} 字符）", text.chars().count())
}

fn short_line(line: &str) -> String {
    if line.chars().count() <= MAX_LINE_CHARS {
        return line.to_string();
    }
    let head: String = line.chars().take(MAX_LINE_CHARS).collect();
    format!("{head} …（该行过长已截断）")
}

/// 生成 unified diff，并统计增删行数
fn unified_diff(relative: &str, old: &str, new: &str) -> (String, usize, usize) {
    let diff = TextDiff::from_lines(old, new);
    let mut added = 0usize;
    let mut removed = 0usize;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    let text = diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{relative}"), &format!("b/{relative}"))
        .to_string();
    (text, added, removed)
}

fn should_skip(entry: &walkdir::DirEntry) -> bool {
    entry
        .file_name()
        .to_str()
        .map(workspace::is_ignored_dir)
        .unwrap_or(false)
}

/// 把所有阻塞型操作丢到独立线程，避免卡住主线程
async fn blocking<T, F>(task: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

/* --------------------------------------------------------------------- */
/* 工具实现                                                               */
/* --------------------------------------------------------------------- */

fn list_dir_sync(workspace: &str, path: Option<&str>) -> Result<Vec<DirEntry>, String> {
    let root = workspace::canonical_root(workspace)?;
    let target = match path {
        Some(rel) => workspace::resolve(&root, rel)?,
        None => root.clone(),
    };

    if !target.is_dir() {
        return Err(format!(
            "{} 不是目录",
            workspace::to_relative(&root, &target)
        ));
    }

    let mut entries: Vec<DirEntry> = Vec::new();
    let reader = std::fs::read_dir(&target).map_err(|e| format!("读取目录失败：{e}"))?;

    for item in reader.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        let Ok(meta) = item.metadata() else { continue };
        if meta.is_dir() && workspace::is_ignored_dir(&name) {
            continue;
        }
        entries.push(DirEntry {
            name,
            path: workspace::to_relative(&root, &item.path()),
            kind: if meta.is_dir() { "dir" } else { "file" }.to_string(),
            size: if meta.is_dir() { 0 } else { meta.len() },
        });
    }

    entries.sort_by(|a, b| match (a.kind.as_str(), b.kind.as_str()) {
        ("dir", "file") => std::cmp::Ordering::Less,
        ("file", "dir") => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(entries)
}

fn read_file_sync(
    workspace: &str,
    path: &str,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<ReadResult, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;
    let relative = workspace::to_relative(&root, &full);

    let meta = std::fs::metadata(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if meta.is_dir() {
        return Err(format!("{relative} 是目录，请改用 list_dir"));
    }

    let bytes = std::fs::read(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if workspace::looks_binary(&bytes) {
        return Ok(ReadResult {
            path: relative,
            content: String::new(),
            offset: 0,
            total_lines: 0,
            truncated: false,
            binary: true,
        });
    }

    let text = decode_bytes(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();

    let start = offset.unwrap_or(0).min(total);
    let count = limit
        .unwrap_or(DEFAULT_READ_LINES)
        .clamp(1, MAX_READ_LINES);
    let end = (start + count).min(total);

    let body = lines[start..end]
        .iter()
        .map(|line| short_line(line))
        .collect::<Vec<_>>()
        .join("\n");

    Ok(ReadResult {
        path: relative,
        content: clamp(&body, MAX_OUTPUT_CHARS),
        offset: start,
        total_lines: total,
        truncated: end < total,
        binary: false,
    })
}

fn write_file_sync(workspace: &str, path: &str, content: &str) -> Result<FileChange, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;

    if full.is_dir() {
        return Err("目标路径是一个目录".to_string());
    }

    let existed = full.exists();
    let old = if existed {
        std::fs::read_to_string(&full).unwrap_or_default()
    } else {
        String::new()
    };

    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
    }
    std::fs::write(&full, content).map_err(|e| format!("写入失败：{e}"))?;

    let relative = workspace::to_relative(&root, &full);
    let (diff, added, removed) = unified_diff(&relative, &old, content);

    Ok(FileChange {
        path: relative,
        kind: if existed { "modify" } else { "create" }.to_string(),
        diff,
        added,
        removed,
        content: content.to_string(),
    })
}

fn edit_file_sync(
    workspace: &str,
    path: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
) -> Result<FileChange, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;

    if !full.exists() {
        return Err(format!("{path} 不存在，新建文件请用 write_file"));
    }
    if old_string.is_empty() {
        return Err("old_string 不能为空".to_string());
    }
    if old_string == new_string {
        return Err("old_string 与 new_string 完全相同，无需修改".to_string());
    }

    let old = std::fs::read_to_string(&full).map_err(|e| format!("读取失败：{e}"))?;
    let occurrences = old.matches(old_string).count();

    if occurrences == 0 {
        return Err(format!(
            "在 {path} 中没有找到 old_string，请先 read_file 确认原文（注意缩进和空格要完全一致）"
        ));
    }
    if occurrences > 1 && !replace_all {
        return Err(format!(
            "{path} 中匹配到 {occurrences} 处，请补充上下文让它唯一，或把 replace_all 设为 true"
        ));
    }

    let updated = if replace_all {
        old.replace(old_string, new_string)
    } else {
        old.replacen(old_string, new_string, 1)
    };

    std::fs::write(&full, &updated).map_err(|e| format!("写入失败：{e}"))?;

    let relative = workspace::to_relative(&root, &full);
    let (diff, added, removed) = unified_diff(&relative, &old, &updated);

    Ok(FileChange {
        path: relative,
        kind: "modify".to_string(),
        diff,
        added,
        removed,
        content: updated,
    })
}

fn search_files_sync(workspace: &str, pattern: &str, limit: usize) -> Result<Vec<String>, String> {
    let root = workspace::canonical_root(workspace)?;
    let matcher =
        glob::Pattern::new(pattern).map_err(|e| format!("{pattern} 不是合法的 glob：{e}"))?;

    // 没有斜杠就当文件名匹配（`*.ts`），有斜杠才匹配相对路径（`src/**/*.ts`）
    let match_name_only = !pattern.contains('/');

    let mut found: Vec<String> = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !should_skip(e))
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = workspace::to_relative(&root, entry.path());
        let hit = if match_name_only {
            entry
                .file_name()
                .to_str()
                .map(|name| matcher.matches(name))
                .unwrap_or(false)
        } else {
            matcher.matches(&relative)
        };

        if hit {
            found.push(relative);
            if found.len() >= limit {
                break;
            }
        }
    }

    found.sort();
    Ok(found)
}

fn grep_sync(
    workspace: &str,
    pattern: &str,
    path: Option<&str>,
    limit: usize,
) -> Result<Vec<GrepMatch>, String> {
    let root = workspace::canonical_root(workspace)?;
    let search_root = match path {
        Some(rel) => workspace::resolve(&root, rel)?,
        None => root.clone(),
    };

    let needle = pattern.to_lowercase();
    if needle.is_empty() {
        return Err("搜索内容不能为空".to_string());
    }

    let mut hits: Vec<GrepMatch> = Vec::new();
    let walker = if search_root.is_file() {
        WalkDir::new(&search_root).max_depth(0)
    } else {
        WalkDir::new(&search_root).follow_links(false)
    };

    for entry in walker
        .into_iter()
        .filter_entry(|e| !should_skip(e))
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else {
            continue;
        };
        if workspace::looks_binary(&bytes) {
            continue;
        }

        let relative = workspace::to_relative(&root, entry.path());
        let text = decode_bytes(&bytes);
        for (index, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(GrepMatch {
                    path: relative.clone(),
                    line: index + 1,
                    text: short_line(line.trim()),
                });
                if hits.len() >= limit {
                    return Ok(hits);
                }
            }
        }
    }

    Ok(hits)
}

/// 终端与 run_command 使用的 shell
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellKind {
    PowerShell,
    Pwsh,
    Cmd,
    Sh,
}

impl ShellKind {
    pub fn resolve(requested: &str) -> Self {
        match requested.trim().to_ascii_lowercase().as_str() {
            "powershell" | "windows-powershell" => ShellKind::PowerShell,
            "pwsh" | "powershell7" => ShellKind::Pwsh,
            "cmd" => ShellKind::Cmd,
            "bash" | "sh" | "zsh" => ShellKind::Sh,
            // auto：Windows 默认 PowerShell，其它平台默认 sh
            _ => {
                if cfg!(windows) {
                    ShellKind::PowerShell
                } else {
                    ShellKind::Sh
                }
            }
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            ShellKind::PowerShell => "PowerShell",
            ShellKind::Pwsh => "pwsh",
            ShellKind::Cmd => "cmd",
            ShellKind::Sh => "sh",
        }
    }
}

/// PowerShell 的 -EncodedCommand 要求 UTF-16LE + base64。
/// 这样用户命令里的引号、换行、中文全都不用做转义，比 -Command 可靠得多。
fn encode_powershell(command: &str) -> String {
    let bytes: Vec<u8> = command.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn build_shell_command(kind: ShellKind, command: &str, work_dir: &Path) -> std::process::Command {
    let mut cmd = match kind {
        ShellKind::PowerShell | ShellKind::Pwsh => {
            let program = if kind == ShellKind::Pwsh { "pwsh" } else { "powershell" };
            // 前缀固定占一行，用户命令从第 2 行开始，这样报错时行号指向用户自己的代码。
            // - OutputEncoding：统一成 UTF-8，避免 PowerShell 与子进程混用不同编码
            // - CurrentUICulture：PowerShell 的错误消息跟随 UI culture，而中文系统上
            //   $PSUICulture 常常是 en-US，会导致报错变英文；跟 $PSCulture 对齐更符合直觉
            let script = format!(
                "try {{ [Console]::OutputEncoding = [Text.Encoding]::UTF8 }} catch {{ }}; \
                 [Threading.Thread]::CurrentThread.CurrentUICulture = $PSCulture\n{command}"
            );
            let mut inner = std::process::Command::new(program);
            inner
                .arg("-NoProfile")
                .arg("-NonInteractive")
                .arg("-ExecutionPolicy")
                .arg("Bypass")
                .arg("-EncodedCommand")
                .arg(encode_powershell(&script));
            inner
        }
        ShellKind::Cmd => {
            let mut inner = std::process::Command::new("cmd");
            inner.arg("/C").arg(command);
            inner
        }
        ShellKind::Sh => {
            let mut inner = std::process::Command::new("sh");
            inner.arg("-c").arg(command);
            inner
        }
    };

    cmd.current_dir(work_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd
}

fn run_command_sync(
    workspace: &str,
    command: &str,
    cwd: Option<&str>,
    timeout_ms: u64,
    shell: &str,
) -> Result<CommandResult, String> {
    let root = workspace::canonical_root(workspace)?;
    let work_dir = match cwd {
        Some(rel) => workspace::resolve(&root, rel)?,
        None => root.clone(),
    };

    if !work_dir.is_dir() {
        return Err("工作目录不存在".to_string());
    }

    let kind = ShellKind::resolve(shell);
    let mut child = build_shell_command(kind, command, &work_dir)
        .spawn()
        .map_err(|e| format!("启动 {} 失败：{e}", kind.label()))?;

    // 必须并发读管道，否则大输出会把子进程堵死
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut buffer = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let err_reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut buffer = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });

    let started = Instant::now();
    let deadline = started + Duration::from_millis(timeout_ms.max(1_000));
    let mut timed_out = false;

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    timed_out = true;
                    break child.wait().ok();
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(error) => return Err(format!("等待命令结束失败：{error}")),
        }
    };

    let elapsed = started.elapsed().as_millis() as u64;
    let stdout = out_reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();

    Ok(CommandResult {
        command: command.to_string(),
        cwd: workspace::to_relative(&root, &work_dir),
        shell: kind.label().to_string(),
        stdout: clamp(&decode_bytes(&stdout), MAX_COMMAND_OUTPUT_CHARS),
        stderr: clamp(&decode_bytes(&stderr), MAX_COMMAND_OUTPUT_CHARS),
        exit_code: status.and_then(|s| s.code()),
        timed_out,
        duration_ms: elapsed,
    })
}

/* --------------------------------------------------------------------- */
/* Tauri 命令                                                             */
/* --------------------------------------------------------------------- */

#[tauri::command]
pub async fn ws_list_dir(workspace: String, path: Option<String>) -> Result<Vec<DirEntry>, String> {
    blocking(move || list_dir_sync(&workspace, path.as_deref())).await
}

#[tauri::command]
pub async fn ws_read_file(
    workspace: String,
    path: String,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<ReadResult, String> {
    blocking(move || read_file_sync(&workspace, &path, offset, limit)).await
}

#[tauri::command]
pub async fn ws_write_file(
    workspace: String,
    path: String,
    content: String,
) -> Result<FileChange, String> {
    blocking(move || write_file_sync(&workspace, &path, &content)).await
}

#[tauri::command]
pub async fn ws_edit_file(
    workspace: String,
    path: String,
    old_string: String,
    new_string: String,
    replace_all: Option<bool>,
) -> Result<FileChange, String> {
    blocking(move || {
        edit_file_sync(
            &workspace,
            &path,
            &old_string,
            &new_string,
            replace_all.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn ws_search_files(
    workspace: String,
    pattern: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    blocking(move || search_files_sync(&workspace, &pattern, limit.unwrap_or(200))).await
}

#[tauri::command]
pub async fn ws_grep(
    workspace: String,
    pattern: String,
    path: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<GrepMatch>, String> {
    blocking(move || grep_sync(&workspace, &pattern, path.as_deref(), limit.unwrap_or(200))).await
}

#[tauri::command]
pub async fn ws_run_command(
    workspace: String,
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    shell: Option<String>,
) -> Result<CommandResult, String> {
    blocking(move || {
        run_command_sync(
            &workspace,
            &command,
            cwd.as_deref(),
            timeout_ms.unwrap_or(120_000),
            shell.as_deref().unwrap_or("auto"),
        )
    })
    .await
}

/// 返回当前平台实际会使用的 shell 名称，供界面展示
#[tauri::command]
pub fn ws_shell_label(shell: Option<String>) -> String {
    ShellKind::resolve(shell.as_deref().unwrap_or("auto"))
        .label()
        .to_string()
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
