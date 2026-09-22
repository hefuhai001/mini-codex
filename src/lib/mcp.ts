import type { McpServerConfig } from "./api";
import { uid } from "../utils";

export type McpPreset = {
  name: string;
  transport: "http" | "stdio";
  /** http 传输的地址 */
  url?: string;
  /** stdio 传输的命令与参数 */
  command?: string;
  args?: string[];
  hint: string;
};

/**
 * 常见 MCP 服务模板。
 *
 * 只覆盖「装上就能连」的几种，其余走「自定义」手动填写。
 * stdio 的命令在 Windows 下由 `cmd /C` 启动，所以 `npx` / `uv` 这类脚本可以直接写。
 */
export const MCP_PRESETS: McpPreset[] = [
  {
    name: "Word 转 PDF",
    transport: "http",
    url: "http://127.0.0.1:8000/mcp",
    hint: "本地 django-mcp 服务，需先启动 uvicorn（默认 8000 端口）",
  },
  {
    name: "文件系统",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    hint: "官方 filesystem server，需要本机有 Node.js",
  },
  {
    name: "自定义",
    transport: "http",
    hint: "手动填写服务地址或启动命令",
  },
];

export function createMcpServer(preset?: McpPreset): McpServerConfig {
  return {
    id: uid("mcp"),
    name: preset && preset.name !== "自定义" ? preset.name : "",
    enabled: true,
    transport: preset?.transport ?? "http",
    url: preset?.url ?? "",
    authToken: "",
    command: preset?.command ?? "",
    args: preset?.args ? [...preset.args] : [],
    env: {},
    readOnly: false,
  };
}

/** 把 `KEY=VALUE` 多行文本解析成 env 对象，忽略空行与 # 注释 */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (!key) continue;
    env[key] = line.slice(index + 1).trim();
  }
  return env;
}

/** 把 env 对象还原成 `KEY=VALUE` 多行文本，供编辑框展示 */
export function formatEnv(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

/** 参数一行一个，忽略空行 */
export function parseArgs(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function formatArgs(args: string[]): string {
  return args.join("\n");
}

/** 工具卡片/列表中展示用的服务简介 */
export function describeMcpServer(server: McpServerConfig): string {
  return server.transport === "stdio"
    ? `${server.command} ${server.args.join(" ")}`.trim() || "未填写启动命令"
    : server.url.trim() || "未填写服务地址";
}
