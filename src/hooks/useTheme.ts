import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isDesktop } from "../lib/api";

export type Theme = "dark" | "light";

export const THEME_STORAGE_KEY = "codex.theme";
const DARK_BG = "#0e0e10";
const LIGHT_BG = "#ffffff";

/** 与 index.css 里 --theme-transition-duration 保持一致 */
const TRANSITION_MS = 240;
/** 留一点余量，确保过渡跑完再摘掉 class */
const CLEANUP_MS = TRANSITION_MS + 60;

const SWITCHING_CLASS = "theme-switching";

let cleanupTimer: number | undefined;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readStoredTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* localStorage 不可用时用默认值 */
  }
  return "light";
}

/**
 * 应用主题。
 * animate 为 true 时，先在 <html> 上挂 theme-switching 触发全局颜色过渡。
 */
function applyTheme(theme: Theme, animate: boolean) {
  const root = document.documentElement;
  const changed = root.dataset.theme !== theme;
  const shouldAnimate = animate && changed && !prefersReducedMotion();

  if (shouldAnimate) {
    window.clearTimeout(cleanupTimer);
    root.classList.add(SWITCHING_CLASS);
    // 强制一次样式重算：如果加 class 和改 data-theme 落在同一次样式更新里，
    // 浏览器会认为「过渡属性」和「新颜色」同时出现，从而直接跳过过渡。
    void root.offsetHeight;
  }

  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.style.backgroundColor = theme === "light" ? LIGHT_BG : DARK_BG;

  if (shouldAnimate) {
    // 用定时器而不是 transitionend：同时在过渡的属性太多，事件次数不可预期
    cleanupTimer = window.setTimeout(() => {
      root.classList.remove(SWITCHING_CLASS);
    }, CLEANUP_MS);
  }

  if (isDesktop()) {
    void getCurrentWindow()
      .setTheme(theme)
      .catch(() => {
        /* 平台不支持或权限缺失时忽略，CSS 变量仍然生效 */
      });
  }
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readStoredTheme);
  // 首次挂载不播动画（index.html 的内联脚本已经把主题定好了）
  const mounted = useRef(false);

  useEffect(() => {
    applyTheme(theme, mounted.current);
    mounted.current = true;

    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* 忽略写入失败 */
    }
  }, [theme]);

  // 卸载时清掉待执行的定时器
  useEffect(() => () => window.clearTimeout(cleanupTimer), []);

  const toggle = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  return { theme, setTheme, toggle };
}
