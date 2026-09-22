//! 工具注册表：对模型暴露的 schema，以及真正干活的派发逻辑。
//!
//! 工具在后端执行（不再让前端跑完再把结果发回来），
//! 这样 ReAct 循环才能独立于界面持续运行，适合长任务。

use serde_json::{json, Value};

use super::mode::AgentMode;
use crate::mcp::{self, McpBinding};
use crate::tools::fs::{self as fs_tools, FileChange};
use crate::tools::search as search_tools;
use crate::tools::shell as shell_tools;

/// 全部工具名，顺序与 `schemas` 保持一致
pub const ALL_TOOLS: &[&str] = &[
    "list_dir",
    "read_file",
    "write_file",
    "edit_file",
    "search_files",
    "grep",
    "run_command",
];

/// 工具执行所需的环境
pub struct ToolContext<'a> {
    pub workspace: &'a str,
    pub shell: &'a str,
    /// 本次运行已登记的外部 MCP 工具
    pub mcp: &'a [McpBinding],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolStatus {
    Done,
    Error,
    /// 当前模式不允许执行
    Denied,
}

impl ToolStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            ToolStatus::Done => "done",
            ToolStatus::Error => "error",
            ToolStatus::Denied => "denied",
        }
    }
}

pub struct ToolOutcome {
    pub status: ToolStatus,
    /// 回灌给模型的文本结果
    pub output: String,
    pub error: Option<String>,
    pub change: Option<FileChange>,
}

impl ToolOutcome {
    fn ok(output: impl Into<String>) -> Self {
        Self {
            status: ToolStatus::Done,
            output: output.into(),
            error: None,
            change: None,
        }
    }

    fn changed(output: impl Into<String>, change: FileChange) -> Self {
        Self {
            status: ToolStatus::Done,
            output: output.into(),
            error: None,
            change: Some(change),
        }
    }

    fn failed(output: impl Into<String>, error: impl Into<String>) -> Self {
        Self {
            status: ToolStatus::Error,
            output: output.into(),
            error: Some(error.into()),
            change: None,
        }
    }

    fn denied(output: impl Into<String>, error: impl Into<String>) -> Self {
        Self {
            status: ToolStatus::Denied,
            output: output.into(),
            error: Some(error.into()),
            change: None,
        }
    }
}

/* ------------------------------ schema ------------------------------ */

/// 当前模式下允许使用的工具，OpenAI function calling 格式。
///
/// 内置工具按模式白名单过滤；MCP 工具默认只在 Agent 模式暴露，
/// 除非该服务被标记为只读（`read_only`），此时规划 / 只读模式也能用。
pub fn schemas(mode: AgentMode, mcp: &[McpBinding]) -> Value {
    let allowed = mode.allowed_tools();
    let all = all_schemas();
    let mut list: Vec<Value> = all
        .into_iter()
        .filter(|item| {
            item.pointer("/function/name")
                .and_then(Value::as_str)
                .map(|name| allowed.contains(&name))
                .unwrap_or(false)
        })
        .collect();

    for binding in mcp {
        if mode.can_write() || binding.read_only {
            list.push(binding.schema.clone());
        }
    }

    Value::Array(list)
}

fn all_schemas() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "list_dir",
                "description": "列出工作区内某个目录的条目。不传 path 时列出工作区根目录。适合在动手前先了解项目结构。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {
                            "type": "string",
                            "description": "相对于工作区根目录的目录路径，例如 src 或 src/components。省略表示根目录。"
                        }
                    },
                    "required": []
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_file",
                "description": "读取工作区内的文本文件内容。大文件请配合 offset/limit 分段读取。修改文件前必须先读一次原文。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "相对于工作区根目录的文件路径，例如 src/App.tsx" },
                        "offset": { "type": "integer", "description": "起始行号，从 0 开始。默认 0。" },
                        "limit": { "type": "integer", "description": "最多读取多少行，默认 800，上限 2000。" }
                    },
                    "required": ["path"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "write_file",
                "description": "把内容整体写入文件，文件不存在则创建，存在则完全覆盖。只适合新建文件或整体重写；局部修改请用 edit_file。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "相对于工作区根目录的文件路径" },
                        "content": { "type": "string", "description": "要写入的完整文件内容" }
                    },
                    "required": ["path", "content"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "edit_file",
                "description": "在文件里做精确的字符串替换。old_string 必须与原文完全一致（含缩进和空行），且默认要求在文件中唯一出现。这是修改已有文件的首选方式。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "相对于工作区根目录的文件路径" },
                        "old_string": { "type": "string", "description": "要被替换掉的原文片段，必须与文件内容逐字符一致" },
                        "new_string": { "type": "string", "description": "替换后的新内容，可以是空字符串表示删除" },
                        "replace_all": { "type": "boolean", "description": "为 true 时替换所有匹配项，默认 false（要求唯一匹配）" }
                    },
                    "required": ["path", "old_string", "new_string"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_files",
                "description": "按文件名或路径查找文件。只写文件名模式（如 *.ts）会匹配任意目录下的同名文件；带斜杠（如 src/**/*.tsx）则匹配相对路径。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "glob 模式，例如 *.ts、*.json、src/**/*.tsx" },
                        "limit": { "type": "integer", "description": "最多返回多少条，默认 200" }
                    },
                    "required": ["pattern"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "grep",
                "description": "在工作区的文件内容里搜索文本（大小写不敏感）。返回 文件路径:行号:该行内容。用来定位某个符号或字符串在哪里被使用。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "要搜索的文本片段" },
                        "path": { "type": "string", "description": "限定搜索的子目录或文件，省略表示整个工作区" },
                        "limit": { "type": "integer", "description": "最多返回多少条匹配，默认 200" }
                    },
                    "required": ["pattern"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "run_command",
                "description": "在工作区内执行一条 shell 命令并返回输出。Windows 默认用 PowerShell（ls / cat / rm / pwd 等别名可用），也可在设置里切换成 cmd。适合跑构建、测试、安装依赖、查看 git 状态。长时间运行的命令请调大 timeout_ms。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "要执行的完整命令，例如 npm test" },
                        "cwd": { "type": "string", "description": "相对工作区根目录的工作目录，省略表示根目录" },
                        "timeout_ms": { "type": "integer", "description": "超时毫秒数，默认 120000（2 分钟），最大建议 600000" }
                    },
                    "required": ["command"]
                }
            }
        }),
    ]
}

/* ------------------------------ 执行入口 ------------------------------ */

/// 执行一次工具调用。所有文件操作都会经过工作区沙箱的路径校验。
///
/// 名字命中已登记的 MCP 工具时走远端调用，其余交给内置实现。
pub async fn execute(
    mode: AgentMode,
    name: &str,
    args: &Value,
    ctx: &ToolContext<'_>,
) -> ToolOutcome {
    if let Some(binding) = ctx.mcp.iter().find(|item| item.exposed == name) {
        return run_mcp(mode, binding, args).await;
    }

    match run(mode, name, args, ctx) {
        Ok(outcome) => outcome,
        Err(message) => ToolOutcome::failed(format!("工具执行失败：{message}"), message),
    }
}

/// 调用外部 MCP 服务上的工具
async fn run_mcp(mode: AgentMode, binding: &McpBinding, args: &Value) -> ToolOutcome {
    if !mode.can_write() && !binding.read_only {
        return ToolOutcome::denied(
            format!(
                "当前是 {} 模式，MCP 工具 {} 可能产生副作用，已拒绝调用。请改用只读工具，或在回答里提示用户切换模式。",
                mode.label(),
                binding.exposed
            ),
            format!("{} 在 {} 模式下不可用", binding.exposed, mode.label()),
        );
    }

    match mcp::call_tool(&binding.server, &binding.tool, args).await {
        Ok(result) if !result.is_error => ToolOutcome::ok(result.text),
        Ok(result) => ToolOutcome::failed(result.text, "MCP 工具返回错误"),
        Err(message) => ToolOutcome::failed(format!("调用 MCP 工具失败：{message}"), message),
    }
}

fn run(mode: AgentMode, name: &str, args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    if !mode.allows(name) {
        return Ok(ToolOutcome::denied(
            format!(
                "当前是 {} 模式，不允许调用 {name}。请改用只读工具，或在回答里提示用户切换模式。",
                mode.label()
            ),
            format!("{name} 在 {} 模式下不可用", mode.label()),
        ));
    }

    if ctx.workspace.trim().is_empty() {
        return Ok(ToolOutcome::failed(
            "当前没有选择工作空间，无法执行文件或命令类工具。",
            "未选择工作空间",
        ));
    }

    match name {
        "list_dir" => list_dir(args, ctx),
        "read_file" => read_file(args, ctx),
        "write_file" => write_file(args, ctx),
        "edit_file" => edit_file(args, ctx),
        "search_files" => search_files(args, ctx),
        "grep" => grep(args, ctx),
        "run_command" => run_command(args, ctx),
        _ => Ok(ToolOutcome::failed(
            format!("未知工具：{name}"),
            format!("未知工具：{name}"),
        )),
    }
}

/* ------------------------------ 各工具实现 ------------------------------ */

fn list_dir(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let target = read_str(args, "path");
    let entries = fs_tools::list_dir_sync(
        ctx.workspace,
        if target.is_empty() { None } else { Some(target.as_str()) },
    )?;

    let label = if target.is_empty() {
        ".".to_string()
    } else {
        target
    };
    if entries.is_empty() {
        return Ok(ToolOutcome::ok(format!("{label} 是空目录。")));
    }

    let lines: Vec<String> = entries
        .iter()
        .map(|entry| {
            if entry.kind == "dir" {
                format!("[目录] {}/", entry.path)
            } else {
                format!("[文件] {} ({})", entry.path, format_bytes(entry.size))
            }
        })
        .collect();

    Ok(ToolOutcome::ok(format!(
        "{label} 下共 {} 项：\n{}",
        entries.len(),
        lines.join("\n")
    )))
}

fn read_file(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let path = read_str(args, "path");
    if path.is_empty() {
        return Ok(ToolOutcome::failed("缺少 path 参数。", "缺少 path 参数"));
    }

    let result = fs_tools::read_file_sync(
        ctx.workspace,
        &path,
        read_num(args, "offset"),
        read_num(args, "limit"),
    )?;

    if result.binary {
        return Ok(ToolOutcome::ok(format!(
            "{} 是二进制文件，未读取内容。",
            result.path
        )));
    }

    let from = result.offset + 1;
    let to = result.offset + result.content.lines().count().max(1);
    let header = format!(
        "文件 {}，共 {} 行，下面是第 {}-{} 行：",
        result.path, result.total_lines, from, to
    );
    let tail = if result.truncated {
        format!(
            "\n\n（还有 {} 行未显示，可用 offset={} 继续读取）",
            result.total_lines.saturating_sub(to),
            to
        )
    } else {
        String::new()
    };

    Ok(ToolOutcome::ok(format!(
        "{header}\n```\n{}\n```{tail}",
        result.content
    )))
}

fn write_file(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let path = read_str(args, "path");
    if path.is_empty() {
        return Ok(ToolOutcome::failed("缺少 path 参数。", "缺少 path 参数"));
    }

    let content = read_str(args, "content");
    let change = fs_tools::write_file_sync(ctx.workspace, &path, &content)?;
    let verb = if change.kind == "create" { "新建" } else { "写入" };
    let summary = format!(
        "{verb} {} 成功（+{} / -{} 行）",
        change.path, change.added, change.removed
    );
    Ok(ToolOutcome::changed(summary, change))
}

fn edit_file(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let path = read_str(args, "path");
    if path.is_empty() {
        return Ok(ToolOutcome::failed("缺少 path 参数。", "缺少 path 参数"));
    }
    let old_string = read_str(args, "old_string");
    if old_string.is_empty() {
        return Ok(ToolOutcome::failed(
            "缺少 old_string 参数。",
            "缺少 old_string 参数",
        ));
    }

    let new_string = read_str(args, "new_string");
    let change = fs_tools::edit_file_sync(
        ctx.workspace,
        &path,
        &old_string,
        &new_string,
        read_bool(args, "replace_all"),
    )?;
    let summary = format!(
        "修改 {} 成功（+{} / -{} 行）",
        change.path, change.added, change.removed
    );
    Ok(ToolOutcome::changed(summary, change))
}

fn search_files(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let pattern = read_str(args, "pattern");
    if pattern.is_empty() {
        return Ok(ToolOutcome::failed(
            "缺少 pattern 参数。",
            "缺少 pattern 参数",
        ));
    }

    let limit = read_num(args, "limit").unwrap_or(200);
    let files = search_tools::search_files_sync(ctx.workspace, &pattern, limit)?;
    if files.is_empty() {
        return Ok(ToolOutcome::ok(format!("没有找到匹配 {pattern} 的文件。")));
    }

    Ok(ToolOutcome::ok(format!(
        "匹配 {pattern} 的文件共 {} 个：\n{}",
        files.len(),
        files.join("\n")
    )))
}

fn grep(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let pattern = read_str(args, "pattern");
    if pattern.is_empty() {
        return Ok(ToolOutcome::failed(
            "缺少 pattern 参数。",
            "缺少 pattern 参数",
        ));
    }

    let scope = read_str(args, "path");
    let limit = read_num(args, "limit").unwrap_or(200);
    let matches = search_tools::grep_sync(
        ctx.workspace,
        &pattern,
        if scope.is_empty() { None } else { Some(scope.as_str()) },
        limit,
    )?;

    if matches.is_empty() {
        return Ok(ToolOutcome::ok(format!("没有找到包含「{pattern}」的内容。")));
    }

    let lines: Vec<String> = matches
        .iter()
        .map(|item| format!("{}:{}: {}", item.path, item.line, item.text))
        .collect();
    Ok(ToolOutcome::ok(format!(
        "找到 {} 处匹配：\n{}",
        matches.len(),
        lines.join("\n")
    )))
}

fn run_command(args: &Value, ctx: &ToolContext) -> Result<ToolOutcome, String> {
    let command = read_str(args, "command");
    if command.is_empty() {
        return Ok(ToolOutcome::failed(
            "缺少 command 参数。",
            "缺少 command 参数",
        ));
    }

    let cwd = read_str(args, "cwd");
    let timeout = read_num(args, "timeout_ms").unwrap_or(120_000) as u64;
    let result = shell_tools::run_command_sync(
        ctx.workspace,
        &command,
        if cwd.is_empty() { None } else { Some(cwd.as_str()) },
        timeout,
        if ctx.shell.trim().is_empty() { "auto" } else { ctx.shell },
    )?;

    let mut parts = vec![
        format!("$ {}", result.command),
        format!(
            "{} · 退出码 {} · {}ms",
            result.shell,
            result
                .exit_code
                .map(|code| code.to_string())
                .unwrap_or_else(|| "未知".to_string()),
            result.duration_ms
        ),
    ];
    if result.timed_out {
        parts.push("⚠️ 命令超时并被强制终止".to_string());
    }
    if !result.stdout.trim().is_empty() {
        parts.push(format!("stdout:\n{}", result.stdout.trim_end()));
    }
    if !result.stderr.trim().is_empty() {
        parts.push(format!("stderr:\n{}", result.stderr.trim_end()));
    }
    if result.stdout.trim().is_empty() && result.stderr.trim().is_empty() {
        parts.push("(没有任何输出)".to_string());
    }

    let failed = result.timed_out || result.exit_code.unwrap_or(0) != 0;
    let output = parts.join("\n\n");
    if failed {
        let reason = if result.timed_out {
            "命令超时".to_string()
        } else {
            format!(
                "命令退出码 {}",
                result
                    .exit_code
                    .map(|code| code.to_string())
                    .unwrap_or_else(|| "未知".to_string())
            )
        };
        Ok(ToolOutcome::failed(output, reason))
    } else {
        Ok(ToolOutcome::ok(output))
    }
}

/* ------------------------------ 参数读取 ------------------------------ */

fn read_str(args: &Value, key: &str) -> String {
    match args.get(key) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn read_num(args: &Value, key: &str) -> Option<usize> {
    match args.get(key) {
        Some(Value::Number(number)) => number.as_u64().map(|value| value as usize),
        Some(Value::String(text)) => text.trim().parse::<usize>().ok(),
        _ => None,
    }
}

fn read_bool(args: &Value, key: &str) -> bool {
    match args.get(key) {
        Some(Value::Bool(value)) => *value,
        Some(Value::String(text)) => text.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

fn format_bytes(size: u64) -> String {
    const UNITS: [&str; 4] = ["B", "KB", "MB", "GB"];
    let mut value = size as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{size} B")
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}
