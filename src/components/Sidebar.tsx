import { useEffect, useMemo, useRef, useState } from "react";
import { ChatIcon, PencilIcon, PlusIcon, SearchIcon, TerminalIcon, TrashIcon, XIcon } from "./Icons";
import AccountMenu from "./AccountMenu";
import ThemeToggle from "./ThemeToggle";
import { groupConversations, relativeTime } from "../utils";
import type { Conversation } from "../types";

type Props = {
  conversations: Conversation[];
  activeId: string;
  providerName: string;
  modelName: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onOpenSettings: () => void;
  onOpenConfigFile: () => void;
  onClearConversations: () => void;
};

export default function Sidebar({
  conversations,
  activeId,
  providerName,
  modelName,
  onSelect,
  onNew,
  onDelete,
  onRename,
  onOpenSettings,
  onOpenConfigFile,
  onClearConversations,
}: Props) {
  const [query, setQuery] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // Ctrl/Cmd + K 聚焦搜索，Ctrl/Cmd + N 新建会话
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        onNew();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onNew]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return conversations;
    return conversations.filter((c) =>
      [c.title, c.preview, ...c.messages.map((m) => m.content)]
        .join(" ")
        .toLowerCase()
        .includes(keyword),
    );
  }, [conversations, query]);

  const groups = useMemo(() => groupConversations(filtered), [filtered]);

  function startRename(conversation: Conversation) {
    setEditingId(conversation.id);
    setEditingValue(conversation.title);
  }

  function commitRename() {
    if (editingId) onRename(editingId, editingValue);
    setEditingId(null);
  }

  return (
    <aside className="flex w-[264px] shrink-0 flex-col border-r border-line bg-panel">
      {/* 顶部：应用标识 + 新会话 */}
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <div className="flex items-center gap-2 px-1">
          <span className="grid size-6 place-items-center rounded-md bg-elev text-fg">
            <TerminalIcon className="size-3.5" />
          </span>
          <span className="text-[13px] font-semibold tracking-wide">Codex</span>
        </div>
        <button
          type="button"
          onClick={onNew}
          title="新建任务 (Ctrl+N)"
          className="grid size-7 place-items-center rounded-md text-muted transition hover:bg-elev hover:text-fg"
        >
          <PlusIcon className="size-4" />
        </button>
      </div>

      {/* 搜索 */}
      <div className="px-3 pb-3">
        <div className="flex items-center gap-2 rounded-lg border border-line bg-panel2 px-2.5 py-1.5 transition focus-within:border-line2">
          <SearchIcon className="size-3.5 shrink-0 text-dim" />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                event.currentTarget.blur();
              }
            }}
            placeholder="搜索任务"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-dim"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              title="清空"
              className="grid size-4 shrink-0 place-items-center rounded-full text-dim transition hover:text-fg"
            >
              <XIcon className="size-3" />
            </button>
          ) : (
            <span className="shrink-0 font-mono text-[10px] text-dim">⌘K</span>
          )}
        </div>
      </div>

      {/* 会话列表 */}
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {groups.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px] text-dim">
            {query ? `没有匹配「${query}」的任务` : "还没有任务"}
          </p>
        )}

        {groups.map((group) => (
          <div key={group.key} className="mb-3">
            <p className="px-3 py-1.5 text-[11px] font-medium tracking-wider text-dim uppercase">
              {group.label}
            </p>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active = item.id === activeId;

                if (confirmId === item.id) {
                  return (
                    <li key={item.id}>
                      <div className="rounded-lg border border-line bg-panel2 px-3 py-2">
                        <p className="text-[12px] text-fg">删除这个任务？</p>
                        <p className="mt-0.5 truncate text-[11px] text-dim">{item.title}</p>
                        <div className="mt-2 flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onDelete(item.id);
                              setConfirmId(null);
                            }}
                            className="flex-1 rounded-md bg-rose-500/90 px-2 py-1 text-[11.5px] text-white transition hover:bg-rose-500"
                          >
                            删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmId(null)}
                            className="flex-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-muted transition hover:text-fg"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                }

                if (editingId === item.id) {
                  return (
                    <li key={item.id}>
                      <input
                        autoFocus
                        value={editingValue}
                        onChange={(event) => setEditingValue(event.currentTarget.value)}
                        onBlur={commitRename}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitRename();
                          if (event.key === "Escape") setEditingId(null);
                        }}
                        className="w-full rounded-lg border border-line2 bg-panel2 px-3 py-2 text-[13px] text-fg outline-none"
                      />
                    </li>
                  );
                }

                return (
                  <li key={item.id}>
                    <div
                      className={`group flex items-start gap-2 rounded-lg px-3 py-2 transition ${
                        active ? "bg-elev" : "hover:bg-panel2"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelect(item.id)}
                        onDoubleClick={() => startRename(item)}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left"
                      >
                        <ChatIcon
                          className={`mt-0.5 size-3.5 shrink-0 ${active ? "text-fg" : "text-dim"}`}
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block truncate text-[13px] ${
                              active ? "text-fg" : "text-fg/80"
                            }`}
                          >
                            {item.title}
                          </span>
                          <span className="mt-0.5 block truncate text-[11px] text-dim">
                            {item.preview}
                          </span>
                          <span className="mt-0.5 block font-mono text-[10px] text-dim/80">
                            {relativeTime(item.updatedAt)}
                          </span>
                        </span>
                      </button>

                      <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => startRename(item)}
                          title="重命名"
                          className="grid size-6 place-items-center rounded-md text-dim transition hover:bg-panel2 hover:text-fg"
                        >
                          <PencilIcon className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmId(item.id)}
                          title="删除"
                          className="grid size-6 place-items-center rounded-md text-dim transition hover:bg-panel2 hover:text-rose-400"
                        >
                          <TrashIcon className="size-3.5" />
                        </button>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* 底部：账号（模型设置入口）+ 外观切换 */}
      <div className="flex items-center gap-1 border-t border-line p-2">
        <div className="min-w-0 flex-1">
          <AccountMenu
            providerName={providerName}
            modelName={modelName}
            onOpenSettings={onOpenSettings}
            onOpenConfigFile={onOpenConfigFile}
            onClearConversations={onClearConversations}
          />
        </div>
        <ThemeToggle />
      </div>
    </aside>
  );
}
