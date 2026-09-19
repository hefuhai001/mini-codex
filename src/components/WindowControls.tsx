import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isDesktop } from "../lib/api";

/**
 * 自绘的 Windows 窗口控制按钮（最小化 / 最大化 / 关闭）。
 * 原生标题栏被 decorations: false 移除后，由它提供等价能力；
 * 浏览器预览模式下不渲染。
 */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isDesktop()) return;
    const win = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    win.isMaximized().then(setMaximized).catch(() => {});
    win
      .listen("tauri://resize", () => {
        win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => unlisten?.();
  }, []);

  if (!isDesktop()) return null;
  const win = getCurrentWindow();

  return (
    <div className="flex h-full items-stretch">
      <button
        type="button"
        onClick={() => void win.minimize()}
        title="最小化"
        className="flex w-11 items-center justify-center text-muted transition hover:bg-elev hover:text-fg"
      >
        <svg viewBox="0 0 12 12" className="size-2.5" stroke="currentColor" strokeWidth={1.2}>
          <path d="M1 6h10" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => void win.toggleMaximize()}
        title={maximized ? "还原" : "最大化"}
        className="flex w-11 items-center justify-center text-muted transition hover:bg-elev hover:text-fg"
      >
        {maximized ? (
          <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth={1.2}>
            <rect x="1.5" y="3.5" width="7" height="7" rx="1" />
            <path d="M3.5 3.5v-1a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
          </svg>
        ) : (
          <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth={1.2}>
            <rect x="1.5" y="1.5" width="9" height="9" rx="1" />
          </svg>
        )}
      </button>
      <button
        type="button"
        onClick={() => void win.close()}
        title="关闭"
        className="flex w-11 items-center justify-center text-muted transition hover:bg-rose-500 hover:text-white"
      >
        <svg viewBox="0 0 12 12" className="size-2.5" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round">
          <path d="M1.5 1.5l9 9M10.5 1.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}
