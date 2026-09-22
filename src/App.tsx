import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import Sidebar from "./components/Sidebar";
import MessageList from "./components/MessageList";
import Composer from "./components/Composer";
import SidePanel, { type PanelTab, type PanelTabKind } from "./components/SidePanel";
import SettingsDialog from "./components/SettingsDialog";
import WindowControls from "./components/WindowControls";
import EmptyState from "./components/EmptyState";
import { AlertIcon, ExplorerIcon, PanelRightIcon } from "./components/Icons";
import { useChat } from "./hooks/useChat";
import {
  browserFileUrl,
  defaultSettings,
  isDesktop,
  loadSettings,
  saveSettings,
  openDataDir,
  openProjectDir,
  type AppSettings,
} from "./lib/api";
import { uid } from "./utils";
import type { FileChange } from "./types";

const PANEL_TITLES: Record<PanelTabKind, string> = {
  changes: "改动",
  files: "文件",
  terminal: "终端",
  browser: "浏览器",
  file: "文件",
};

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTabs, setPanelTabs] = useState<PanelTab[]>([]);
  const [activePanelTab, setActivePanelTab] = useState<string | null>(null);
  /** 外部要求浏览视图打开的地址；id 保证同一个文件连点两次也算两次请求 */
  const [browserRequest, setBrowserRequest] = useState<{ id: number; url: string } | null>(null);
  const browserRequestId = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);

  // 启动时读取本地配置
  useEffect(() => {
    let cancelled = false;
    loadSettings()
      .then((loaded) => {
        if (cancelled) return;
        // 旧版本只有单一的 workspacePath；迁移成一条项目记录
        if (loaded.projects.length === 0 && loaded.workspacePath.trim()) {
          const path = loaded.workspacePath;
          loaded = {
            ...loaded,
            projects: [
              {
                id: path,
                name: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
                path,
                createdAt: Date.now(),
              },
            ],
            activeProjectId: path,
          };
        }
        setSettings(loaded);
      })
      .catch((error) => {
        if (!cancelled) setNotice(`读取配置失败：${String(error)}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // 桌面端屏蔽 WebView 的默认浏览器右键菜单；
  // 输入框内保留原生菜单，方便复制/粘贴/输入法
  useEffect(() => {
    if (!isDesktop()) return;
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const editable = target?.closest("input, textarea, [contenteditable='true']");
      if (!editable) event.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Ctrl/Cmd + , 打开设置
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        setSettingsOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const requireConfig = useCallback(() => setSettingsOpen(true), []);
  const handleNotice = useCallback((message: string) => setNotice(message), []);
  const chat = useChat(settings, requireConfig, handleNotice);

  const { clearAllConversations } = chat;
  const handleClearConversations = useCallback(async () => {
    await clearAllConversations();
    setNotice("已清空所有对话");
  }, [clearAllConversations]);

  const handleSaveSettings = useCallback(async (next: AppSettings) => {
    await saveSettings(next);
    setSettings(next);
    setNotice("设置已保存");
  }, []);

  const changeModel = useCallback(
    (model: string) => {
      const next = { ...settings, activeModel: model };
      setSettings(next);
      saveSettings(next).catch((error) => setNotice(`保存失败：${String(error)}`));
    },
    [settings],
  );

  /** 切换 Agent / Plan / 只读模式，立即生效 */
  const changeMode = useCallback(
    (mode: string) => {
      const next = { ...settings, mode };
      setSettings(next);
      saveSettings(next).catch((error) => setNotice(`保存失败：${String(error)}`));
    },
    [settings],
  );

  const handleOpenConfigFile = useCallback(async () => {
    if (!isDesktop()) {
      setNotice("浏览器预览模式下没有本地数据目录，请在桌面端使用");
      return;
    }
    try {
      await openDataDir();
    } catch (error) {
      setNotice(`打开失败：${String(error)}`);
    }
  }, []);

  const persist = useCallback((next: AppSettings) => {
    setSettings(next);
    saveSettings(next).catch((error) => setNotice(`保存失败：${String(error)}`));
  }, []);

  /** 添加项目（工作目录）并激活；同一目录重复添加时只切换过去 */
  const addProject = useCallback(
    async (path: string) => {
      const existing = settings.projects.find((p) => p.path === path);
      if (existing) {
        persist({ ...settings, activeProjectId: existing.id, workspacePath: existing.path });
        setNotice(`已切换到项目 ${existing.name}`);
        return;
      }
      const project = {
        id: path,
        name: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
        path,
        createdAt: Date.now(),
      };
      persist({
        ...settings,
        projects: [...settings.projects, project],
        activeProjectId: project.id,
        workspacePath: project.path,
      });
      setNotice(`已添加项目 ${project.name}`);
    },
    [settings, persist],
  );

  const pickWorkspace = useCallback(async () => {
    if (!isDesktop()) {
      setNotice("浏览器预览模式无法打开目录选择框，请在桌面端运行");
      return;
    }
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择项目目录",
      });
      if (typeof selected !== "string") return;
      await addProject(selected);
    } catch (error) {
      setNotice(`选择目录失败：${String(error)}`);
    }
  }, [addProject]);

  /** 切换项目：工作目录跟随切换，agent 的工具调用作用于该项目的目录 */
  const switchProject = useCallback(
    (id: string) => {
      const project = settings.projects.find((p) => p.id === id) ?? null;
      persist({
        ...settings,
        activeProjectId: project?.id ?? "",
        workspacePath: project?.path ?? "",
      });
    },
    [settings, persist],
  );

  /** 移除项目只把它从列表拿掉，名下的对话保留；重新添加同一目录即可找回 */
  const removeProject = useCallback(
    (id: string) => {
      const projects = settings.projects.filter((p) => p.id !== id);
      const deactivate = settings.activeProjectId === id;
      persist({
        ...settings,
        projects,
        ...(deactivate ? { activeProjectId: "", workspacePath: "" } : {}),
      });
      setNotice("项目已移除");
    },
    [settings, persist],
  );

  const renameProject = useCallback(
    (id: string, name: string) => {
      persist({
        ...settings,
        projects: settings.projects.map((p) => (p.id === id ? { ...p, name } : p)),
      });
    },
    [settings, persist],
  );

  /** 点击对话时同步项目：对话属于哪个项目，工作目录就切到哪个项目 */
  const selectConversation = useCallback(
    (id: string) => {
      const conversation = chat.conversations.find((c) => c.id === id);
      const projectId = conversation?.projectId ?? "";
      if (projectId !== (settings.activeProjectId ?? "")) {
        switchProject(projectId);
      }
      chat.selectConversation(id);
    },
    [chat, settings.activeProjectId, switchProject],
  );

  /** 在指定项目里新建任务：工作目录一起切过去，保证后续对话发生在该项目 */
  const newInProject = useCallback(
    (id: string) => {
      switchProject(id);
      chat.newConversation(id);
    },
    [switchProject, chat],
  );

  /** 用系统文件管理器（Windows 资源管理器）打开当前项目的目录 */
  const handleOpenProjectInExplorer = useCallback(async () => {
    if (!settings.workspacePath) {
      setNotice("还没有选择项目目录，先在左侧添加一个项目吧");
      return;
    }
    try {
      await openProjectDir(settings.workspacePath);
    } catch (error) {
      setNotice(`打开目录失败：${String(error)}`);
    }
  }, [settings.workspacePath]);

  /** 打开右侧面板的某个功能；同一类功能复用已有 tab */
  const openPanelTab = useCallback(
    (kind: PanelTabKind, path?: string) => {
      setPanelOpen(true);

      const existing =
        kind === "file"
          ? panelTabs.find((tab) => tab.kind === "file" && tab.path === path)
          : panelTabs.find((tab) => tab.kind === kind);

      if (existing) {
        setActivePanelTab(existing.id);
        return;
      }

      const tab: PanelTab = {
        id: uid("tab"),
        kind,
        path,
        title: path ? (path.split("/").pop() ?? path) : PANEL_TITLES[kind],
      };
      setPanelTabs((prev) => [...prev, tab]);
      setActivePanelTab(tab.id);
    },
    [panelTabs],
  );

  /** 有未保存修改的文件（按工作区相对路径记录） */
  const [dirtyFiles, setDirtyFiles] = useState<Set<string>>(() => new Set());

  const markFileDirty = useCallback((path: string, dirty: boolean) => {
    setDirtyFiles((prev) => {
      if (dirty === prev.has(path)) return prev; // 状态没变就别制造新渲染
      const next = new Set(prev);
      if (dirty) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  const closePanelTab = useCallback(
    (id: string) => {
      const tab = panelTabs.find((item) => item.id === id);
      // 关掉编辑器会把没落盘的修改一起丢掉，问一句再走
      if (tab?.path && dirtyFiles.has(tab.path)) {
        let discard = true;
        try {
          discard = window.confirm(`「${tab.title}」还有未保存的修改，确定关闭吗？`);
        } catch {
          // 拿不到确认能力时不要把人锁死在这里
          discard = true;
        }
        if (!discard) return;
      }
      setPanelTabs((prev) => prev.filter((item) => item.id !== id));
    },
    [panelTabs, dirtyFiles],
  );

  /**
   * 把工作区里的文件丢给浏览视图打开（文件树 / 文件查看器的快捷入口）。
   * 相对路径→file:// 的转换在后端做，顺便过一遍工作区沙箱。
   */
  const openInBrowser = useCallback(
    async (path: string) => {
      if (!settings.workspacePath) {
        setNotice("还没有选择项目目录，无法在浏览器中打开");
        return;
      }
      try {
        const url = await browserFileUrl(settings.workspacePath, path);
        browserRequestId.current += 1;
        setBrowserRequest({ id: browserRequestId.current, url });
        openPanelTab("browser");
      } catch (error) {
        setNotice(`无法在浏览器中打开：${String(error)}`);
      }
    },
    [settings.workspacePath, openPanelTab],
  );

  // 关掉 tab 后把焦点落到最后一个；全关了就回到菜单
  useEffect(() => {
    if (panelTabs.length === 0) {
      setActivePanelTab(null);
      return;
    }
    if (!panelTabs.some((tab) => tab.id === activePanelTab)) {
      setActivePanelTab(panelTabs[panelTabs.length - 1].id);
    }
  }, [panelTabs, activePanelTab]);

  const { active } = chat;
  const models = chat.provider?.models ?? [];
  const providerName = chat.provider?.name ?? "";
  const isEmpty = !active || active.messages.length === 0;
  const needsSetup = !chat.provider || !settings.activeModel;

  // 侧栏只展示当前项目名下的对话（projectId 缺失视为默认项目）
  const visibleConversations = useMemo(
    () =>
      chat.conversations.filter(
        (c) => (c.projectId ?? "") === (settings.activeProjectId ?? ""),
      ),
    [chat.conversations, settings.activeProjectId],
  );

  // 切换项目后，把当前会话落到该项目：优先选它最近的对话，没有就新建一个
  useEffect(() => {
    if (chat.conversations.length === 0) return; // 空会话由 useChat 自己补建
    if (active && (active.projectId ?? "") === (settings.activeProjectId ?? "")) return;
    const first = visibleConversations[0];
    if (first) {
      chat.selectConversation(first.id);
    } else {
      chat.newConversation();
    }
  }, [
    settings.activeProjectId,
    chat.conversations,
    chat.activeId,
    chat.active,
    chat.selectConversation,
    chat.newConversation,
    visibleConversations,
  ]);

  // 把当前会话里所有工具产生的文件改动汇总给右侧面板
  const changes = useMemo<FileChange[]>(() => {
    const list: FileChange[] = [];
    for (const message of active?.messages ?? []) {
      for (const tool of message.tools ?? []) {
        if (tool.change) list.push(tool.change);
      }
    }
    return list;
  }, [active?.messages]);

  // 本次会话第一次出现文件改动时，自动把「改动」tab 打开（只做一次，不抢后续焦点）
  const changesAutoOpened = useRef(false);
  useEffect(() => {
    if (changes.length === 0) {
      changesAutoOpened.current = false;
      return;
    }
    if (changesAutoOpened.current) return;
    changesAutoOpened.current = true;
    openPanelTab("changes");
  }, [changes.length, openPanelTab]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg">
      {/* 窗口顶部导航条：与全局背景同色，承担拖拽区域；右侧为自绘窗口控制按钮 */}
      <header
        data-tauri-drag-region
        className="flex h-12 shrink-0 items-center gap-2 pl-4 pr-0"
      >
        <h1 data-tauri-drag-region className="truncate text-[13px] font-medium">
          {active?.title ?? "新任务"}
        </h1>
        <span
          data-tauri-drag-region
          className="shrink-0 rounded-full bg-panel2 px-2 py-0.5 font-mono text-[10px] text-dim"
        >
          {providerName || "未配置"}
        </span>
        {chat.isGenerating && (
          <span
            data-tauri-drag-region
            className="flex shrink-0 items-center gap-1.5 text-[11px] text-dim"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-brand" />
            生成中
          </span>
        )}

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={handleOpenProjectInExplorer}
            title={
              settings.workspacePath
                ? `在文件资源管理器中打开\n${settings.workspacePath}`
                : "先选择项目目录"
            }
            className="grid size-7 place-items-center rounded-lg text-muted transition hover:bg-elev hover:text-fg"
          >
            <ExplorerIcon className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            title={panelOpen ? "折叠右侧面板" : "展开右侧面板"}
            aria-label={panelOpen ? "折叠右侧面板" : "展开右侧面板"}
            className={`grid size-7 place-items-center rounded-lg transition ${
              panelOpen ? "bg-elev text-fg" : "text-muted hover:bg-elev hover:text-fg"
            }`}
          >
            <PanelRightIcon className="size-4" />
          </button>
        </div>
        {/* 独立于按钮组：拉伸到整条标题栏高度，与系统窗口按钮行为一致 */}
        <WindowControls />
      </header>

      <div className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
      <Sidebar
        conversations={chat.conversations}
        activeId={chat.activeId}
        providerName={providerName}
        modelName={settings.activeModel}
        projects={settings.projects}
        activeProjectId={settings.activeProjectId}
        onSelect={selectConversation}
        onNew={chat.newConversation}
        onDelete={chat.removeConversation}
        onRename={chat.renameConversation}
        onSwitchProject={switchProject}
        onNewInProject={newInProject}
        onAddProject={pickWorkspace}
        onRemoveProject={removeProject}
        onRenameProject={renameProject}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenConfigFile={handleOpenConfigFile}
        onClearConversations={handleClearConversations}
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-panel">
        {isEmpty ? (
          /* 空状态：标题与输入框作为一个整体垂直居中；发消息后过渡到底部 */
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-4">
            <EmptyState needsSetup={needsSetup} onOpenSettings={() => setSettingsOpen(true)} />
            <div className="animate-rise mt-6 w-full max-w-3xl">
              <Composer
                key={chat.activeId}
                draft={active ? (chat.drafts[active.id] ?? "") : ""}
                onDraftChange={(value) => active && chat.setDraft(active.id, value)}
                busy={chat.isGenerating}
                models={models}
                model={settings.activeModel}
                onModelChange={changeModel}
                onSend={chat.send}
                onStop={chat.stop}
                onOpenSettings={() => setSettingsOpen(true)}
                workspace={settings.workspacePath}
                onPickWorkspace={pickWorkspace}
                onClearWorkspace={() => switchProject("")}
                mode={settings.mode}
                onModeChange={changeMode}
              />
            </div>
          </div>
        ) : (
          <>
            <MessageList
              conversationId={chat.activeId}
              messages={active.messages}
              generating={chat.isGenerating}
              modelName={settings.activeModel || "未选择模型"}
              onRegenerate={chat.regenerate}
            />
            <div className="animate-rise shrink-0">
              <Composer
                key={chat.activeId}
                draft={active ? (chat.drafts[active.id] ?? "") : ""}
                onDraftChange={(value) => active && chat.setDraft(active.id, value)}
                busy={chat.isGenerating}
                models={models}
                model={settings.activeModel}
                onModelChange={changeModel}
                onSend={chat.send}
                onStop={chat.stop}
                onOpenSettings={() => setSettingsOpen(true)}
                workspace={settings.workspacePath}
                onPickWorkspace={pickWorkspace}
                onClearWorkspace={() => switchProject("")}
                mode={settings.mode}
                onModeChange={changeMode}
              />
            </div>
          </>
        )}
      </main>

      {panelOpen && (
        <SidePanel
          tabs={panelTabs}
          activeTabId={activePanelTab}
          workspace={settings.workspacePath}
          shell={settings.shell}
          changes={changes}
          onSelect={setActivePanelTab}
          onClose={closePanelTab}
          onOpen={openPanelTab}
          onCollapse={() => setPanelOpen(false)}
          obscured={settingsOpen}
          browserRequest={browserRequest}
          onOpenInBrowser={openInBrowser}
          onFileDirtyChange={markFileDirty}
          dirtyPaths={dirtyFiles}
          className="hidden lg:flex"
        />
      )}
      </div>

      <SettingsDialog
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />

      {notice && (
        <div className="fixed bottom-5 left-1/2 z-[60] flex max-w-[80vw] -translate-x-1/2 items-center gap-2 rounded-xl bg-elev px-3.5 py-2 shadow-2xl shadow-black/50">
          <AlertIcon className="size-3.5 shrink-0 text-muted" />
          <span className="truncate text-[12px] text-fg/90">{notice}</span>
        </div>
      )}
    </div>
  );
}
