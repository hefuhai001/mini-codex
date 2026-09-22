import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
  type SVGProps,
} from "react";
import BrowserPanel from "./BrowserPanel";
import ChangesView from "./ChangesView";
import FileBrowser from "./FileBrowser";
import FileViewer from "./FileViewer";
import TerminalPanel from "./TerminalPanel";
import {
  ChevronIcon,
  DiffIcon,
  FileIcon,
  FilesIcon,
  GlobeIcon,
  PlusIcon,
  TerminalIcon,
} from "./Icons";
import type { FileChange } from "../types";

export type PanelTabKind = "changes" | "files" | "terminal" | "browser" | "file";

export type PanelTab = {
  id: string;
  kind: PanelTabKind;
  title: string;
  /** kind === "file" 时指向工作区内的相对路径 */
  path?: string;
};

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

const TAB_ICON: Record<PanelTabKind, IconComponent> = {
  changes: DiffIcon,
  files: FilesIcon,
  terminal: TerminalIcon,
  browser: GlobeIcon,
  file: FileIcon,
};

const MENU: { kind: PanelTabKind; label: string; desc: string }[] = [
  { kind: "files", label: "文件", desc: "浏览工作区目录树，点击文件查看内容" },
  { kind: "terminal", label: "终端", desc: "在工作区里执行命令并查看输出" },
  { kind: "changes", label: "改动", desc: "查看本次任务修改过的文件与逐行差异" },
  { kind: "browser", label: "浏览器", desc: "在面板里打开网页，支持前后退与刷新" },
];

const WIDTH_STORAGE_KEY = "codex.sidePanelWidth";
const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 280;
const MAX_WIDTH = 900;
/** 中间对话区至少要留下的宽度，防止面板被拖到把对话区挤没 */
const MIN_MAIN_WIDTH = 360;
/** 量不到左侧占用宽度时的兜底值，与 Sidebar 的 w-[212px] 保持一致 */
const FALLBACK_LEFT_WIDTH = 212;

/**
 * 拖动分隔条时那条高亮线的纵向渐变遮罩。
 * 两端 alpha 为 0、中间为 1，靠渐变而不是靠改宽度来实现「两头变细」。
 */
const DRAG_CORE_MASK = "linear-gradient(to bottom, transparent, #000 32%, #000 68%, transparent)";
/**
 * 辉光那层铺得更宽：它比实线多出上下各约 16% 的可见范围，
 * 于是在实线已经淡到看不见的两头，剩下的正是一段发虚的模糊轮廓。
 */
const DRAG_GLOW_MASK = "linear-gradient(to bottom, transparent, #000 16%, #000 84%, transparent)";

/**
 * 测量面板左侧被其它区域（会话栏）占用的宽度。
 * 面板前面紧邻的就是中间对话区 <main>，它的左边界正好等于左侧占用宽度；
 * 这样写能跟着 Sidebar 的宽度自动变化，而不是把 264 写死在上限公式里。
 */
function measureLeftWidth(panel: HTMLElement | null): number {
  const main = panel?.previousElementSibling as HTMLElement | null | undefined;
  const left = main?.getBoundingClientRect().left ?? 0;
  return left > 0 ? left : FALLBACK_LEFT_WIDTH;
}

/**
 * 约束面板宽度。
 * 上限 = 视口宽度 - 左侧会话栏 - 对话区最小宽度，
 * 只扣掉 MIN_MAIN_WIDTH 是不够的：左侧会话栏同样会挤占中间区域。
 */
function clampWidth(value: number, panel: HTMLElement | null = null): number {
  const available = window.innerWidth - measureLeftWidth(panel) - MIN_MAIN_WIDTH;
  const maxByViewport = Math.max(MIN_WIDTH, available);
  return Math.round(Math.min(Math.max(value, MIN_WIDTH), Math.min(MAX_WIDTH, maxByViewport)));
}

function readStoredWidth(): number {
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampWidth(parsed);
    }
  } catch {
    /* localStorage 不可用时用默认值 */
  }
  // 默认宽度同样要过一遍约束，否则窄窗口下开屏就可能超出上限
  return clampWidth(DEFAULT_WIDTH);
}

function storeWidth(value: number) {
  try {
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(value));
  } catch {
    /* 忽略写入失败 */
  }
}

type Props = {
  tabs: PanelTab[];
  activeTabId: string | null;
  workspace: string;
  shell: string;
  changes: FileChange[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onOpen: (kind: PanelTabKind, path?: string) => void;
  onCollapse: () => void;
  /** 有弹窗浮层打开时为 true，浏览器视图要临时让位 */
  obscured?: boolean;
  /** 交给浏览视图打开的外部请求（文件树 / 文件查看器的快捷入口） */
  browserRequest?: { id: number; url: string } | null;
  /** 把工作区内的文件交给浏览器打开 */
  onOpenInBrowser?: (path: string) => void;
  /** 文件查看器里有未保存修改时上报，供关闭标签前拦一道 */
  onFileDirtyChange?: (path: string, dirty: boolean) => void;
  /** 有未保存修改的文件路径，用于在标签上点一个小圆点 */
  dirtyPaths?: ReadonlySet<string>;
  className?: string;
};

export default function SidePanel({
  tabs,
  activeTabId,
  workspace,
  shell,
  changes,
  onSelect,
  onClose,
  onOpen,
  onCollapse,
  obscured = false,
  browserRequest = null,
  onOpenInBrowser,
  onFileDirtyChange,
  dirtyPaths,
  className = "",
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [width, setWidth] = useState(readStoredWidth);
  const [dragging, setDragging] = useState(false);

  const asideRef = useRef<HTMLElement>(null);
  /** 拖动过程中的实时宽度。放 ref 里是为了不触发重渲染 */
  const liveWidth = useRef<number | null>(null);
  const widthRef = useRef(width);
  widthRef.current = width;

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const showMenu = menuOpen || !activeTab;
  const openFileTab = tabs.find((tab) => tab.kind === "file");

  // 拖动时锁住整页的选中与光标，避免拖出面板后选到文字
  useEffect(() => {
    if (!dragging) return;
    const { body } = document;
    const previousCursor = body.style.cursor;
    const previousSelect = body.style.userSelect;
    body.style.cursor = "col-resize";
    body.style.userSelect = "none";
    return () => {
      body.style.cursor = previousCursor;
      body.style.userSelect = previousSelect;
    };
  }, [dragging]);

  // 窗口变窄时把宽度收回到合法范围
  useEffect(() => {
    function handleWindowResize() {
      const next = clampWidth(widthRef.current, asideRef.current);
      if (next !== widthRef.current) setWidth(next);
    }
    window.addEventListener("resize", handleWindowResize);
    return () => window.removeEventListener("resize", handleWindowResize);
  }, []);

  const beginResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      liveWidth.current = widthRef.current;
      setDragging(true);
      // 捕获指针，拖出面板甚至拖到窗口外也能持续收到事件
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [],
  );

  const moveResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (liveWidth.current === null) return;
    const next = clampWidth(window.innerWidth - event.clientX, asideRef.current);
    liveWidth.current = next;
    // 直接写 DOM：拖动过程中完全不触发 React 重渲染
    if (asideRef.current) asideRef.current.style.width = `${next}px`;
  }, []);

  const endResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (liveWidth.current === null) return;
    const next = liveWidth.current;
    liveWidth.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setWidth(next);
    storeWidth(next);
  }, []);

  const resetWidth = useCallback(() => {
    const next = clampWidth(DEFAULT_WIDTH, asideRef.current);
    setWidth(next);
    storeWidth(next);
    if (asideRef.current) asideRef.current.style.width = `${next}px`;
  }, []);

  const openTab = useCallback(
    (kind: PanelTabKind, path?: string) => {
      setMenuOpen(false);
      onOpen(kind, path);
    },
    [onOpen],
  );

  // tab 栏隐藏了横向滚动条，滚轮默认滚不动它；把纵向滚轮转成横向滚动。
  // 用非 passive 的原生监听，才能在滚动后拦住事件，避免穿透到别处
  const tabBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = tabBarRef.current;
    if (!bar) return;
    const onWheel = (event: WheelEvent) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) return;
      const before = bar.scrollLeft;
      bar.scrollLeft += delta;
      // 已经滚到头就放行，不拦截
      if (bar.scrollLeft !== before) event.preventDefault();
    };
    bar.addEventListener("wheel", onWheel, { passive: false });
    return () => bar.removeEventListener("wheel", onWheel);
  }, []);

  // 固定引用，否则 FileBrowser 的 memo 会因为每次渲染都换新函数而失效
  const openFile = useCallback((path: string) => openTab("file", path), [openTab]);

  // 拖动中优先用实时值，避免外部重渲染（例如流式输出）把宽度打回旧值
  const currentWidth = dragging && liveWidth.current !== null ? liveWidth.current : width;

  return (
    <aside
      ref={asideRef}
      style={{ width: currentWidth }}
      className={`relative shrink-0 flex-col rounded-2xl bg-panel ${className}`}
    >
      {/* 拖拽把手：盖在主区与面板之间的缝隙（gap-2 = 8px）上 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整面板宽度"
        onPointerDown={beginResize}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={resetWidth}
        title="拖动调整宽度，双击复位"
        className={`group absolute inset-y-0 -left-2 z-20 w-2 cursor-col-resize ${
          dragging ? "select-none" : ""
        }`}
      >
        {/* 未拖动时只是悬停提示：一条安静的细线 */}
        <span
          aria-hidden
          className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${
            dragging ? "bg-transparent" : "bg-transparent group-hover:bg-line2"
          }`}
        />

        {/*
          拖动时的高亮：不是一条等宽的实线，而是两层叠出来「中间实、两头虚」。
          外层模糊成辉光，内层是 1px 的实线核心；两层各套一个纵向下淡上淡的渐变遮罩，
          越接近上下两端 alpha 越低——视觉上就是既变细又发虚，中间保持清晰。
        */}
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 transition-opacity duration-150 ${
            dragging ? "opacity-100" : "opacity-0"
          }`}
        >
          <span
            className="absolute inset-y-0 left-1/2 w-[6px] -translate-x-1/2 bg-brand opacity-60 blur-[4px]"
            style={{ maskImage: DRAG_GLOW_MASK, WebkitMaskImage: DRAG_GLOW_MASK }}
          />
          <span
            className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-brand"
            style={{ maskImage: DRAG_CORE_MASK, WebkitMaskImage: DRAG_CORE_MASK }}
          />
        </span>
      </div>

      {/* tab 栏 */}
      <div className="flex h-10 shrink-0 items-center gap-1 px-1.5 pt-1">
        <div
          ref={tabBarRef}
          className="scrollbar-none flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const Icon = TAB_ICON[tab.kind];
            const active = tab.id === activeTabId && !showMenu;
            return (
              <div
                key={tab.id}
                className={`group flex h-7 shrink-0 items-center rounded-lg pl-2 transition ${
                  active ? "bg-elev" : "hover:bg-panel2"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onSelect(tab.id);
                  }}
                  title={tab.path ?? tab.title}
                  className={`flex min-w-0 items-center gap-1.5 ${
                    active ? "text-fg" : "text-muted group-hover:text-fg"
                  }`}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="max-w-[110px] truncate text-[11.5px]">{tab.title}</span>
                </button>
                {tab.kind === "file" && tab.path && dirtyPaths?.has(tab.path) && (
                  <span
                    title="有未保存的修改"
                    className="size-1.5 shrink-0 rounded-full bg-brand"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onClose(tab.id)}
                  title="关闭"
                  className={`mr-0.5 ml-0.5 grid size-4 shrink-0 place-items-center rounded-full text-dim transition hover:bg-line2 hover:text-fg ${
                    active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                  }`}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    className="size-2.5"
                  >
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          title="打开功能菜单"
          className={`grid size-6 shrink-0 place-items-center rounded-md transition ${
            menuOpen ? "bg-elev text-fg" : "text-dim hover:bg-elev hover:text-fg"
          }`}
        >
          <PlusIcon className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onCollapse}
          title="折叠面板"
          className="grid size-6 shrink-0 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
        >
          <ChevronIcon className="size-3.5 -rotate-90" />
        </button>
      </div>

      {/* 内容区 */}
      <div className="min-h-0 flex-1">
        {showMenu ? (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 px-6">
            <p className="mb-1 text-[11px] tracking-wider text-dim uppercase">功能菜单</p>
            {MENU.map((item) => {
              const Icon = TAB_ICON[item.kind];
              return (
                <button
                  key={item.kind}
                  type="button"
                  onClick={() => openTab(item.kind)}
                  className="flex w-full items-center gap-3 rounded-xl bg-panel2 px-3.5 py-3 text-left transition hover:bg-elev"
                >
                  <Icon className="size-4 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] text-fg">{item.label}</span>
                    <span className="mt-0.5 block text-[10.5px] leading-relaxed text-dim">
                      {item.desc}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          activeTab && (
            <>
              {activeTab.kind === "changes" && <ChangesView changes={changes} />}
              {activeTab.kind === "files" && (
                <FileBrowser
                  workspace={workspace}
                  onOpenFile={openFile}
                  activePath={openFileTab?.path}
                  onOpenInBrowser={onOpenInBrowser}
                />
              )}
              {activeTab.kind === "terminal" && (
                <TerminalPanel workspace={workspace} shell={shell} />
              )}
              {activeTab.kind === "browser" && (
                <BrowserPanel obscured={obscured} request={browserRequest} />
              )}
              {activeTab.kind === "file" && activeTab.path && (
                <FileViewer
                  workspace={workspace}
                  path={activeTab.path}
                  onOpenInBrowser={onOpenInBrowser}
                  onDirtyChange={onFileDirtyChange}
                />
              )}
            </>
          )
        )}
      </div>
    </aside>
  );
}
