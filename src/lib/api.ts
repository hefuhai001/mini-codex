import { Channel, invoke } from "@tauri-apps/api/core";
import type { Project } from "../types";

export type ProviderConfig = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
};

/** 一个外部 MCP 服务。字段用 camelCase 与 Rust 侧 `McpServer` 对齐。 */
export type McpServerConfig = {
  id: string;
  /** 展示名，同时决定工具名前缀 mcp__<slug>__<tool> */
  name: string;
  /** 关闭后不会连接，也不会注册工具 */
  enabled: boolean;
  /** http（Streamable HTTP）| stdio */
  transport: "http" | "stdio";
  /** http 传输的服务地址 */
  url: string;
  /** 可选，会以 Authorization: Bearer <token> 发送 */
  authToken: string;
  /** stdio 传输要拉起的命令 */
  command: string;
  args: string[];
  env: Record<string, string>;
  /** 规划 / 只读模式下是否也允许调用该服务的工具 */
  readOnly: boolean;
};

/** 「测试连接」返回的服务信息与工具清单 */
export type McpToolInfo = {
  name: string;
  description: string;
  readOnly: boolean;
};

export type McpTestResult = {
  serverName: string;
  serverVersion: string;
  protocolVersion: string;
  instructions: string;
  tools: McpToolInfo[];
};

export type AppSettings = {
  providers: ProviderConfig[];
  activeProviderId: string;
  activeModel: string;
  temperature: number;
  maxTokens: number | null;
  systemPrompt: string;
  /** 关闭后改用一次性请求，兼容不支持 SSE 的厂商 */
  stream: boolean;
  /** 当前工作空间根目录，空字符串表示未选择；跟随激活项目 */
  workspacePath: string;
  /** 已添加的项目（工作目录）列表 */
  projects: Project[];
  /** 当前激活的项目 id（目录路径），空表示默认项目 */
  activeProjectId: string;
  /** Agent 单次提问最多执行多少轮工具调用 */
  maxTurns: number;
  /** 终端与 run_command 使用的 shell：auto | powershell | pwsh | cmd | bash */
  shell: string;
  /** Agent 工作模式：agent | plan | readonly */
  mode: string;
  /** 外部 MCP 服务列表，工具在 Agent 运行时动态注册 */
  mcpServers: McpServerConfig[];
};

export const defaultSettings = (): AppSettings => ({
  providers: [],
  activeProviderId: "",
  activeModel: "",
  temperature: 0.7,
  maxTokens: null,
  systemPrompt: "",
  stream: true,
  workspacePath: "",
  projects: [],
  activeProjectId: "",
  maxTurns: 12,
  shell: "auto",
  mode: "agent",
  mcpServers: [],
});

/**
 * 发给后端的对话轮次。
 * 注意字段用 camelCase —— Rust 侧 ChatTurn 是 `rename_all = "camelCase"`，
 * 写成 snake_case 会被 serde 静默丢弃。
 * （真正发给厂商的 JSON 由 Rust 负责转回 OpenAI 的 snake_case 格式）
 */
export type ChatTurn = {
  role: "user" | "assistant" | "system" | "tool";
  content: string | null;
  /** assistant 发起工具调用时携带，原样透传给厂商 */
  toolCalls?: unknown;
  /** role = "tool" 时对应哪次调用 */
  toolCallId?: string;
};

export type ChatRequest = {
  requestId: string;
  provider: ProviderConfig;
  model: string;
  messages: ChatTurn[];
  temperature: number | null;
  maxTokens: number | null;
  systemPrompt: string | null;
  stream: boolean;
  /** OpenAI tools schema；为空表示普通对话 */
  tools?: unknown[];
};

/** 模型要求调用的一个工具 */
export type LlmToolCall = {
  id: string;
  name: string;
  /** 原始 JSON 字符串 */
  arguments: string;
};

export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "toolCalls"; calls: LlmToolCall[] }
  | { type: "done"; finishReason: string | null; usage?: unknown }
  | { type: "error"; message: string };

/** 是否运行在 Tauri 容器里（浏览器里跑 vite dev 时为 false） */
export function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const STORAGE_KEY = "codex.settings";

/* ------------------------------ 设置读写 ------------------------------ */

export async function loadSettings(): Promise<AppSettings> {
  if (!isDesktop()) {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultSettings();
    try {
      const stored = JSON.parse(raw) as Partial<AppSettings>;
      return {
        ...defaultSettings(),
        ...stored,
        projects: stored.projects ?? [],
        mcpServers: (stored.mcpServers ?? []).map(normalizeMcpServer),
      };
    } catch {
      return defaultSettings();
    }
  }

  const raw = await invoke<Partial<AppSettings>>("load_settings");
  return {
    ...defaultSettings(),
    ...raw,
    providers: raw.providers ?? [],
    projects: raw.projects ?? [],
    mcpServers: (raw.mcpServers ?? []).map(normalizeMcpServer),
  };
}

/** 补全 MCP 服务的缺省字段，避免旧配置里缺项导致渲染报错 */
export function normalizeMcpServer(server: McpServerConfig): McpServerConfig {
  return {
    ...server,
    enabled: server.enabled ?? true,
    transport: server.transport === "stdio" ? "stdio" : "http",
    url: server.url ?? "",
    authToken: server.authToken ?? "",
    command: server.command ?? "",
    args: server.args ?? [],
    env: server.env ?? {},
    readOnly: server.readOnly ?? false,
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (!isDesktop()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return;
  }
  await invoke("save_settings", { settings });
}

export async function settingsFilePath(): Promise<string> {
  if (!isDesktop()) return "（浏览器预览模式下不写文件）";
  return invoke<string>("settings_file_path");
}

/**
 * 在系统文件管理器中打开应用数据目录。
 * 目录不存在时由后端补建，避免“path doesn't exist”。
 */
export async function openDataDir(): Promise<void> {
  if (!isDesktop()) return;
  await invoke("open_data_dir");
}

/** 用系统文件管理器（Windows 资源管理器）打开指定目录 */
export async function openProjectDir(path: string): Promise<void> {
  if (!isDesktop()) {
    throw new Error("浏览器预览模式无法打开系统文件管理器");
  }
  await invoke("open_project_dir", { path });
}

/* ------------------------------ 聊天记录 ------------------------------ */

const CHAT_STORAGE_KEY = "codex.conversations";

/**
 * 读取聊天记录快照。
 * 返回值不做类型断言：文件可能来自旧版本或手工编辑过，
 * 交给 lib/storage.ts 的 reviveSnapshot 逐字段校验。
 */
export async function loadChatStore(): Promise<unknown | null> {
  if (!isDesktop()) {
    const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  return invoke<unknown | null>("load_chat_store");
}

export async function saveChatStore(data: unknown): Promise<void> {
  if (!isDesktop()) {
    window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(data));
    return;
  }
  await invoke("save_chat_store", { data });
}

export async function clearChatStore(): Promise<void> {
  if (!isDesktop()) {
    window.localStorage.removeItem(CHAT_STORAGE_KEY);
    return;
  }
  await invoke("clear_chat_store");
}

export async function chatStorePath(): Promise<string> {
  if (!isDesktop()) return "（浏览器预览模式保存在 localStorage）";
  return invoke<string>("chat_store_path");
}

/* ------------------------------ 厂商能力 ------------------------------ */

export async function listModels(provider: ProviderConfig): Promise<string[]> {
  if (!isDesktop()) {
    throw new Error("浏览器预览模式无法拉取模型列表，请在桌面端运行");
  }
  return invoke<string[]>("list_models", { provider });
}

export async function testProvider(provider: ProviderConfig, model: string): Promise<string> {
  if (!isDesktop()) {
    return "浏览器预览模式跳过真实请求，请在桌面端测试";
  }
  return invoke<string>("test_provider", { provider, model });
}

/* ------------------------------ MCP 服务 ------------------------------ */

/**
 * 连接一次 MCP 服务：握手 + 拉取工具列表。
 * 既用于设置里的「测试连接」，也是排查配置问题的第一手段。
 */
export async function testMcpServer(server: McpServerConfig): Promise<McpTestResult> {
  if (!isDesktop()) {
    throw new Error("浏览器预览模式无法连接 MCP 服务，请在桌面端运行");
  }
  return invoke<McpTestResult>("mcp_test_server", { server });
}

/* ------------------------------ 对话流 ------------------------------ */

const mockCancelled = new Set<string>();
const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

async function mockChatStream(
  request: ChatRequest,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  const lastUser = [...request.messages].reverse().find((m) => m.role === "user");
  const reply = [
    "> 浏览器预览模式：没有连接真实后端，这里是本地模拟输出，用来验证 markdown 渲染。",
    "",
    `本次请求用了 **${request.model}**，携带 ${request.messages.length} 条历史消息。`,
    lastUser?.content ? `你最后一句是「${lastUser.content.slice(0, 40)}」。` : "",
    "",
    "## 支持的语法",
    "",
    "- 无序列表、*斜体*、**粗体**、~~删除线~~",
    "- 行内代码：`npm run tauri dev`",
    "- 任务列表：",
    "",
    "- [x] 代码高亮",
    "- [x] 表格",
    "- [ ] 公式",
    "",
    "### 代码块",
    "",
    "```ts",
    "type ChatEvent =",
    '  | { type: "delta"; text: string }',
    '  | { type: "done"; finishReason: string | null };',
    "```",
    "",
    "### 表格",
    "",
    "| 能力 | 状态 | 说明 |",
    "| --- | :---: | --- |",
    "| 流式输出 | ✅ | 通过 ipc Channel 逐块推送 |",
    "| 工具调用 | ✅ | 需要在桌面端并选择工作空间 |",
    "",
    "外链会交给系统浏览器打开，比如 [Tauri 文档](https://v2.tauri.app/)。",
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  await sleep(250);
  const chunks = reply.match(/[\s\S]{1,8}/g) ?? [];
  for (const chunk of chunks) {
    if (mockCancelled.has(request.requestId)) {
      mockCancelled.delete(request.requestId);
      onEvent({ type: "done", finishReason: "cancelled" });
      return;
    }
    onEvent({ type: "delta", text: chunk });
    await sleep(16);
  }
  onEvent({ type: "done", finishReason: "stop" });
}

export async function chatStream(
  request: ChatRequest,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  if (!isDesktop()) {
    await mockChatStream(request, onEvent);
    return;
  }

  let settled = false;
  const channel = new Channel<ChatEvent>();
  channel.onmessage = (event) => {
    if (event.type === "error" || event.type === "done") settled = true;
    onEvent(event);
  };

  try {
    await invoke("chat_stream", { request, onEvent: channel });
  } catch (error) {
    // chat_stream 失败前已经推过 Error 事件，避免重复提示
    if (!settled) {
      onEvent({ type: "error", message: String(error) });
    }
  }
}

export async function cancelChat(requestId: string): Promise<void> {
  if (!isDesktop()) {
    mockCancelled.add(requestId);
    return;
  }
  await invoke("cancel_chat", { requestId });
}

/* ------------------------------ 工作区与工具 ------------------------------ */

export type DirEntry = {
  name: string;
  path: string;
  kind: "dir" | "file";
  size: number;
};

export type ReadResult = {
  path: string;
  content: string;
  offset: number;
  totalLines: number;
  truncated: boolean;
  binary: boolean;
};

/**
 * 可编辑文档。
 * 编辑必须走 `ws_read_document`：`ws_read_file` 是给模型看的预览，
 * 会截断行数、压掉超长行，拿它的结果保存会把文件截短。
 */
export type Document = {
  path: string;
  content: string;
  editable: boolean;
  /** 不可编辑的原因；可编辑时为空串 */
  reason: string;
  truncated: boolean;
  /** 换行风格：crlf | lf */
  eol: string;
};

/** 图片预览结果：内容以 data URL 返回，前端直接丢给 `<img src>` */
export type ImageResult = {
  path: string;
  dataUrl: string;
  mime: string;
  size: number;
};

export type WsFileChange = {
  path: string;
  kind: "create" | "modify";
  diff: string;
  added: number;
  removed: number;
  content: string;
};

export type CommandResult = {
  command: string;
  cwd: string;
  /** 实际使用的 shell，例如 PowerShell / cmd */
  shell: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
};

export type GrepMatch = {
  path: string;
  line: number;
  text: string;
};

const NEEDS_DESKTOP = "该能力需要在桌面端运行（npm run tauri dev）";

export async function wsInfo(workspace: string): Promise<string> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<string>("ws_info", { workspace });
}

export async function wsListDir(workspace: string, path?: string): Promise<DirEntry[]> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<DirEntry[]>("ws_list_dir", { workspace, path: path ?? null });
}

export async function wsReadFile(
  workspace: string,
  path: string,
  offset?: number,
  limit?: number,
): Promise<ReadResult> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<ReadResult>("ws_read_file", {
    workspace,
    path,
    offset: offset ?? null,
    limit: limit ?? null,
  });
}

/** 读取完整文档用于编辑；二进制与超大文件会标记为不可编辑 */
export async function wsReadDocument(workspace: string, path: string): Promise<Document> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<Document>("ws_read_document", { workspace, path });
}

/** 读取工作区内的图片用于预览；超过后端上限时返回错误 */
export async function wsReadImage(workspace: string, path: string): Promise<ImageResult> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<ImageResult>("ws_read_image", { workspace, path });
}

export async function wsWriteFile(
  workspace: string,
  path: string,
  content: string,
): Promise<WsFileChange> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<WsFileChange>("ws_write_file", { workspace, path, content });
}

export async function wsEditFile(
  workspace: string,
  path: string,
  oldString: string,
  newString: string,
  replaceAll = false,
): Promise<WsFileChange> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<WsFileChange>("ws_edit_file", {
    workspace,
    path,
    oldString,
    newString,
    replaceAll,
  });
}

export async function wsSearchFiles(
  workspace: string,
  pattern: string,
  limit?: number,
): Promise<string[]> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<string[]>("ws_search_files", { workspace, pattern, limit: limit ?? null });
}

export async function wsGrep(
  workspace: string,
  pattern: string,
  path?: string,
  limit?: number,
): Promise<GrepMatch[]> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<GrepMatch[]>("ws_grep", {
    workspace,
    pattern,
    path: path ?? null,
    limit: limit ?? null,
  });
}

export async function wsRunCommand(
  workspace: string,
  command: string,
  cwd?: string,
  timeoutMs?: number,
  shell?: string,
): Promise<CommandResult> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<CommandResult>("ws_run_command", {
    workspace,
    command,
    cwd: cwd ?? null,
    timeoutMs: timeoutMs ?? null,
    shell: shell ?? null,
  });
}

export async function wsShellLabel(shell?: string): Promise<string> {
  if (!isDesktop()) return shell === "cmd" ? "cmd" : "PowerShell";
  return invoke<string>("ws_shell_label", { shell: shell ?? null });
}

/* ------------------------------ 内嵌浏览器 ------------------------------ */

/**
 * 面板里的浏览视图占位区域，单位是逻辑像素，
 * 直接取 `getBoundingClientRect()` 即可（窗口无边框，客户区即整窗）。
 */
export type BrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * 把工作区里的文件转成浏览视图能加载的 `file://` 地址。
 * 路径由后端过一遍工作区沙箱，真正的转义（盘符、空格、中文）也在后端做。
 */
export async function browserFileUrl(workspace: string, path: string): Promise<string> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  return invoke<string>("browser_file_url", { workspace, path });
}

/**
 * 用原生子 Webview 打开网页。
 * 不用 iframe 是因为目标站点返回 `X-Frame-Options` 时浏览器会拒绝渲染，
 * 面板只会一片空白。子 Webview 是顶层浏览上下文，不受该响应头限制。
 */
export async function browserOpen(
  label: string,
  url: string,
  bounds: BrowserBounds,
): Promise<void> {
  if (!isDesktop()) throw new Error(NEEDS_DESKTOP);
  await invoke("browser_open", { label, url, ...bounds });
}

/** 跟随面板宽度与窗口尺寸调整浏览视图，视图不存在时后端会静默忽略 */
export async function browserSetBounds(label: string, bounds: BrowserBounds): Promise<void> {
  if (!isDesktop()) return;
  await invoke("browser_set_bounds", { label, ...bounds });
}

export async function browserAction(
  label: string,
  action: "back" | "forward" | "reload",
): Promise<void> {
  if (!isDesktop()) return;
  await invoke("browser_action", { label, action });
}

/** 原生视图永远盖在 HTML 之上，弹窗打开时要把它藏起来 */
export async function browserSetVisible(label: string, visible: boolean): Promise<void> {
  if (!isDesktop()) return;
  await invoke("browser_set_visible", { label, visible });
}

export async function browserClose(label: string): Promise<void> {
  if (!isDesktop()) return;
  await invoke("browser_close", { label });
}

/* ------------------------------ 后端 ReAct Agent ------------------------------ */

/**
 * 后端 Agent 推来的事件。
 * 与 ChatEvent 的区别：一次 `agentRun` 会跑完整个
 * 「请求模型 → 执行工具 → 回灌 → 再请求」循环，所以事件里带上了轮次与工具起止。
 */
export type AgentEvent =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "step"; turn: number; maxTurns: number; mode: string }
  | { type: "toolStart"; callId: string; name: string; args: string }
  | {
      type: "toolEnd";
      callId: string;
      name: string;
      status: "done" | "error" | "denied";
      output: string;
      error?: string;
      change?: WsFileChange;
    }
  | { type: "notice"; text: string }
  | {
      type: "done";
      finishReason: string | null;
      usage?: unknown;
      turns: number;
      stopped: boolean;
      mode: string;
    }
  | { type: "error"; message: string };

/** 启动一次后端 Agent 执行。循环的轮次由后端自己控制。 */
export type AgentRunRequest = {
  requestId: string;
  provider: ProviderConfig;
  model: string;
  messages: ChatTurn[];
  temperature: number | null;
  maxTokens: number | null;
  /** 用户自定义提示词，后端会拼接成完整的 ReAct system prompt */
  systemPrompt: string | null;
  stream: boolean;
  /** agent | plan | readonly */
  mode: string;
  maxTurns: number;
  workspace: string;
  shell: string;
  /** 启用的 MCP 服务，后端会在开跑前连接并注册它们的工具 */
  mcpServers: McpServerConfig[];
};

/** 浏览器预览模式下的假事件流，保证界面在没连后端时也能走通 */
async function mockAgentRun(
  request: AgentRunRequest,
  onEvent: (event: AgentEvent) => void,
): Promise<void> {
  onEvent({ type: "step", turn: 1, maxTurns: request.maxTurns, mode: request.mode });
  await mockChatStream(request, (event) => {
    if (event.type === "delta") onEvent({ type: "delta", text: event.text });
    else if (event.type === "reasoning") onEvent({ type: "reasoning", text: event.text });
  });
  onEvent({
    type: "done",
    finishReason: "stop",
    turns: 1,
    stopped: false,
    mode: request.mode,
  });
}

export async function agentRun(
  request: AgentRunRequest,
  onEvent: (event: AgentEvent) => void,
): Promise<void> {
  if (!isDesktop()) {
    await mockAgentRun(request, onEvent);
    return;
  }

  let settled = false;
  const channel = new Channel<AgentEvent>();
  channel.onmessage = (event) => {
    if (event.type === "error" || event.type === "done") settled = true;
    onEvent(event);
  };

  try {
    await invoke("agent_run", { request, onEvent: channel });
  } catch (error) {
    // agent_run 失败前已经推过 error 事件，避免重复提示
    if (!settled) {
      onEvent({ type: "error", message: String(error) });
    }
  }
}
