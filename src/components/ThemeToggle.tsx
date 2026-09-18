import { MoonIcon, SunIcon } from "./Icons";
import { useTheme } from "../hooks/useTheme";

/** 左下角的外观切换：黑暗 / 白天 */
export default function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const nextLabel = theme === "dark" ? "白天模式" : "黑暗模式";

  return (
    <button
      type="button"
      onClick={toggle}
      title={`切换到${nextLabel}`}
      aria-label={`切换到${nextLabel}`}
      className={`grid size-9 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-elev hover:text-fg ${className}`}
    >
      {/* key 变化会重新挂载，让图标每次切换都播一次入场动画 */}
      <span key={theme} className="grid animate-theme-icon place-items-center">
        {theme === "dark" ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
      </span>
    </button>
  );
}
