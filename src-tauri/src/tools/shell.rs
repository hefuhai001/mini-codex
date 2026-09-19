//! 命令执行：shell 选择、子进程拼装、超时控制与输出解码。

use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Serialize;

use super::{blocking, clamp, decode_bytes};
use crate::workspace;

/// 命令输出最多保留的字符数（比文件内容更保守，避免刷屏）
const MAX_COMMAND_OUTPUT_CHARS: usize = 60_000;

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
            // - ProgressPreference：非交互宿主下进度记录会以 CLIXML 格式混进 stderr
            //   （例如首次加载模块时的「正在准备首次使用模块」），必须关掉
            // - CurrentUICulture：PowerShell 的错误消息跟随 UI culture，而中文系统上
            //   $PSUICulture 常常是 en-US，会导致报错变英文；跟 $PSCulture 对齐更符合直觉
            let script = format!(
                "try {{ [Console]::OutputEncoding = [Text.Encoding]::UTF8 }} catch {{ }}; \
                 $ProgressPreference = 'SilentlyContinue'; \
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

pub(crate) fn run_command_sync(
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
        let mut buffer = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let err_reader = std::thread::spawn(move || {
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
        stderr: clamp(&strip_clixml(&decode_bytes(&stderr)), MAX_COMMAND_OUTPUT_CHARS),
        exit_code: status.and_then(|s| s.code()),
        timed_out,
        duration_ms: elapsed,
    })
}

/// 过滤 PowerShell 混进 stderr 的 CLIXML 序列化块。
/// 进度/诊断记录在非交互宿主下会以 `#< CLIXML` 开头、`<Objs ...>` 的 XML 形式出现，
/// 对用户完全是噪音；整块剔除而不是按行，避免 XML 多行内容漏进来。
fn strip_clixml(stderr: &str) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut in_clixml = false;
    for line in stderr.lines() {
        if line.trim_start().starts_with("#< CLIXML") {
            in_clixml = true;
            continue;
        }
        if in_clixml {
            // CLIXML 块以 "</Objs>" 结束
            if line.contains("</Objs>") {
                in_clixml = false;
            }
            continue;
        }
        kept.push(line);
    }
    // 剔除后可能留下连续空行，压成一段
    let text = kept.join("\n");
    if text.trim().is_empty() {
        String::new()
    } else {
        text.trim_end_matches('\n').to_string()
    }
}

/* --------------------------------------------------------------------- */
/* Tauri 命令                                                             */
/* --------------------------------------------------------------------- */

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
