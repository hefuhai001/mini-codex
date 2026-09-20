import { useEffect, useMemo, useRef, useState } from "react";
import { ChatIcon, FolderIcon, PencilIcon, PlusIcon, SearchIcon, TerminalIcon, TrashIcon, XIcon } from "./Icons";
import AccountMenu from "./AccountMenu";
import ProjectSwitcher from "./ProjectSwitcher";
import ThemeToggle from "./ThemeToggle";
import { groupConversations, relativeTime } from "../utils";
import type { Conversation, Project } from "../types";

type Props = {
  conversations: Conversation[];
  activeId: string;
  providerName: string;
  modelName: string;
  projects: Project[];
  activeProjectId: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onSwitchProject: (id: string) => void;
  onNewInProject: (id: string) => void;
  onAddProject: () => void;
  onRemoveProject: (id: string) => void;
  onRenameProject: (id: string, name: string) => void;
  onOpenSettings: () => void;
  onOpenConfigFile: () => void;
  onClearConversations: () => void;
};

export default function Sidebar({
  conversations,
  activeId,
  providerName,
  modelName,
  projects,
  activeProjectId,
  onSelect,
  onNew,
  onDelete,
  onRename,
  onSwitchProject,
  onNewInProject,
  onAddProject,
  onRemoveProject,
  onRenameProject,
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

  // 按项目分区：默认项目 + 每个已添加目录各一区，所有对话始终可见。
  // 每区内再按时间分组；项目间按最近活动排序，当前项目排最前。
  const sections = useMemo(() => {
    const byProject = new Map<string, Conversation[]>();
    for (const conversation of filtered) {
      const key = conversation.projectId ?? "";
      const list = byProject.get(key);
      if (list) list.push(conversation);
      else byProject.set(key, [conversation]);
    }
    const byLatest = (a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt;

    const sections: {
      key: string;
      label: string;
      groups: ReturnType<typeof groupConversations>;
    }[] = [];

    const build = (key: string, label: string) => {
      const list = (byProject.get(key) ?? []).sort(byLatest);
      sections.push({ key, label, groups: groupConversations(list) });
    };

    const rest = projects
      .map((project) => ({
        project,
        latest: Math.max(0, ...(byProject.get(project.id) ?? []).map((c) => c.updatedAt)),
      }))
      .sort((a, b) => b.latest - a.latest);

    build("", "默认项目");
    for (const { project } of rest) build(project.id, project.name);
    return sections.map((s) => ({ ...s, active: s.key === activeProjectId }));
  }, [filtered, projects, activeProjectId]);

  function startRename(conversation: Conversation) {
    setEditingId(conversation.id);
    setEditingValue(conversation.title);
  }

  function commitRename() {
    if (editingId) onRename(editingId, editingValue);
    setEditingId(null);
  }

  return (
    <aside className="flex w-[212px] shrink-0 flex-col">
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

      {/* 项目切换 */}
      <ProjectSwitcher
        projects={projects}
        activeProjectId={activeProjectId}
        onSwitch={onSwitchProject}
        onAdd={onAddProject}
        onRemove={onRemoveProject}
        onRename={onRenameProject}
      />

      {/* 搜索 */}
      <div className="px-3 pb-3">
        <div className="flex items-center gap-2 rounded-lg bg-panel px-2.5 py-1.5 transition focus-within:bg-elev">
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

      {/* 会话列表：按项目分区 */}
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {sections.every((section) => section.groups.length === 0) && (
          <p className="px-3 py-6 text-center text-[12px] text-dim">
            {query ? `没有匹配「${query}」的任务` : "还没有任务"}
          </p>
        )}

        {sections.map((section) => (
          <div key={section.key || "default"} className="mb-3">
            {/* 项目分区头：点击切换项目（工作目录跟随），悬浮出现该项目的「新建任务」 */}
            <button
              type="button"
              onClick={() => onSwitchProject(section.key)}
              title={section.active ? "当前项目" : "切换到该项目"}
              className={`group flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 transition ${
                section.active ? "text-fg" : "text-dim hover:bg-panel hover:text-fg"
              }`}
            >
              <FolderIcon
                className={`size-3.5 shrink-0 ${section.active ? "text-brand" : ""}`}
              />
              <span className="min-w-0 flex-1 truncate text-left text-[11px] font-medium tracking-wider uppercase">
                {section.label}
              </span>
              <span
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  event.stopPropagation();
                  onNewInProject(section.key);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    event.stopPropagation();
                    onNewInProject(section.key);
                  }
                }}
                title="在此项目中新建任务"
                className="grid size-5 shrink-0 place-items-center rounded-md text-dim opacity-0 transition hover:bg-elev hover:text-fg group-hover:opacity-100"
              >
                <PlusIcon className="size-3" />
              </span>
            </button>

            {section.groups.map((group) => (
              <div key={group.key}>
                {section.groups.length > 1 && (
                  <p className="px-3 pt-1 pb-1 text-[10px] font-medium tracking-wider text-dim/70 uppercase">
                    {group.label}
                  </p>
                )}
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = item.id === activeId;

                if (confirmId === item.id) {
                  return (
                    <li key={item.id}>
                      <div className="rounded-lg bg-panel px-3 py-2">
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
                        className="w-full rounded-lg bg-panel px-3 py-2 text-[13px] text-fg outline-none"
                      />
                    </li>
                  );
                }

                return (
                  <li key={item.id}>
                    <div
                      className={`group relative flex items-start gap-2 rounded-lg py-1.5 pr-2 pl-3 transition ${
                        active ? "bg-panel" : "hover:bg-panel"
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
                        {/* 标题与时间同排，把原来的三行压成两行 */}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-1.5">
                            <span
                              className={`min-w-0 flex-1 truncate text-[13px] ${
                                active ? "text-fg" : "text-fg/80"
                              }`}
                            >
                              {item.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-dim/80">
                              {relativeTime(item.updatedAt)}
                            </span>
                          </span>
                          <span className="mt-0.5 block truncate text-[11px] text-dim">
                            {item.preview}
                          </span>
                        </span>
                      </button>

                      {/* 操作按钮浮在右上角，不参与横向排版，窄栏下标题也不会被挤掉 */}
                      <span className="absolute top-1 right-1 flex items-center gap-0.5 rounded-md bg-panel pl-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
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
          </div>
        ))}
      </nav>

      {/* 底部：账号（模型设置入口）+ 外观切换 */}
      <div className="flex items-center gap-1 p-2">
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
