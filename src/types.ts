/** 附件：图片走缩略图预览，其它按文件行展示 */
export type Attachment = {
  id: string;
  name: string;
  size: number;
  kind: "image" | "file";
  /** 图片的 object URL */
  preview?: string;
};

/** 一次文件写入/编辑产生的变化 */
export type FileChange = {
  path: string;
  kind: "create" | "modify";
  /** unified diff 文本 */
  diff: string;
  added: number;
  removed: number;
  content: string;
};

export type ToolStatus = "pending" | "running" | "done" | "error";

/** 模型发起的一次工具调用及其执行结果 */
export type ToolRun = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * 模型给出的原始 arguments 字符串。
   * 重放历史时用它而不是 JSON.stringify(args)，
   * 参数恰好不是合法 JSON 时也不会被我们改写成 "{}"。
   */
  rawArguments: string;
  status: ToolStatus;
  /** 回传给模型的文本结果 */
  output?: string;
  error?: string;
  /** 文件类工具产生的变化，用于 diff 面板 */
  change?: FileChange;
  startedAt: number;
  durationMs?: number;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  attachments?: Attachment[];
  /** 模型返回的思维链 */
  reasoning?: string;
  /** 正在流式接收中 */
  streaming?: boolean;
  /** 弱化展示的系统文案，或错误提示 */
  tone?: "note" | "error";
  /** 这条回复里模型执行过的工具 */
  tools?: ToolRun[];
};

export type Conversation = {
  id: string;
  title: string;
  preview: string;
  updatedAt: number;
  messages: ChatMessage[];
};

export type ConversationGroup = {
  key: string;
  label: string;
  items: Conversation[];
};

export type SendPayload = {
  text: string;
  attachments: Attachment[];
};
