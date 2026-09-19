import type { CSSProperties } from "react";
import { FLOAT_SYMBOLS } from "./emptyStateDecor";

type Props = {
  /** 未配置厂商或模型时为 true，在标题下给一行设置入口 */
  needsSetup: boolean;
  onOpenSettings: () => void;
};

/**
 * 空状态首屏：一行大标题 + 输入框（由 App 布局紧贴其下），极简。
 * 保留四周漂浮的代码符号，趣味但不占空间。
 */
export default function EmptyState({ needsSetup, onOpenSettings }: Props) {
  const hour = new Date().getHours();
  const greeting =
    hour < 6 ? "夜深了" : hour < 12 ? "早上好" : hour < 14 ? "中午好" : hour < 18 ? "下午好" : "晚上好";

  return (
    <div className="animate-rise relative flex w-full flex-col items-center gap-4 text-center">
      {FLOAT_SYMBOLS.map((symbol) => (
        <span
          key={symbol.char}
          aria-hidden
          style={{ "--rot": symbol.rotate, animationDelay: symbol.delay } as CSSProperties}
          className={`animate-drift pointer-events-none absolute hidden font-mono text-2xl font-semibold select-none md:block ${symbol.className}`}
        >
          {symbol.char}
        </span>
      ))}

      <h2 className="text-[30px] leading-tight font-semibold tracking-tight">
        {greeting}，把任务交给{" "}
        <span className="animate-gradient-title bg-linear-to-r from-brand via-sky-500 to-brand bg-clip-text text-transparent">
          Codex
        </span>
      </h2>

      {needsSetup && (
        <p className="-mt-1 text-[12px] text-muted">
          还没有配置模型厂商，
          <button
            type="button"
            onClick={onOpenSettings}
            className="cursor-pointer text-brand underline-offset-2 transition hover:underline"
          >
            去设置
          </button>
        </p>
      )}
    </div>
  );
}
