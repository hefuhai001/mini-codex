//! Agent 工作模式。
//!
//! 三种模式共用同一套 ReAct 循环，区别只有两处：能用哪些工具、system prompt 怎么要求。
//! 新增模式时只要在这里加一个分支，循环本身不用改。

/// 只读类工具：只观察工作区，不产生任何副作用。
pub const READ_ONLY_TOOLS: &[&str] = &["list_dir", "read_file", "search_files", "grep"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentMode {
    /// 完全自主：读写文件、执行命令，直到任务完成
    Agent,
    /// 规划模式：先调研现状，产出可执行的计划，等待用户确认后再动手
    Plan,
    /// 只读模式：只能检索和阅读，明确告知用户自己不做任何改动
    ReadOnly,
}

impl Default for AgentMode {
    fn default() -> Self {
        AgentMode::Agent
    }
}

impl AgentMode {
    /// 解析前端传来的模式字符串，无法识别时回落到 Agent
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().replace(['_', '-'], "").as_str() {
            "plan" | "planning" => AgentMode::Plan,
            "readonly" | "onlyread" | "read" | "chat" => AgentMode::ReadOnly,
            _ => AgentMode::Agent,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AgentMode::Agent => "agent",
            AgentMode::Plan => "plan",
            AgentMode::ReadOnly => "readonly",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            AgentMode::Agent => "Agent",
            AgentMode::Plan => "Plan",
            AgentMode::ReadOnly => "只读",
        }
    }

    /// 该模式是否允许修改工作区（写文件 / 执行命令）
    pub fn can_write(self) -> bool {
        matches!(self, AgentMode::Agent)
    }

    /// 工具是否在当前模式下可用
    pub fn allows(self, tool: &str) -> bool {
        if self.can_write() {
            return true;
        }
        READ_ONLY_TOOLS.contains(&tool)
    }

    /// 当前模式暴露给模型的工具名列表
    pub fn allowed_tools(self) -> &'static [&'static str] {
        if self.can_write() {
            crate::agent::registry::ALL_TOOLS
        } else {
            READ_ONLY_TOOLS
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_spellings() {
        assert_eq!(AgentMode::parse("Agent"), AgentMode::Agent);
        assert_eq!(AgentMode::parse("plan"), AgentMode::Plan);
        assert_eq!(AgentMode::parse("read-only"), AgentMode::ReadOnly);
        assert_eq!(AgentMode::parse("Read_Only"), AgentMode::ReadOnly);
        assert_eq!(AgentMode::parse("不知道"), AgentMode::Agent);
    }

    #[test]
    fn readonly_modes_reject_mutating_tools() {
        for mode in [AgentMode::Plan, AgentMode::ReadOnly] {
            assert!(mode.allows("read_file"));
            assert!(mode.allows("grep"));
            assert!(!mode.allows("write_file"));
            assert!(!mode.allows("edit_file"));
            assert!(!mode.allows("run_command"));
        }
        assert!(AgentMode::Agent.allows("run_command"));
    }
}
