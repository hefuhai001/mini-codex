import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatBytes, summarize, uid } from "../utils";
import {
  cancelChat,
  chatStream,
  clearChatStore,
  loadChatStore,
  saveChatStore,
  type AppSettings,
  type ChatTurn,
  type LlmToolCall,
} from "../lib/api";
import { TOOL_SCHEMAS, executeTool } from "../lib/tools";
import { buildSnapshot, reviveSnapshot } from "../lib/storage";
import type { Attachment, ChatMessage, Conversation, SendPayload, ToolRun } from "../types";

/** 一次流式请求的结果 */
type StreamOutcome = {
  text: string;
  toolCalls: LlmToolCall[];
};

/** 把附件信息拼进文本，便于非多模态模型也能知道用户传了什么 */
function decorate(message: ChatMessage): string {
  const base = message.content.trim();
  if (!message.attachments?.length) return base;
  const list = message.attachments
    .map((item: Attachment) => `- ${item.name} (${formatBytes(item.size)})`)
    .join("\n");
  return `${base}\n\n[用户附加了以下文件]\n${list}`;
}

/**
 * 把本地聊天记录还原成接口需要的消息数组。
 * 只有真正执行过的工具（有 output）才会被重放，被中断的不算，
 * 否则 assistant 的 tool_calls 会缺少对应的 tool 消息、直接被厂商拒绝。
 */
function toApiMessages(messages: ChatMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];

  for (const message of messages) {
    if (message.tone) continue; // 跳过「已停止生成」这类占位提示

    if (message.role === "user") {
      const content = decorate(message);
      if (content) turns.push({ role: "user", content });
      continue;
    }

    const executed = (message.tools ?? []).filter((tool) => tool.output !== undefined);

    if (executed.length === 0) {
      if (message.content.trim()) {
        turns.push({ role: "assistant", content: message.content });
      }
      continue;
    }

    turns.push({
      role: "assistant",
      content: message.content.trim() || null,
      toolCalls: executed.map((tool) => ({
        id: tool.id,
        type: "function",
        function: { name: tool.name, arguments: tool.rawArguments },
      })),
    });

    for (const tool of executed) {
      turns.push({ role: "tool", toolCallId: tool.id, content: tool.output ?? "" });
    }
  }

  return turns;
}

function toToolRun(call: LlmToolCall): ToolRun {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(call.arguments || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    /* 参数不是合法 JSON，按空对象处理，执行时会报缺参数 */
  }
  return {
    id: call.id,
    name: call.name,
    args,
    rawArguments: call.arguments || "{}",
    status: "pending",
    startedAt: Date.now(),
  };
}

function buildSystemPrompt(settings: AppSettings): string | null {
  const parts: string[] = [];
  if (settings.systemPrompt.trim()) parts.push(settings.systemPrompt.trim());

  if (settings.workspacePath) {
    parts.push(
      [
        `当前工作空间根目录：${settings.workspacePath}`,
        "你可以调用工具来读取/写入文件、搜索代码和执行命令。",
        "所有路径都必须相对于工作空间根目录（例如 src/App.tsx），不要使用绝对路径。",
        "修改已有文件优先用 edit_file，并保证 old_string 与文件原文逐字符一致；新建文件用 write_file。",
        "动手前先用 list_dir / read_file / grep 确认现状，不要凭空猜测文件内容。",
        "完成后用简短的中文说明你改了什么、为什么这么改。",
      ].join("\n"),
    );
  }

  return parts.length ? parts.join("\n\n") : null;
}

/** 写盘防抖间隔：流式输出时每来一个增量都会改 conversations，不能每次都落盘 */
const SAVE_DEBOUNCE_MS = 600;

export function useChat(
  settings: AppSettings,
  onRequireConfig: () => void,
  onNotice: (message: string) => void,
) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  /** 首次从磁盘读完之前不写盘，否则会用空数组覆盖已有记录 */
  const [hydrated, setHydrated] = useState(false);

  /** 会话 -> 当前进行中的请求 id，用于取消 */
  const runningRequests = useRef<Record<string, string>>({});

  // 放 ref 里，避免调用方传内联函数导致下面两个 effect 反复重跑
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  const active = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId],
  );

  const provider = useMemo(
    () => settings.providers.find((p) => p.id === settings.activeProviderId) ?? null,
    [settings.providers, settings.activeProviderId],
  );

  /**
   * 最新值的镜像。各种回调从这里取数，而不是靠 useCallback 的闭包依赖，
   * 否则 conversations 每来一个流式增量就换引用、回调跟着重建，
   * MessageList 里 Bubble 的 memo 会全部失效。
   */
  const latest = useRef({ conversations, activeId, generatingId, provider, settings });
  latest.current = { conversations, activeId, generatingId, provider, settings };

  const patch = useCallback((id: string, updater: (c: Conversation) => Conversation) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? updater(c) : c)));
  }, []);

  // 首次进入（以及会话被删空）时创建一个空会话；activeId 失效时回落到第一个
  useEffect(() => {
    if (conversations.length === 0) {
      const fresh: Conversation = {
        id: uid("c"),
        title: "新任务",
        preview: "还没有消息",
        updatedAt: Date.now(),
        messages: [],
      };
      setConversations([fresh]);
      setActiveId(fresh.id);
      return;
    }
    if (!conversations.some((c) => c.id === activeId)) {
      setActiveId(conversations[0].id);
    }
  }, [conversations, activeId]);

  // 启动时恢复聊天记录
  useEffect(() => {
    let cancelled = false;

    loadChatStore()
      .then((raw) => {
        if (cancelled || raw === null) return;
        const snapshot = reviveSnapshot(raw);
        if (!snapshot) {
          noticeRef.current("聊天记录文件里没有可识别的数据，已按空记录启动");
          return;
        }
        setConversations(snapshot.conversations);
        setActiveId(snapshot.activeId);
      })
      .catch((error) => {
        if (!cancelled) noticeRef.current(`聊天记录读取失败：${String(error)}`);
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // 变更后防抖落盘。用 promise 链串行化，避免两次保存乱序完成写入旧数据
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!hydrated) return;

    const timer = window.setTimeout(() => {
      const snapshot = buildSnapshot(conversations, activeId);
      saveChain.current = saveChain.current
        .then(() => saveChatStore(snapshot))
        .catch((error) => {
          noticeRef.current(`聊天记录保存失败：${String(error)}`);
        });
    }, SAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [conversations, activeId, hydrated]);

  const updateMessage = useCallback(
    (conversationId: string, messageId: string, updater: (m: ChatMessage) => ChatMessage) => {
      patch(conversationId, (c) => ({
        ...c,
        messages: c.messages.map((m) => (m.id === messageId ? updater(m) : m)),
      }));
    },
    [patch],
  );

  const updateTool = useCallback(
    (conversationId: string, messageId: string, toolId: string, next: Partial<ToolRun>) => {
      patch(conversationId, (c) => ({
        ...c,
        messages: c.messages.map((m) =>
          m.id === messageId
            ? {
                ...m,
                tools: (m.tools ?? []).map((t) => (t.id === toolId ? { ...t, ...next } : t)),
              }
            : m,
        ),
      }));
    },
    [patch],
  );

  /** 跑一次流式请求，把正文写进消息，并返回这一轮的工具调用 */
  const streamOnce = useCallback(
    (
      conversationId: string,
      replyId: string,
      messages: ChatTurn[],
    ): Promise<StreamOutcome> => {
      const { provider: current, settings: current_settings } = latest.current;

      return new Promise<StreamOutcome>((resolve) => {
        if (!current) {
          resolve({ text: "", toolCalls: [] });
          return;
        }

        let text = "";
        const toolCalls: LlmToolCall[] = [];
        let settled = false;

        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({ text, toolCalls });
        };

        const requestId = uid("req");
        runningRequests.current[conversationId] = requestId;

        void chatStream(
          {
            requestId,
            provider: current,
            model: current_settings.activeModel,
            messages,
            temperature: current_settings.temperature,
            maxTokens: current_settings.maxTokens,
            systemPrompt: buildSystemPrompt(current_settings),
            stream: current_settings.stream,
            tools: current_settings.workspacePath ? [...TOOL_SCHEMAS] : undefined,
          },
          (event) => {
            switch (event.type) {
              case "delta":
                text += event.text;
                updateMessage(conversationId, replyId, (m) => ({
                  ...m,
                  content: m.content + event.text,
                }));
                break;

              case "reasoning":
                updateMessage(conversationId, replyId, (m) => ({
                  ...m,
                  reasoning: (m.reasoning ?? "") + event.text,
                }));
                break;

              case "toolCalls":
                toolCalls.push(...event.calls);
                break;

              case "error":
                updateMessage(conversationId, replyId, (m) =>
                  m.streaming
                    ? {
                        ...m,
                        streaming: false,
                        tone: "error",
                        content: m.content || `请求失败：${event.message}`,
                      }
                    : m,
                );
                finish();
                break;

              case "done":
                finish();
                break;
            }
          },
        ).then(finish);
      });
    },
    [updateMessage],
  );

  /**
   * Agent 主循环：
   * 请求 → 若模型要求调用工具就执行 → 把结果回灌 → 再请求，直到模型给出最终回答或达到轮次上限。
   */
  const runAgent = useCallback(
    async (conversationId: string, history: ChatTurn[]) => {
      const { settings: current, provider: currentProvider } = latest.current;

      if (!currentProvider) {
        onRequireConfig();
        return;
      }

      const toolsEnabled = Boolean(current.workspacePath);
      const maxTurns = Math.min(Math.max(current.maxTurns || 12, 1), 40);
      const messages: ChatTurn[] = [...history];

      setGeneratingId(conversationId);

      for (let turn = 0; turn < maxTurns; turn += 1) {
        const replyId = uid("a");

        patch(conversationId, (c) => ({
          ...c,
          messages: [
            ...c.messages,
            { id: replyId, role: "assistant", content: "", createdAt: Date.now(), streaming: true },
          ],
        }));

        const outcome = await streamOnce(conversationId, replyId, messages);
        const runs = outcome.toolCalls.map(toToolRun);

        // 收尾本轮消息：关掉流式标记，挂上工具卡片
        patch(conversationId, (c) => ({
          ...c,
          updatedAt: Date.now(),
          messages: c.messages.map((m) =>
            m.id === replyId
              ? {
                  ...m,
                  streaming: false,
                  tools: runs.length ? runs : undefined,
                  content: m.content || (runs.length ? "" : "(模型没有返回内容)"),
                }
              : m,
          ),
        }));

        // 用户中途点了停止：本轮消息已经收尾，直接退出，不再发起下一轮
        if (latest.current.generatingId !== conversationId) {
          delete runningRequests.current[conversationId];
          return;
        }

        // 没有工具调用 → 模型给出最终回答，结束
        if (runs.length === 0) {
          break;
        }

        messages.push({
          role: "assistant",
          content: outcome.text.trim() || null,
          toolCalls: outcome.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments },
          })),
        });

        for (const run of runs) {
          // 停止后剩下的工具不再执行，保留 pending 状态让用户看得见
          if (latest.current.generatingId !== conversationId) break;

          updateTool(conversationId, replyId, run.id, {
            status: "running",
            startedAt: Date.now(),
          });

          const result = toolsEnabled
            ? await executeTool(run.name, run.args, current.workspacePath, current.shell)
            : { output: "当前没有选择工作空间，无法执行文件或命令类工具。", error: "未选择工作空间" };

          updateTool(conversationId, replyId, run.id, {
            status: result.error ? "error" : "done",
            output: result.output,
            error: result.error,
            change: result.change,
            durationMs: Date.now() - run.startedAt,
          });

          messages.push({ role: "tool", toolCallId: run.id, content: result.output });
        }

        if (turn === maxTurns - 1) {
          patch(conversationId, (c) => ({
            ...c,
            messages: [
              ...c.messages,
              {
                id: uid("a"),
                role: "assistant",
                content: `已达到单次提问的工具调用上限（${maxTurns} 轮），先停在这里。可以继续追问让我接着做。`,
                createdAt: Date.now(),
                tone: "note",
              },
            ],
          }));
        }
      }

      delete runningRequests.current[conversationId];
      setGeneratingId((currentId) => (currentId === conversationId ? null : currentId));
    },
    [onRequireConfig, patch, streamOnce, updateTool],
  );

  const send = useCallback(
    (payload: SendPayload) => {
      const {
        activeId: conversationId,
        conversations: list,
        provider: current,
      } = latest.current;
      const text = payload.text.trim();
      const attachments = payload.attachments;

      if (!conversationId || (!text && attachments.length === 0)) return;
      if (!current) {
        onRequireConfig();
        return;
      }

      const conversation = list.find((c) => c.id === conversationId);
      const message: ChatMessage = {
        id: uid("u"),
        role: "user",
        content: text,
        createdAt: Date.now(),
        attachments: attachments.length ? attachments : undefined,
      };

      patch(conversationId, (c) => ({
        ...c,
        title: c.messages.length === 0 ? (text || attachments[0].name).slice(0, 20) : c.title,
        preview: summarize(text, attachments),
        updatedAt: Date.now(),
        messages: [...c.messages, message],
      }));

      setDrafts((prev) => ({ ...prev, [conversationId]: "" }));
      void runAgent(conversationId, toApiMessages([...(conversation?.messages ?? []), message]));
    },
    [onRequireConfig, patch, runAgent],
  );

  /** 重跑最后一条用户消息：丢掉它之后的所有回复（含工具调用） */
  const regenerate = useCallback(() => {
    const {
      conversations: list,
      activeId: conversationId,
      generatingId: running,
      provider: current,
    } = latest.current;

    const conversation = list.find((c) => c.id === conversationId);
    if (!conversation || running) return;
    if (!current) {
      onRequireConfig();
      return;
    }

    let lastUserIndex = -1;
    for (let i = conversation.messages.length - 1; i >= 0; i -= 1) {
      const message = conversation.messages[i];
      if (message.role === "user" && !message.tone) {
        lastUserIndex = i;
        break;
      }
    }
    if (lastUserIndex < 0) return;

    const kept = conversation.messages.slice(0, lastUserIndex + 1);
    patch(conversation.id, (c) => ({ ...c, messages: kept }));
    void runAgent(conversation.id, toApiMessages(kept));
  }, [onRequireConfig, patch, runAgent]);

  const stop = useCallback(() => {
    const conversationId = latest.current.generatingId;
    if (!conversationId) return;

    const requestId = runningRequests.current[conversationId];
    if (requestId) void cancelChat(requestId);

    patch(conversationId, (c) => ({
      ...c,
      updatedAt: Date.now(),
      messages: c.messages.map((m) => ({
        ...m,
        streaming: false,
        ...(m.streaming && !m.content && !m.tools?.length
          ? { tone: "note" as const, content: "已停止生成" }
          : {}),
        tools: m.tools?.map((t) =>
          t.status === "running" || t.status === "pending"
            ? { ...t, status: "error" as const, error: "已中断" }
            : t,
        ),
      })),
    }));

    setGeneratingId(null);
  }, [patch]);

  const newConversation = useCallback(() => {
    const fresh: Conversation = {
      id: uid("c"),
      title: "新任务",
      preview: "还没有消息",
      updatedAt: Date.now(),
      messages: [],
    };
    setConversations((prev) => [fresh, ...prev]);
    setActiveId(fresh.id);
    return fresh.id;
  }, []);

  const removeConversation = useCallback((id: string) => {
    const requestId = runningRequests.current[id];
    if (requestId) void cancelChat(requestId);
    delete runningRequests.current[id];
    setGeneratingId((current) => (current === id ? null : current));
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setConversations((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const renameConversation = useCallback(
    (id: string, title: string) => {
      const next = title.trim();
      if (!next) return;
      patch(id, (c) => ({ ...c, title: next.slice(0, 40) }));
    },
    [patch],
  );

  const setDraft = useCallback((id: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [id]: value }));
  }, []);

  /** 清空全部聊天记录，恢复到只有一个空会话的状态 */
  const clearAllConversations = useCallback(async () => {
    Object.values(runningRequests.current).forEach((id) => void cancelChat(id));
    runningRequests.current = {};
    setGeneratingId(null);
    setDrafts({});

    const fresh: Conversation = {
      id: uid("c"),
      title: "新任务",
      preview: "还没有消息",
      updatedAt: Date.now(),
      messages: [],
    };
    setConversations([fresh]);
    setActiveId(fresh.id);

    // 先把磁盘上的旧记录删掉；随后正常的保存流程会写入一份新的空快照
    await clearChatStore().catch(() => {
      /* 文件本来就不存在时忽略 */
    });
  }, []);

  return {
    conversations,
    active,
    activeId: active?.id ?? activeId,
    drafts,
    generatingId,
    isGenerating: Boolean(active && generatingId === active.id),
    provider,
    send,
    stop,
    regenerate,
    newConversation,
    removeConversation,
    renameConversation,
    setDraft,
    selectConversation: setActiveId,
    clearAllConversations,
  };
}
