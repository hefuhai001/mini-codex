import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import Sidebar from "./components/Sidebar";
import MessageList from "./components/MessageList";
import Composer from "./components/Composer";
import SidePanel, { type PanelTab, type PanelTabKind } from "./components/SidePanel";
import SettingsDialog from "./components/SettingsDialog";
import EmptyState from "./components/EmptyState";
import { AlertIcon, PanelRightIcon } from "./components/Icons";
import { useChat } from "./hooks/useChat";
import {
  defaultSettings,
  isDesktop,
  loadSettings,
  saveSettings,
  openDataDir,
  type AppSettings,
} from "./lib/api";
import { uid } from "./utils";
import type { FileChange } from "./types";

const PANEL_TITLES: Record<PanelTabKind, string> = {
  changes: "改动",
  files: "文件",
  terminal: "终端",
  file: "文件",
};

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTabs, setPanelTabs] = useState<PanelTab[]>([]);
  const [activePanelTab, setActivePanelTab] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 启动时读取本地配置
  useEffect(() => {
    let cancelled = false;
    loadSettings()
      .then((loaded) => {
        if (!cancelled) setSettings(loaded);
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

  const pickWorkspace = useCallback(async () => {
    if (!isDesktop()) {
      setNotice("浏览器预览模式无法打开目录选择框，请在桌面端运行");
      return;
    }
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择工作空间目录",
      });
      if (typeof selected !== "string") return;

      const next = { ...settings, workspacePath: selected };
      setSettings(next);
      await saveSettings(next);
      setNotice(`工作空间已切换为 ${selected}`);
    } catch (error) {
      setNotice(`选择目录失败：${String(error)}`);
    }
  }, [settings]);

  const clearWorkspace = useCallback(() => {
    const next = { ...settings, workspacePath: "" };
    setSettings(next);
    saveSettings(next).catch((error) => setNotice(`保存失败：${String(error)}`));
  }, [settings]);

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

  const closePanelTab = useCallback((id: string) => {
    setPanelTabs((prev) => prev.filter((tab) => tab.id !== id));
  }, []);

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
    <div className="flex h-screen w-screen overflow-hidden bg-bg">
      <Sidebar
        conversations={chat.conversations}
        activeId={chat.activeId}
        providerName={providerName}
        modelName={settings.activeModel}
        onSelect={chat.selectConversation}
        onNew={chat.newConversation}
        onDelete={chat.removeConversation}
        onRename={chat.renameConversation}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenConfigFile={handleOpenConfigFile}
        onClearConversations={handleClearConversations}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        {/* 顶栏 */}
        <header
          data-tauri-drag-region
          className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4"
        >
          <h1 className="truncate text-[13px] font-medium">{active?.title ?? "新任务"}</h1>
          <span className="shrink-0 rounded-full border border-line px-2 py-0.5 font-mono text-[10px] text-dim">
            {providerName || "未配置"}
          </span>
          {chat.isGenerating && (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-dim">
              <span className="size-1.5 animate-pulse rounded-full bg-brand" />
              生成中
            </span>
          )}

          <div className="ml-auto flex items-center gap-1">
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
        </header>

        {isEmpty ? (
          <EmptyState
            needsSetup={needsSetup}
            workspacePath={settings.workspacePath}
            onOpenSettings={() => setSettingsOpen(true)}
            onPickWorkspace={pickWorkspace}
            onRunTask={(prompt) => chat.send({ text: prompt, attachments: [] })}
          />
        ) : (
          <MessageList
            conversationId={chat.activeId}
            messages={active.messages}
            generating={chat.isGenerating}
            modelName={settings.activeModel || "未选择模型"}
            onRegenerate={chat.regenerate}
          />
        )}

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
          onClearWorkspace={clearWorkspace}
          mode={settings.mode}
          onModeChange={changeMode}
        />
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
          className="hidden lg:flex"
        />
      )}

      <SettingsDialog
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />

      {notice && (
        <div className="fixed bottom-5 left-1/2 z-[60] flex max-w-[80vw] -translate-x-1/2 items-center gap-2 rounded-xl border border-line bg-elev px-3.5 py-2 shadow-2xl shadow-black/50">
          <AlertIcon className="size-3.5 shrink-0 text-muted" />
          <span className="truncate text-[12px] text-fg/90">{notice}</span>
        </div>
      )}
    </div>
  );
}
