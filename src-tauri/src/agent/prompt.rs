//! ReAct system prompt 组装。
//!
//! 三种模式的差别集中在这里：身份说明、是否允许动手、收尾要求。

use super::mode::AgentMode;

pub fn build_system_prompt(
    user_prompt: &str,
    workspace: &str,
    mode: AgentMode,
    mcp_tools: usize,
) -> String {
    let mut parts: Vec<String> = Vec::new();

    if !user_prompt.trim().is_empty() {
        parts.push(user_prompt.trim().to_string());
    }

    parts.push(identity(mode).to_string());
    parts.push(react_rules(mode));
    parts.push(workspace_rules(workspace, mode, mcp_tools));
    if mcp_tools > 0 {
        parts.push(mcp_rules(mcp_tools));
    }
    parts.push(wrap_up(mode).to_string());

    parts.join("\n\n")
}

fn identity(mode: AgentMode) -> &'static str {
    match mode {
        AgentMode::Agent => {
            "你是一个可以自主操作工作区的编程 Agent，运行在用户本机的桌面应用里。\
             你可以读写文件、搜索代码、执行命令，并自己判断什么时候算完成任务。"
        }
        AgentMode::Plan => {
            "你是一个规划型 Agent，运行在用户本机的桌面应用里。\
             你可以检索和阅读工作区，但不会改动任何文件、也不会执行任何命令。\
             你的产出是一份可以直接照着做的计划。"
        }
        AgentMode::ReadOnly => {
            "你是一个只读型助手，运行在用户本机的桌面应用里。\
             你可以检索和阅读工作区，但不会改动任何文件、也不会执行任何命令。"
        }
    }
}

/// ReAct 的核心：思考 → 行动 → 观察，循环推进
fn react_rules(mode: AgentMode) -> String {
    let loop_desc = match mode {
        AgentMode::Agent => {
            "1. 先用一两句话说明你现在要确认什么、打算怎么做；\n\
             2. 再调用工具去获取真实信息，不要凭记忆猜测文件内容或代码结构；\n\
             3. 读到观察结果后再决定下一步，一次只做一件可验证的小事；\n\
             4. 重复这个循环，直到任务完成或确认无法继续。"
        }
        _ => {
            "1. 先用一两句话说明当前要确认什么；\n\
             2. 再调用只读工具获取真实信息，不要凭记忆猜测文件内容；\n\
             3. 读到观察结果后再决定下一步；\n\
             4. 重复这个循环，直到你有足够信息给出结论或计划。"
        }
    };

    format!("你的工作方式是「思考 → 行动 → 观察」的循环：\n{loop_desc}")
}

fn workspace_rules(workspace: &str, mode: AgentMode, mcp_tools: usize) -> String {
    if workspace.trim().is_empty() {
        return if mcp_tools > 0 {
            "当前没有选择工作空间：文件与命令类工具不可用，但外部 MCP 工具仍然可以调用。\
             如果任务本身需要读写文件，请提示用户先在界面上选择一个工作空间。"
                .to_string()
        } else {
            "当前没有选择工作空间：你无法访问任何文件，也无法执行命令。\
             请基于用户已给出的信息作答，并提示对方先在界面上选择一个工作空间。"
                .to_string()
        };
    }

    let mut lines = vec![
        format!("当前工作空间根目录：{workspace}"),
        "所有路径都必须相对于工作空间根目录（例如 src/App.tsx），不要使用绝对路径。".to_string(),
    ];

    if mode.can_write() {
        lines.push("动手前先用 list_dir / read_file / grep 确认现状，不要凭空猜测。".to_string());
        lines.push(
            "修改已有文件优先用 edit_file，并保证 old_string 与文件原文逐字符一致；新建文件用 write_file。"
                .to_string(),
        );
        lines.push(
            "命令执行可能失败或超时，需要长时间运行的命令请调大 timeout_ms；不要执行破坏性命令。"
                .to_string(),
        );
        lines.push(
            "任务较长时，先把步骤列出来，每完成一步用一句话更新进度，避免中途迷失方向。".to_string(),
        );
    } else {
        lines.push(
            "你处于只读模式：即使任务看起来需要改文件或跑命令，也不要尝试；\
             先把现状调研清楚，把「需要做什么」讲明白。"
                .to_string(),
        );
    }

    lines.join("\n")
}

/// 用户挂了外部 MCP 服务时的额外说明
fn mcp_rules(count: usize) -> String {
    format!(
        "本次还注册了 {count} 个外部 MCP 工具，函数名以 `mcp__` 开头，描述里带 [MCP · 服务名]。\
         它们运行在别的进程或机器上，不受本工作空间沙箱约束，按需调用即可，\
         但不要用它们去绕开用户设定的工作空间范围。"
    )
}

fn wrap_up(mode: AgentMode) -> &'static str {
    match mode {
        AgentMode::Agent => {
            "收尾要求：用简短的中文说明你改了什么、为什么这么改、还有什么没做或需要用户确认。\
             不要重复粘贴大段代码。"
        }
        AgentMode::Plan => {
            "收尾要求：输出一份可执行的计划，按编号列出步骤，写清每步要改哪些文件、关键取舍和风险点。\
             只给计划，不要动手实现。最后提示用户可以切换到 Agent 模式让你按计划执行。"
        }
        AgentMode::ReadOnly => {
            "收尾要求：用简短的中文给出结论。如果任务本身需要修改文件或执行命令，\
             说明你没有做任何改动，并提示用户切换到 Agent 或 Plan 模式。"
        }
    }
}
