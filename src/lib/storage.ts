import type {
  Attachment,
  ChatMessage,
  Conversation,
  FileChange,
  ToolRun,
  ToolStatus,
} from "../types";

/** 结构版本号，将来改数据结构时用它做迁移 */
export const STORE_VERSION = 1;

/** 单条工具输出保存时的截断长度，避免文件体积失控 */
const MAX_TOOL_OUTPUT = 8000;
/** 最多保留的会话数，超出时丢弃最旧的 */
const MAX_CONVERSATIONS = 500;

export type ChatSnapshot = {
  version: number;
  savedAt: number;
  activeId: string;
  conversations: Conversation[];
};

/* ------------------------------ 写入前瘦身 ------------------------------ */

function shrinkTool(tool: ToolRun): ToolRun {
  const interrupted = tool.status === "running" || tool.status === "pending";
  const output =
    tool.output && tool.output.length > MAX_TOOL_OUTPUT
      ? `${tool.output.slice(0, MAX_TOOL_OUTPUT)}\n…（保存时已截断，原始长度 ${tool.output.length} 字符）`
      : tool.output;

  return {
    ...tool,
    output,
    // 上次退出时还在跑的工具，恢复后不该继续显示「执行中」
    status: interrupted ? "error" : tool.status,
    error: interrupted ? "应用已关闭，这次工具调用被中断" : tool.error,
  };
}

function shrinkMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    streaming: false,
    // blob URL 重启后就失效了，只保留元数据
    attachments: message.attachments?.map((attachment) => ({ ...attachment, preview: undefined })),
    tools: message.tools?.map(shrinkTool),
  };
}

/** 打包成可落盘的快照 */
export function buildSnapshot(conversations: Conversation[], activeId: string): ChatSnapshot {
  const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    version: STORE_VERSION,
    savedAt: Date.now(),
    activeId,
    conversations: sorted.slice(0, MAX_CONVERSATIONS).map((conversation) => ({
      ...conversation,
      messages: conversation.messages.map(shrinkMessage),
    })),
  };
}

/* ------------------------------ 读取后还原 ------------------------------ */

const TOOL_STATUSES: readonly ToolStatus[] = ["pending", "running", "done", "error"];

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function reviveChange(value: unknown): FileChange | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Partial<FileChange>;
  if (typeof item.path !== "string" || typeof item.diff !== "string") return undefined;
  return {
    path: item.path,
    kind: item.kind === "create" ? "create" : "modify",
    diff: item.diff,
    added: asNumber(item.added, 0),
    removed: asNumber(item.removed, 0),
    content: asString(item.content),
  };
}

function reviveAttachment(value: unknown): Attachment | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<Attachment>;
  if (typeof item.id !== "string" || typeof item.name !== "string") return null;
  return {
    id: item.id,
    name: item.name,
    size: asNumber(item.size, 0),
    kind: item.kind === "image" ? "image" : "file",
    // preview 是一次性的 blob URL，不恢复，界面上会退化成文件行
    preview: undefined,
  };
}

function reviveTool(value: unknown): ToolRun | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<ToolRun>;
  if (typeof item.id !== "string" || typeof item.name !== "string") return null;

  const raw = TOOL_STATUSES.includes(item.status as ToolStatus)
    ? (item.status as ToolStatus)
    : "done";

  return {
    id: item.id,
    name: item.name,
    args:
      item.args && typeof item.args === "object" && !Array.isArray(item.args)
        ? (item.args as Record<string, unknown>)
        : {},
    rawArguments: asString(item.rawArguments, "{}"),
    status: raw === "running" || raw === "pending" ? "error" : raw,
    output: typeof item.output === "string" ? item.output : undefined,
    error: typeof item.error === "string" ? item.error : undefined,
    change: reviveChange(item.change),
    startedAt: asNumber(item.startedAt, Date.now()),
    durationMs: typeof item.durationMs === "number" ? item.durationMs : undefined,
  };
}

function reviveMessage(value: unknown): ChatMessage | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<ChatMessage>;
  if (typeof item.id !== "string") return null;
  if (item.role !== "user" && item.role !== "assistant") return null;

  return {
    id: item.id,
    role: item.role,
    content: asString(item.content),
    createdAt: asNumber(item.createdAt, Date.now()),
    attachments: Array.isArray(item.attachments)
      ? item.attachments
          .map(reviveAttachment)
          .filter((entry): entry is Attachment => entry !== null)
      : undefined,
    reasoning: typeof item.reasoning === "string" ? item.reasoning : undefined,
    // 上次退出时残留的流式态不该继续
    streaming: false,
    tone: item.tone === "note" || item.tone === "error" ? item.tone : undefined,
    tools: Array.isArray(item.tools)
      ? item.tools.map(reviveTool).filter((entry): entry is ToolRun => entry !== null)
      : undefined,
  };
}

/**
 * 还原快照。
 * 逐字段校验而不是直接断言类型：文件可能被手工编辑过或来自旧版本，
 * 一条坏记录不应该让整个界面崩掉。
 */
export function reviveSnapshot(raw: unknown): ChatSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Partial<ChatSnapshot>;
  if (!Array.isArray(data.conversations)) return null;

  const conversations: Conversation[] = [];
  for (const entry of data.conversations) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<Conversation>;
    if (typeof item.id !== "string" || !Array.isArray(item.messages)) continue;

    conversations.push({
      id: item.id,
      title: asString(item.title, "未命名任务"),
      preview: asString(item.preview),
      updatedAt: asNumber(item.updatedAt, Date.now()),
      // 老记录没有 projectId，归入默认项目
      projectId: typeof item.projectId === "string" ? item.projectId : "",
      messages: item.messages
        .map(reviveMessage)
        .filter((message): message is ChatMessage => message !== null),
    });
  }

  if (conversations.length === 0) return null;

  const activeId =
    typeof data.activeId === "string" && conversations.some((c) => c.id === data.activeId)
      ? data.activeId
      : conversations[0].id;

  return { version: STORE_VERSION, savedAt: Date.now(), activeId, conversations };
}
