import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  browserAction,
  browserClose,
  browserOpen,
  browserSetBounds,
  browserSetVisible,
  isDesktop,
  type BrowserBounds,
} from "../lib/api";
import { uid } from "../utils";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalIcon,
  GlobeIcon,
  LoaderIcon,
  RefreshIcon,
} from "./Icons";

const URL_STORAGE_KEY = "codex.browser.url";

/** 起始页的快捷入口，覆盖最常用的几个场景 */
const SHORTCUTS: { label: string; url: string }[] = [
  { label: "localhost:8000", url: "http://localhost:8000" },
  { label: "localhost:3000", url: "http://localhost:3000" },
  { label: "Tauri 文档", url: "https://v2.tauri.app/" },
  { label: "MDN", url: "https://developer.mozilla.org/zh-CN/" },
];

/**
 * 把用户输入补全成可加载的地址。
 * 显式带协议的照原样用；localhost / IP / 带端口的走 http，其余走 https。
 */
function normalizeUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
  const local =
    /^(localhost|127\.0\.0\.0|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(raw) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(raw);
  return `${local ? "http" : "https"}://${raw}`;
}

function readStoredUrl(): string | null {
  try {
    return window.localStorage.getItem(URL_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeUrl(url: string) {
  try {
    window.localStorage.setItem(URL_STORAGE_KEY, url);
  } catch {
    /* 忽略写入失败 */
  }
}

type Props = {
  /** 有弹窗浮层盖上来时为 true：原生视图必须让位，否则会挡住弹窗 */
  obscured?: boolean;
};

/**
 * 右侧面板里的浏览器。
 *
 * 桌面端走原生子 Webview（`browser_open` 系列命令）：只有顶层浏览上下文才能
 * 加载带 `X-Frame-Options` 的站点，iframe 只会得到一片空白。
 * 浏览器预览模式（`pnpm dev`，没有 Tauri 后端）降级成 iframe，方便调前端。
 */
const BrowserPanel = memo(function BrowserPanel({ obscured = false }: Props) {
  const desktop = isDesktop();
  /** 传给原生子 Webview 的区分名；一个面板实例一个 */
  const labelRef = useRef(uid("view"));
  const label = labelRef.current;

  const [input, setInput] = useState("");
  /** 当前地址；null 表示停在起始页 */
  const [current, setCurrent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 预览模式下换 key 强制 iframe 重载 */
  const [frameKey, setFrameKey] = useState(0);
  /** 预览模式下 iframe 的历史栈（跨域读不到 contentWindow.history） */
  const [stack, setStack] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1);

  const hostRef = useRef<HTMLDivElement>(null);
  /** 供一次性副作用读取最新地址，避免把回调依赖写成滚雪球 */
  const currentRef = useRef<string | null>(null);
  currentRef.current = current;

  /** 量出占位区域在窗口里的位置与大小，喂给原生视图 */
  const measure = useCallback((): BrowserBounds | null => {
    const el = hostRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }, []);

  /** 记住地址并进入加载态 */
  const markLoading = useCallback((url: string) => {
    setInput(url);
    setCurrent(url);
    setError(null);
    setLoading(true);
    storeUrl(url);
  }, []);

  /** 失败时要一并结束加载态，否则转圈会停不下来 */
  const fail = useCallback((cause: unknown) => {
    setLoading(false);
    setError(`打开失败：${String(cause)}`);
  }, []);

  /* ---------- 原生视图：挂载时建，卸载时销毁 ---------- */

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;

    // 等一帧，确保面板布局已经完成，量出来的矩形才是最终位置。
    // StrictMode 下 effect 会跑两遍，这里靠 cancelAnimationFrame 让第一遍不落地；
    // 而「先 close 再 open」的顺序保证重建时不会把新视图误销毁。
    const frame = window.requestAnimationFrame(() => {
      void (async () => {
        await browserClose(label).catch(() => {});
        const url = currentRef.current;
        const bounds = measure();
        if (disposed || !url || !bounds) return;
        await browserOpen(label, url, bounds).catch((cause) => {
          if (!disposed) fail(cause);
        });
      })();
    });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
      // 不销毁的话，切走 tab 后原生视图会一直浮在界面上
      void browserClose(label).catch(() => {
        /* 已经销毁或后端不可用，忽略 */
      });
    };
  }, [desktop, label, measure, fail]);

  /* ---------- 跟随面板宽度、窗口尺寸同步边界 ---------- */

  useEffect(() => {
    if (!desktop) return;
    const el = hostRef.current;
    if (!el) return;

    let pending = 0;
    const sync = () => {
      if (pending) return;
      pending = window.requestAnimationFrame(() => {
        pending = 0;
        const bounds = measure();
        if (bounds) void browserSetBounds(label, bounds).catch(() => {});
      });
    };

    // 拖动面板宽度只会改 DOM 宽度，不会触发 React 重渲染，靠 ResizeObserver 兜住
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
      if (pending) window.cancelAnimationFrame(pending);
    };
  }, [desktop, label, measure]);

  /* ---------- 订阅原生视图的导航事件 ---------- */

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    const unlisteners: (() => void)[] = [];

    listen<string>("browser:navigated", (event) => {
      // 重定向也会触发，地址栏跟着走
      setInput(event.payload);
      setCurrent(event.payload);
      setError(null);
      setLoading(true);
      storeUrl(event.payload);
    })
      .then((unlisten) => (cancelled ? unlisten() : unlisteners.push(unlisten)))
      .catch(() => {
        /* 后端没起来时静默降级 */
      });

    listen("browser:loaded", () => setLoading(false))
      .then((unlisten) => (cancelled ? unlisten() : unlisteners.push(unlisten)))
      .catch(() => {
        /* 同上 */
      });

    return () => {
      cancelled = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [desktop]);

  /* ---------- 弹窗浮层打开时让位 ---------- */

  useEffect(() => {
    if (!desktop) return;
    void browserSetVisible(label, !obscured).catch(() => {});
  }, [desktop, label, obscured]);

  /* ---------- 加载态看门狗 ---------- */

  // 原生视图只在页面加载完成时回报；连接被拒、服务不响应时不会有任何事件，
  // 超时后主动收回加载态，避免按钮一直转圈
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setLoading(false), 15000);
    return () => window.clearTimeout(timer);
  }, [loading]);

  /* ---------- 启动时恢复上次访问的地址 ---------- */

  useEffect(() => {
    if (desktop) {
      const stored = readStoredUrl();
      if (stored) markLoading(stored);
      return;
    }
    // 预览模式在这里就把 iframe 的地址定下来
    const stored = readStoredUrl();
    if (stored) {
      setInput(stored);
      setCurrent(stored);
      setStack([stored]);
      setCursor(0);
      setLoading(true);
    }
  }, [desktop, markLoading]);

  /* ---------- 交互 ---------- */

  const go = useCallback(
    (url: string) => {
      markLoading(url);
      if (desktop) {
        const bounds = measure();
        // 量不到就没法定位原生视图，必须报出来，否则界面会毫无反应
        if (!bounds) {
          fail("面板尺寸为 0，无法定位浏览视图");
          return;
        }
        // browser_open 会复用已有视图，不存在就新建
        browserOpen(label, url, bounds).catch(fail);
        return;
      }
      setStack((prev) => {
        const next = [...prev.slice(0, cursor + 1), url];
        setCursor(next.length - 1);
        return next;
      });
    },
    [desktop, label, measure, markLoading, fail, cursor],
  );

  const reload = useCallback(() => {
    if (!current) return;
    setLoading(true);
    if (desktop) {
      // 视图可能压根没建成（上一次打开失败），那就退回「重新打开」这条路
      void browserAction(label, "reload").catch(() => go(current));
      return;
    }
    // 预览模式换个 key 强制 iframe 重新加载
    setFrameKey((value) => value + 1);
  }, [current, desktop, label, go]);

  const submit = useCallback(() => {
    const url = normalizeUrl(input);
    if (!url) return;
    // 地址没变就当作刷新
    if (url === current) {
      reload();
      return;
    }
    go(url);
  }, [input, current, reload, go]);

  const back = useCallback(() => {
    if (desktop) {
      void browserAction(label, "back").catch(() => {});
      return;
    }
    if (cursor <= 0) return;
    const next = cursor - 1;
    setCursor(next);
    setCurrent(stack[next]);
    setInput(stack[next]);
    setLoading(true);
  }, [desktop, label, cursor, stack]);

  const forward = useCallback(() => {
    if (desktop) {
      void browserAction(label, "forward").catch(() => {});
      return;
    }
    if (cursor >= stack.length - 1) return;
    const next = cursor + 1;
    setCursor(next);
    setCurrent(stack[next]);
    setInput(stack[next]);
    setLoading(true);
  }, [desktop, label, cursor, stack]);

  const openExternal = useCallback(() => {
    if (!current) return;
    if (desktop) {
      void openUrl(current).catch(() => {
        /* 打不开时静默失败 */
      });
    } else {
      window.open(current, "_blank", "noopener,noreferrer");
    }
  }, [current, desktop]);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  }

  // 原生视图下前进后退由页面自己的 history 决定，拿不到栈信息，只能始终可点
  const canBack = Boolean(current) && (desktop || cursor > 0);
  const canForward = Boolean(current) && (desktop || (cursor >= 0 && cursor < stack.length - 1));
  const disabledNav = "disabled:opacity-35 disabled:hover:bg-transparent";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 地址栏 */}
      <div className="mx-2 mt-2 flex shrink-0 items-center gap-1 rounded-lg bg-panel2 px-2 py-1.5">
        <button
          type="button"
          onClick={back}
          disabled={!canBack}
          title="后退"
          className={`grid size-6 shrink-0 place-items-center rounded-md text-muted transition hover:bg-elev hover:text-fg ${disabledNav}`}
        >
          <ArrowLeftIcon className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={forward}
          disabled={!canForward}
          title="前进"
          className={`grid size-6 shrink-0 place-items-center rounded-md text-muted transition hover:bg-elev hover:text-fg ${disabledNav}`}
        >
          <ArrowRightIcon className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={reload}
          disabled={!current}
          title="刷新"
          className={`grid size-6 shrink-0 place-items-center rounded-md text-muted transition hover:bg-elev hover:text-fg ${disabledNav}`}
        >
          {loading && current ? (
            <LoaderIcon className="size-3.5 animate-spin text-brand" />
          ) : (
            <RefreshIcon className="size-3.5" />
          )}
        </button>

        <div className="mx-0.5 flex min-w-0 flex-1 items-center rounded-md bg-elev px-2.5">
          <GlobeIcon className="mr-1.5 size-3.5 shrink-0 text-dim" />
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoComplete="off"
            placeholder="输入网址后回车，例如 http://localhost:8000"
            aria-label="网址"
            className="min-w-0 flex-1 bg-transparent py-1.5 font-mono text-[11.5px] text-fg outline-none placeholder:text-dim"
          />
        </div>

        <button
          type="button"
          onClick={openExternal}
          disabled={!current}
          title="在系统浏览器中打开"
          className={`grid size-6 shrink-0 place-items-center rounded-md text-muted transition hover:bg-elev hover:text-fg ${disabledNav}`}
        >
          <ExternalIcon className="size-3.5" />
        </button>
      </div>

      {/* 页面区。桌面端这里只是给原生视图占位的空盒子，真正的页面浮在它上面 */}
      <div
        ref={hostRef}
        className="relative mx-2 mb-2 mt-2 min-h-0 flex-1 overflow-hidden rounded-lg bg-panel2"
      >
        {!current && (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6">
            <GlobeIcon className="size-6 text-dim" />
            <div className="text-center">
              <p className="text-[12px] text-muted">在地址栏输入网址开始浏览</p>
              <p className="mt-1 text-[11px] leading-relaxed text-dim">
                桌面端用原生视图加载，不受站点的 X-Frame-Options 限制
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {SHORTCUTS.map((item) => (
                <button
                  key={item.url}
                  type="button"
                  onClick={() => go(item.url)}
                  className="rounded-lg bg-elev px-2.5 py-1 text-[11.5px] text-muted transition hover:bg-line2 hover:text-fg"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 只有预览模式才需要真的渲染 iframe；桌面端由原生视图覆盖这块区域 */}
        {!desktop && current && (
          <iframe
            key={`${current}#${frameKey}`}
            src={current}
            title="内置浏览器"
            onLoad={() => setLoading(false)}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"
            className="size-full border-0 bg-white"
          />
        )}
      </div>

      {error && (
        <p className="mx-2 mb-2 shrink-0 text-[11px] leading-relaxed break-all text-rose-400">
          {error}
        </p>
      )}
    </div>
  );
});

export default BrowserPanel;
