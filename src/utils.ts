import type { Attachment, Conversation, ConversationGroup } from "./types";

const DAY = 24 * 60 * 60 * 1000;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function relativeTime(ts: number, now = Date.now()): string {
  const diff = now - ts;
  if (diff < 60 * 1000) return "刚刚";
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / DAY)} 天前`;
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function groupLabel(ts: number, now = Date.now()): { key: string; label: string } {
  const today = startOfDay(now);
  if (ts >= today) return { key: "today", label: "今天" };
  if (ts >= today - DAY) return { key: "yesterday", label: "昨天" };
  if (ts >= today - 7 * DAY) return { key: "week", label: "最近 7 天" };
  return { key: "older", label: "更早" };
}

/** 按更新时间把会话分组，组内按时间倒序 */
export function groupConversations(
  conversations: Conversation[],
  now = Date.now(),
): ConversationGroup[] {
  const buckets = new Map<string, ConversationGroup>();

  for (const conversation of conversations) {
    const { key, label } = groupLabel(conversation.updatedAt, now);
    const bucket = buckets.get(key) ?? { key, label, items: [] };
    bucket.items.push(conversation);
    buckets.set(key, bucket);
  }

  for (const bucket of buckets.values()) {
    bucket.items.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  return ["today", "yesterday", "week", "older"]
    .map((key) => buckets.get(key))
    .filter((bucket): bucket is ConversationGroup => Boolean(bucket));
}

export const uid = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/** 把附件里的图片生成 object URL，非图片返回 undefined */
export function fileToAttachment(file: File): Attachment {
  const isImage = file.type.startsWith("image/");
  return {
    id: uid("att"),
    name: file.name,
    size: file.size,
    kind: isImage ? "image" : "file",
    preview: isImage ? URL.createObjectURL(file) : undefined,
  };
}

export function revokeAttachment(attachment: Attachment): void {
  if (attachment.preview) URL.revokeObjectURL(attachment.preview);
}

/**
 * 浏览器能直接渲染的静态文件，可以交给内置浏览器打开。
 * SVG 也算：它是 XML，在查看器里看源码更有用，看渲染效果就走这个入口。
 */
export function isBrowserOpenable(path: string): boolean {
  return /\.(html?|xhtml|svg)$/i.test(path);
}

/**
 * 内置查看器可以直接预览的图片格式。
 * 与后端 `src-tauri/src/tools/fs.rs` 的 `image_mime()` 是同一份列表，改动要同步。
 */
export function isImageFile(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(path);
}

/** 一句话摘要，用于侧栏预览 */
export function summarize(text: string, attachments: Attachment[]): string {
  const body = text.replace(/\s+/g, " ").trim();
  if (body) return body.slice(0, 40);
  if (attachments.length) return `发送了 ${attachments.length} 个附件`;
  return "还没有消息";
}
