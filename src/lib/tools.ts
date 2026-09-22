/**
 * 工具的展示元信息。
 *
 * 工具的定义与执行都在后端（`src-tauri/src/agent/registry.rs`），
 * 前端只负责把工具卡片画得可读，所以这里只剩下名称与摘要字段的映射。
 */

export type ToolMeta = {
  /** 中文短名，用于工具卡片标题 */
  label: string;
  /** 卡片副标题取哪个参数 */
  summaryKey: string;
};

/** 工具卡片的中文名 */
export const TOOL_META: Record<string, ToolMeta> = {
  list_dir: { label: "列出目录", summaryKey: "path" },
  read_file: { label: "读取文件", summaryKey: "path" },
  write_file: { label: "写入文件", summaryKey: "path" },
  edit_file: { label: "修改文件", summaryKey: "path" },
  search_files: { label: "查找文件", summaryKey: "pattern" },
  grep: { label: "搜索内容", summaryKey: "pattern" },
  run_command: { label: "执行命令", summaryKey: "command" },
};

/** 外部 MCP 工具的统一前缀，与后端 `mcp/registry` 生成的名字保持一致 */
export const MCP_TOOL_PREFIX = "mcp__";

/**
 * MCP 工具名形如 `mcp__<服务 slug>__<工具名>`，
 * 卡片上显示成「服务 · 工具」，比裸函数名好读。
 */
export function mcpToolParts(name: string): { server: string; tool: string } | null {
  if (!name.startsWith(MCP_TOOL_PREFIX)) return null;
  const rest = name.slice(MCP_TOOL_PREFIX.length);
  const index = rest.indexOf("__");
  if (index < 0) return { server: rest, tool: rest };
  return {
    server: rest.slice(0, index),
    tool: rest.slice(index + 2) || rest.slice(0, index),
  };
}

export function toolLabel(name: string): string {
  const mcp = mcpToolParts(name);
  if (mcp) return `${mcp.server} · ${mcp.tool}`;
  return TOOL_META[name]?.label ?? name;
}
