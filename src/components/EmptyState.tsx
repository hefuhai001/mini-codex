import { useState, type CSSProperties } from "react";
import { TerminalIcon } from "./Icons";

/** 漂浮在首屏四周的代码符号装饰 */
const FLOAT_SYMBOLS: { char: string; className: string; rotate: string; delay: string }[] = [
  { char: "</>", className: "left-[7%] top-[18%] text-brand/25", rotate: "-10deg", delay: "-1s" },
  { char: "{ }", className: "right-[9%] top-[24%] text-sky-500/25", rotate: "8deg", delay: "-2.6s" },
  { char: "✓", className: "left-[14%] bottom-[26%] text-emerald-500/25", rotate: "6deg", delay: "-4s" },
  { char: "~", className: "right-[13%] bottom-[32%] text-brand/20", rotate: "-6deg", delay: "-0.5s" },
  { char: "✦", className: "left-[42%] top-[4%] text-amber-400/40", rotate: "0deg", delay: "-3.2s" },
];

/** 按当前时段给一句问候 */
function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了";
  if (hour < 12) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

type Props = {
  /** 未配置厂商或模型时为 true，在介绍下方给一行设置入口 */
  needsSetup: boolean;
  onOpenSettings: () => void;
};

/**
 * 空状态首屏：问候 + 价值主张一行带过，输入框在正下方（由 App 布局控制）。
 * 保留漂浮符号、光斑与 Logo 火花彩蛋，其余从简。
 */
export default function EmptyState({ needsSetup, onOpenSettings }: Props) {
  const [sparks, setSparks] = useState<{ id: number; tx: number; ty: number; char: string }[]>([]);

  /** 点击 Logo：迸出一圈火花 */
  function popSparks() {
    const chars = ["✦", "✧", "*", "+", "·"];
    const batch = Array.from({ length: 10 }, (_, i) => ({
      id: Date.now() + i,
      tx: (Math.random() * 2 - 1) * 96,
      ty: (Math.random() * 2 - 1) * 76,
      char: chars[i % chars.length],
    }));
    setSparks((prev) => [...prev, ...batch]);
    window.setTimeout(() => {
      setSparks((prev) => prev.filter((spark) => !batch.includes(spark)));
    }, 750);
  }

  return (
    <div className="animate-rise relative flex w-full flex-col items-center gap-5 text-center">
      {/* 四周漂浮的代码符号 */}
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

      {/* 漂浮 Logo + 背景光斑 + 点击火花 */}
      <div className="relative">
        <span className="animate-blob absolute -top-3 -left-6 size-16 rounded-full bg-brand/25 blur-xl" />
        <span
          className="animate-blob absolute -right-6 -bottom-3 size-14 rounded-full bg-sky-400/25 blur-xl"
          style={{ animationDelay: "-3s" }}
        />
        {sparks.map((spark) => (
          <span
            key={spark.id}
            aria-hidden
            style={{ "--tx": `${spark.tx}px`, "--ty": `${spark.ty}px` } as CSSProperties}
            className="animate-spark pointer-events-none absolute top-1/2 left-1/2 z-10 text-[13px] text-brand"
          >
            {spark.char}
          </span>
        ))}
        <button
          type="button"
          onClick={popSparks}
          title="点我一下试试"
          className="animate-float relative grid size-14 cursor-pointer place-items-center rounded-2xl bg-brand bg-linear-to-br from-[#a6b0ff] via-brand to-[#4f59df] text-white shadow-lg shadow-brand/30 transition hover:scale-105 active:scale-95"
        >
          <TerminalIcon className="size-7" strokeWidth={2} />
        </button>
      </div>

      <div className="space-y-2">
        <p className="text-[12px] font-medium text-brand">{greeting()}，今天想做点什么？</p>
        <h2 className="text-[24px] leading-tight font-semibold tracking-tight">
          把编码任务交给{" "}
          <span className="animate-gradient-title bg-linear-to-r from-brand via-sky-500 to-brand bg-clip-text text-transparent">
            Codex
          </span>
        </h2>
        <p className="text-[13px] leading-relaxed text-muted">
          读取本地仓库、修改文件、执行命令，改动逐条留痕。
        </p>
        {needsSetup && (
          <p className="pt-1 text-[12px] text-muted">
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
    </div>
  );
}
