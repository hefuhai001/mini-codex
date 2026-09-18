import { memo, useEffect, useRef, useState } from "react";
import Markdown from "./Markdown";
import { MessageAttachments } from "./AttachmentList";
import {
  AlertIcon,
  ArrowDownIcon,
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  LoaderIcon,
  RefreshIcon,
  SparkIcon,
  ToolIcon,
} from "./Icons";
import { TOOL_META, toolLabel } from "../lib/tools";
import { formatTime } from "../utils";
import type { ChatMessage, ToolRun, ToolStatus } from "../types";

function AssistantAvatar() {
  return (
    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-line bg-panel text-muted">
      <SparkIcon className="size-3.5" />
    </span>
  );
}

/** 折叠展示模型返回的思维链 */
function ReasoningBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-line bg-panel2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-dim transition hover:text-fg"
      >
        <ChevronIcon className={`size-3 transition ${open ? "" : "-rotate-90"}`} />
        思考过程
        <span className="ml-auto font-mono text-[10px]">{text.length} 字</span>
      </button>
      {open && (
        <pre className="max-h-56 overflow-auto border-t border-line px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-dim">
          {text}
        </pre>
      )}
    </div>
  );
}

const TOOL_STATUS_COLOR: Record<ToolStatus, string> = {
  pending: "text-dim",
  running: "text-brand",
  done: "text-emerald-400",
  error: "text-rose-400",
};

function ToolStatusIcon({ status }: { status: ToolStatus }) {
  if (status === "running") return <LoaderIcon className="size-3.5 animate-spin" />;
  if (status === "error") return <AlertIcon className="size-3.5" />;
  if (status === "done") return <CheckIcon className="size-3.5" />;
  return <ToolIcon className="size-3.5" />;
}

/** 一次工具调用的可展开卡片 */
function ToolCard({ tool }: { tool: ToolRun }) {
  const [open, setOpen] = useState(false);
  const meta = TOOL_META[tool.name];
  const summary = meta ? tool.args[meta.summaryKey] : undefined;
  const summaryText = typeof summary === "string" ? summary : "";

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-panel">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition hover:bg-panel2"
      >
        <span className={`shrink-0 ${TOOL_STATUS_COLOR[tool.status]}`}>
          <ToolStatusIcon status={tool.status} />
        </span>
        <span className="shrink-0 text-[11.5px] text-fg/90">{toolLabel(tool.name)}</span>
        {summaryText && (
          <span className="min-w-0 truncate font-mono text-[11px] text-dim">{summaryText}</span>
        )}
        {tool.change && (
          <span className="shrink-0 font-mono text-[10px]">
            <span className="text-emerald-400">+{tool.change.added}</span>
            <span className="text-rose-400/80"> -{tool.change.removed}</span>
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {tool.durationMs !== undefined && (
            <span className="font-mono text-[10px] text-dim">{tool.durationMs}ms</span>
          )}
          <ChevronIcon className={`size-3 text-dim transition ${open ? "" : "-rotate-90"}`} />
        </span>
      </button>

      {open && (
        <div className="border-t border-line px-2.5 py-2">
          <p className="mb-1 font-mono text-[10px] text-dim">参数</p>
          <pre className="overflow-x-auto rounded border border-line bg-bg px-2 py-1.5 font-mono text-[10.5px] text-fg/80">
            {JSON.stringify(tool.args, null, 2)}
          </pre>

          {tool.output !== undefined && (
            <>
              <p className="mt-2 mb-1 font-mono text-[10px] text-dim">结果</p>
              <pre className="max-h-60 overflow-auto rounded border border-line bg-bg px-2 py-1.5 font-mono text-[10.5px] whitespace-pre-wrap text-fg/80">
                {tool.output}
              </pre>
            </>
          )}

          {tool.error && <p className="mt-1.5 text-[11px] text-rose-400">{tool.error}</p>}
        </div>
      )}
    </div>
  );
}

type BubbleProps = {
  message: ChatMessage;
  modelName: string;
  canRegenerate: boolean;
  onRegenerate: () => void;
};

/**
 * 用 memo 包住：流式输出时每来一个 delta 都会重建 messages 数组，
 * 只有内容真正变化的那条消息需要重新解析 markdown。
 */
const Bubble = memo(function Bubble({
  message,
  modelName,
  canRegenerate,
  onRegenerate,
}: BubbleProps) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  if (message.role === "user") {
    // 用户输入按字面量展示，不解析 markdown
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-elev px-4 py-2.5">
          {message.attachments && message.attachments.length > 0 && (
            <MessageAttachments items={message.attachments} />
          )}
          {message.content && (
            <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap">{message.content}</p>
          )}
        </div>
        <span className="pr-1 font-mono text-[10px] text-dim">
          {formatTime(message.createdAt)} · 你
        </span>
      </div>
    );
  }

  if (message.tone === "note") {
    return (
      <div className="flex items-center justify-center gap-1.5 text-[11.5px] text-dim">
        <AlertIcon className="size-3.5" />
        {message.content}
      </div>
    );
  }

  if (message.tone === "error") {
    return (
      <div className="flex gap-3">
        <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-rose-500/40 bg-rose-500/10 text-rose-300">
          <AlertIcon className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-rose-200/90">
            {message.content}
          </p>
          <p className="mt-1.5 font-mono text-[10px] text-dim">
            可在左下角头像 → 模型设置里检查地址、API Key 与模型名
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="group flex gap-3">
      <AssistantAvatar />
      <div className="min-w-0 flex-1 pt-0.5">
        {message.reasoning && <ReasoningBlock text={message.reasoning} />}

        <div className={`md text-fg/90 ${message.streaming ? "md-streaming" : ""}`}>
          <Markdown content={message.content} />
        </div>

        {message.tools && message.tools.length > 0 && (
          <div className="mt-2 space-y-1.5">
            {message.tools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} />
            ))}
          </div>
        )}

        <div className="mt-1.5 flex items-center gap-2">
          <span className="truncate font-mono text-[10px] text-dim">
            {message.streaming ? "正在生成…" : `${formatTime(message.createdAt)} · ${modelName}`}
          </span>
          <span className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={copy}
              title="复制这条回复"
              className="grid size-6 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
            >
              {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            </button>
            {canRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                title="重新生成"
                className="grid size-6 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
              >
                <RefreshIcon className="size-3.5" />
              </button>
            )}
          </span>
        </div>
      </div>
    </div>
  );
});

function Typing({ modelName }: { modelName: string }) {
  return (
    <div className="flex gap-3">
      <AssistantAvatar />
      <div className="flex items-center gap-2 pt-2">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-1.5 animate-bounce rounded-full bg-dim"
            style={{ animationDelay: `${i * 120}ms` }}
          />
        ))}
        <span className="ml-1 font-mono text-[10px] text-dim">{modelName} 正在思考</span>
      </div>
    </div>
  );
}

type Props = {
  conversationId: string;
  messages: ChatMessage[];
  generating: boolean;
  modelName: string;
  onRegenerate: () => void;
};

export default function MessageList({
  conversationId,
  messages,
  generating,
  modelName,
  onRegenerate,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastConversationId = useRef(conversationId);
  const [atBottom, setAtBottom] = useState(true);

  const lastAssistantId = [...messages].reverse().find((m) => m.role === "assistant")?.id;
  // 已经建好空消息在等首字时，才显示独立的「正在思考」
  const last = messages[messages.length - 1];
  const waiting = generating && Boolean(last?.streaming) && !last?.content && !last?.reasoning;

  function scrollToBottom(behavior: ScrollBehavior) {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }

  // 切换会话时直接跳到底部，同一会话内新消息平滑滚动
  useEffect(() => {
    const switched = lastConversationId.current !== conversationId;
    lastConversationId.current = conversationId;
    if (switched) {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      setAtBottom(true);
      return;
    }
    if (atBottom) scrollToBottom("smooth");
  }, [conversationId, messages.length, generating, atBottom]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtBottom(distance < 80);
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8 pb-4">
          {messages.map((message) => (
            <Bubble
              key={message.id}
              message={message}
              modelName={modelName}
              canRegenerate={!generating && message.id === lastAssistantId}
              onRegenerate={onRegenerate}
            />
          ))}
          {waiting && <Typing modelName={modelName} />}
        </div>
      </div>

      {!atBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          title="回到底部"
          className="absolute bottom-4 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-line bg-elev text-muted shadow-lg shadow-black/40 transition hover:text-fg"
        >
          <ArrowDownIcon className="size-4" />
        </button>
      )}
    </div>
  );
}
