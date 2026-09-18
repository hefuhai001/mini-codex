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

export function toolLabel(name: string): string {
  return TOOL_META[name]?.label ?? name;
}
