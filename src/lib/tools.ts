import {
  wsEditFile,
  wsGrep,
  wsListDir,
  wsReadFile,
  wsRunCommand,
  wsSearchFiles,
  wsWriteFile,
} from "./api";
import { formatBytes } from "../utils";
import type { FileChange } from "../types";

export type ToolExecution = {
  /** 回传给模型的文本结果 */
  output: string;
  /** 失败信息，同时用于 UI 标记 */
  error?: string;
  /** 文件类工具产生的变化 */
  change?: FileChange;
};

export type ToolMeta = {
  /** 中文短名，用于工具卡片标题 */
  label: string;
  /** 卡片副标题取哪个参数 */
  summaryKey: string;
};

/** OpenAI function calling 的工具清单 */
export const TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "list_dir",
      description:
        "列出工作区内某个目录的条目。不传 path 时列出工作区根目录。适合在动手前先了解项目结构。",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "相对于工作区根目录的目录路径，例如 src 或 src/components。省略表示根目录。",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "读取工作区内的文本文件内容。大文件请配合 offset/limit 分段读取。修改文件前必须先读一次原文。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对于工作区根目录的文件路径，例如 src/App.tsx" },
          offset: { type: "integer", description: "起始行号，从 0 开始。默认 0。" },
          limit: { type: "integer", description: "最多读取多少行，默认 800，上限 2000。" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description:
        "把内容整体写入文件，文件不存在则创建，存在则完全覆盖。只适合新建文件或整体重写；局部修改请用 edit_file。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对于工作区根目录的文件路径" },
          content: { type: "string", description: "要写入的完整文件内容" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "在文件里做精确的字符串替换。old_string 必须与原文完全一致（含缩进和空行），且默认要求在文件中唯一出现。这是修改已有文件的首选方式。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对于工作区根目录的文件路径" },
          old_string: { type: "string", description: "要被替换掉的原文片段，必须与文件内容逐字符一致" },
          new_string: { type: "string", description: "替换后的新内容，可以是空字符串表示删除" },
          replace_all: {
            type: "boolean",
            description: "为 true 时替换所有匹配项，默认 false（要求唯一匹配）",
          },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description:
        "按文件名或路径查找文件。只写文件名模式（如 *.ts）会匹配任意目录下的同名文件；带斜杠（如 src/**/*.tsx）则匹配相对路径。",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "glob 模式，例如 *.ts、*.json、src/**/*.tsx" },
          limit: { type: "integer", description: "最多返回多少条，默认 200" },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grep",
      description:
        "在工作区的文件内容里搜索文本（大小写不敏感）。返回 文件路径:行号:该行内容。用来定位某个符号或字符串在哪里被使用。",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "要搜索的文本片段" },
          path: { type: "string", description: "限定搜索的子目录或文件，省略表示整个工作区" },
          limit: { type: "integer", description: "最多返回多少条匹配，默认 200" },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description:
        "在工作区内执行一条 shell 命令并返回输出。Windows 默认用 PowerShell（ls / cat / rm / pwd 等别名可用），也可在设置里切换成 cmd。适合跑构建、测试、安装依赖、查看 git 状态。长时间运行的命令请调大 timeout_ms。",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "要执行的完整命令，例如 npm test" },
          cwd: { type: "string", description: "相对工作区根目录的工作目录，省略表示根目录" },
          timeout_ms: {
            type: "integer",
            description: "超时毫秒数，默认 120000（2 分钟），最大建议 600000",
          },
        },
        required: ["command"],
      },
    },
  },
] as const;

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

/* ------------------------------ 参数读取 ------------------------------ */

function readString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

function readNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "true";
  return false;
}

/* ------------------------------ 结果格式化 ------------------------------ */

function describeChange(change: FileChange, verb: string): string {
  const action = change.kind === "create" ? "新建" : verb;
  return `${action} ${change.path} 成功（+${change.added} / -${change.removed} 行）`;
}

/* ------------------------------ 执行入口 ------------------------------ */

/**
 * 执行一次工具调用。
 * 所有文件操作都由 Rust 侧的工作区沙箱做路径校验，越界会直接报错。
 */
export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  workspace: string,
  shell: string,
): Promise<ToolExecution> {
  try {
    switch (name) {
      case "list_dir": {
        const target = readString(args, "path");
        const entries = await wsListDir(workspace, target || undefined);
        if (entries.length === 0) {
          return { output: `${target || "."} 是空目录。` };
        }
        const lines = entries.map((entry) =>
          entry.kind === "dir"
            ? `[目录] ${entry.path}/`
            : `[文件] ${entry.path} (${formatBytes(entry.size)})`,
        );
        return {
          output: `${target || "."} 下共 ${entries.length} 项：\n${lines.join("\n")}`,
        };
      }

      case "read_file": {
        const path = readString(args, "path");
        if (!path) return { output: "缺少 path 参数。", error: "缺少 path 参数" };

        const result = await wsReadFile(
          workspace,
          path,
          readNumber(args, "offset"),
          readNumber(args, "limit"),
        );
        if (result.binary) {
          return { output: `${result.path} 是二进制文件，未读取内容。` };
        }

        const from = result.offset + 1;
        const to = result.offset + result.content.split("\n").length;
        const header = `文件 ${result.path}，共 ${result.totalLines} 行，下面是第 ${from}-${to} 行：`;
        const tail = result.truncated
          ? `\n\n（还有 ${result.totalLines - to} 行未显示，可用 offset=${to} 继续读取）`
          : "";

        return { output: `${header}\n\`\`\`\n${result.content}\n\`\`\`${tail}` };
      }

      case "write_file": {
        const path = readString(args, "path");
        const content = readString(args, "content");
        if (!path) return { output: "缺少 path 参数。", error: "缺少 path 参数" };

        const change = await wsWriteFile(workspace, path, content);
        return { output: describeChange(change, "写入"), change };
      }

      case "edit_file": {
        const path = readString(args, "path");
        const oldString = readString(args, "old_string");
        const newString = readString(args, "new_string");
        if (!path) return { output: "缺少 path 参数。", error: "缺少 path 参数" };
        if (!oldString) return { output: "缺少 old_string 参数。", error: "缺少 old_string 参数" };

        const change = await wsEditFile(
          workspace,
          path,
          oldString,
          newString,
          readBoolean(args, "replace_all"),
        );
        return { output: describeChange(change, "修改"), change };
      }

      case "search_files": {
        const pattern = readString(args, "pattern");
        if (!pattern) return { output: "缺少 pattern 参数。", error: "缺少 pattern 参数" };

        const files = await wsSearchFiles(workspace, pattern, readNumber(args, "limit"));
        if (files.length === 0) {
          return { output: `没有找到匹配 ${pattern} 的文件。` };
        }
        return { output: `匹配 ${pattern} 的文件共 ${files.length} 个：\n${files.join("\n")}` };
      }

      case "grep": {
        const pattern = readString(args, "pattern");
        if (!pattern) return { output: "缺少 pattern 参数。", error: "缺少 pattern 参数" };

        const matches = await wsGrep(
          workspace,
          pattern,
          readString(args, "path") || undefined,
          readNumber(args, "limit"),
        );
        if (matches.length === 0) {
          return { output: `没有找到包含「${pattern}」的内容。` };
        }
        const lines = matches.map((m) => `${m.path}:${m.line}: ${m.text}`);
        return { output: `找到 ${matches.length} 处匹配：\n${lines.join("\n")}` };
      }

      case "run_command": {
        const command = readString(args, "command");
        if (!command) return { output: "缺少 command 参数。", error: "缺少 command 参数" };

        const result = await wsRunCommand(
          workspace,
          command,
          readString(args, "cwd") || undefined,
          readNumber(args, "timeout_ms"),
          shell,
        );

        const parts = [
          `$ ${result.command}`,
          `${result.shell} · 退出码 ${result.exitCode ?? "未知"} · ${result.durationMs}ms`,
        ];
        if (result.timedOut) parts.push("⚠️ 命令超时并被强制终止");
        if (result.stdout.trim()) parts.push(`stdout:\n${result.stdout.trimEnd()}`);
        if (result.stderr.trim()) parts.push(`stderr:\n${result.stderr.trimEnd()}`);
        if (!result.stdout.trim() && !result.stderr.trim()) parts.push("(没有任何输出)");

        const failed = result.timedOut || (result.exitCode ?? 0) !== 0;
        return {
          output: parts.join("\n\n"),
          error: failed ? `命令退出码 ${result.exitCode ?? "未知"}` : undefined,
        };
      }

      default:
        return { output: `未知工具：${name}`, error: `未知工具：${name}` };
    }
  } catch (error) {
    const message = String(error);
    return { output: `工具执行失败：${message}`, error: message };
  }
}
