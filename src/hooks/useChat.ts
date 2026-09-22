import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatBytes, summarize, uid } from "../utils";
import {
  agentRun,
  cancelChat,
  clearChatStore,
  loadChatStore,
  saveChatStore,
  type AppSettings,
  type ChatTurn,
} from "../lib/api";
import { buildSnapshot, reviveSnapshot } from "../lib/storage";
import type { Attachment, ChatMessage, Conversation, SendPayload, ToolRun } from "../types";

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

    // 老版本的聊天记录里工具卡片可能没有 id（空串），而厂商要求
    // tool_call_id 非空且在 assistant.tool_calls 与 tool 消息间成对一致。
    // 这里补一个占位 id，两处同用即可保持配对。
    const resolved = executed.map((tool, index) => ({
      ...tool,
      callId: tool.id?.trim() ? tool.id : `call_replay_${message.id}_${index}`,
    }));

    turns.push({
      role: "assistant",
      content: message.content.trim() || null,
      toolCalls: resolved.map((tool) => ({
        id: tool.callId,
        type: "function",
        function: { name: tool.name, arguments: tool.rawArguments },
      })),
    });

    for (const tool of resolved) {
      turns.push({ role: "tool", toolCallId: tool.callId, content: tool.output ?? "" });
    }
  }

  return turns;
}

/** 由后端的 toolStart 事件构造 UI 上的工具卡片 */
function toToolRun(callId: string, name: string, rawArguments: string): ToolRun {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(rawArguments || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    /* 参数不是合法 JSON，按空对象处理，界面上仍然展示原始字符串 */
  }
  return {
    id: callId,
    name,
    args,
    rawArguments: rawArguments || "{}",
    status: "running",
    startedAt: Date.now(),
  };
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
        projectId: settings.activeProjectId,
        messages: [],
      };
      setConversations([fresh]);
      setActiveId(fresh.id);
      return;
    }
    if (!conversations.some((c) => c.id === activeId)) {
      setActiveId(conversations[0].id);
    }
  }, [conversations, activeId, settings.activeProjectId]);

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

  /**
   * 发起一次任务执行。
   *
   * 「请求模型 → 执行工具 → 回灌 → 再请求」的循环现在跑在后端（ReAct），
   * 前端只消费事件流：每个 step 事件开一条新的 assistant 消息，
   * delta / reasoning 落在该消息上，toolStart / toolEnd 挂成工具卡片。
   * 这样长任务不会因为界面卡顿而中断，历史重放规则也和以前一致。
   */
  const runAgent = useCallback(
    async (conversationId: string, history: ChatTurn[]) => {
      const { settings: current, provider: currentProvider } = latest.current;

      if (!currentProvider) {
        onRequireConfig();
        return;
      }
      if (!current.activeModel.trim()) {
        noticeRef.current("还没有选择模型，请先在设置里选一个。");
        return;
      }

      setGeneratingId(conversationId);

      const requestId = uid("req");
      runningRequests.current[conversationId] = requestId;

      /** 当前这一轮的 assistant 消息 id；step 事件会把它换掉 */
      let currentReplyId: string | null = null;
      const toolStartedAt = new Map<string, number>();

      const closeReply = (fallback?: string) => {
        if (!currentReplyId) return;
        const id = currentReplyId;
        currentReplyId = null;
        patch(conversationId, (c) => ({
          ...c,
          updatedAt: Date.now(),
          messages: c.messages.map((m) =>
            m.id === id
              ? {
                  ...m,
                  streaming: false,
                  content: m.content || fallback || (m.tools?.length ? "" : "(模型没有返回内容)"),
                }
              : m,
          ),
        }));
      };

      await agentRun(
        {
          requestId,
          provider: currentProvider,
          model: current.activeModel,
          messages: history,
          temperature: current.temperature,
          maxTokens: current.maxTokens,
          systemPrompt: current.systemPrompt.trim() || null,
          stream: current.stream,
          mode: current.mode || "agent",
          maxTurns: Math.min(Math.max(current.maxTurns || 12, 1), 40),
          workspace: current.workspacePath,
          shell: current.shell,
          mcpServers: (current.mcpServers ?? []).filter((server) => server.enabled),
        },
        (event) => {
          switch (event.type) {
            // 新的一轮：把上一条收尾，再开一条新消息
            case "step": {
              closeReply();
              const id = uid("a");
              currentReplyId = id;
              patch(conversationId, (c) => ({
                ...c,
                updatedAt: Date.now(),
                messages: [
                  ...c.messages,
                  {
                    id,
                    role: "assistant",
                    content: "",
                    createdAt: Date.now(),
                    streaming: true,
                  },
                ],
              }));
              break;
            }

            case "delta":
              if (!currentReplyId) break;
              updateMessage(conversationId, currentReplyId, (m) => ({
                ...m,
                content: m.content + event.text,
              }));
              break;

            case "reasoning":
              if (!currentReplyId) break;
              updateMessage(conversationId, currentReplyId, (m) => ({
                ...m,
                reasoning: (m.reasoning ?? "") + event.text,
              }));
              break;

            case "toolStart": {
              if (!currentReplyId) break;
              toolStartedAt.set(event.callId, Date.now());
              const run = toToolRun(event.callId, event.name, event.args);
              updateMessage(conversationId, currentReplyId, (m) => ({
                ...m,
                tools: [...(m.tools ?? []), run],
              }));
              break;
            }

            case "toolEnd": {
              if (!currentReplyId) break;
              const startedAt = toolStartedAt.get(event.callId);
              updateTool(conversationId, currentReplyId, event.callId, {
                status: event.status === "done" ? "done" : "error",
                output: event.output,
                error: event.error,
                change: event.change,
                durationMs: startedAt ? Date.now() - startedAt : undefined,
              });
              break;
            }

            case "notice":
              patch(conversationId, (c) => ({
                ...c,
                updatedAt: Date.now(),
                messages: [
                  ...c.messages,
                  {
                    id: uid("a"),
                    role: "assistant",
                    content: event.text,
                    createdAt: Date.now(),
                    tone: "note",
                  },
                ],
              }));
              break;

            case "error":
              if (currentReplyId) {
                const id = currentReplyId;
                currentReplyId = null;
                patch(conversationId, (c) => ({
                  ...c,
                  updatedAt: Date.now(),
                  messages: c.messages.map((m) =>
                    m.id === id
                      ? {
                          ...m,
                          streaming: false,
                          tone: "error" as const,
                          content: m.content || `请求失败：${event.message}`,
                        }
                      : m,
                  ),
                }));
              } else {
                patch(conversationId, (c) => ({
                  ...c,
                  updatedAt: Date.now(),
                  messages: [
                    ...c.messages,
                    {
                      id: uid("a"),
                      role: "assistant",
                      content: `请求失败：${event.message}`,
                      createdAt: Date.now(),
                      tone: "error",
                    },
                  ],
                }));
              }
              break;

            case "done":
              closeReply();
              break;
          }
        },
      );

      // 异常路径兜底：别留下一条一直转圈的消息
      closeReply();

      delete runningRequests.current[conversationId];
      setGeneratingId((currentId) => (currentId === conversationId ? null : currentId));
    },
    [onRequireConfig, patch, updateMessage, updateTool],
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
        // 老记录或兜底路径下补上归属，保证对话不游离在项目之外
        projectId: c.projectId ?? latest.current.settings.activeProjectId,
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

  /** projectId 缺省时使用当前激活的项目 */
  const newConversation = useCallback((projectId?: string) => {
    const fresh: Conversation = {
      id: uid("c"),
      title: "新任务",
      preview: "还没有消息",
      updatedAt: Date.now(),
      projectId: projectId ?? latest.current.settings.activeProjectId,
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
      projectId: latest.current.settings.activeProjectId,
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
