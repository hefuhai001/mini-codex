import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import { SUGGESTIONS } from "../data";
import { ChevronIcon, FolderIcon, GearIcon, TerminalIcon } from "./Icons";

/** 迷你终端里轮播演示的命令与输出 */
const DEMO_COMMANDS = [
  {
    command: "codex 帮我写一个点奶茶的小程序页面",
    output: "✔ index.html 已生成 · 327 行 · 改动已留痕",
  },
  {
    command: "codex 测试为什么挂了？帮我排查",
    output: "✔ 找到根因：mock 忘了 reset · 已修复",
  },
  {
    command: "codex 把项目容器化并写好部署脚本",
    output: "✔ Dockerfile + deploy.sh 就绪 · 可以起飞",
  },
];

/** 今日编码运势，随机一条 */
const FORTUNES = [
  "宜重构，忌硬编码",
  "宜写测试，Bug 远离你",
  "咖啡因 +80，专注力 MAX",
  "宜提交代码，忌 force push",
  "灵感 +1，摸鱼 -1",
  "宜好好命名，忌 a / b / c",
];

/** 漂浮在首屏四周的代码符号装饰 */
const FLOAT_SYMBOLS: { char: string; className: string; rotate: string; delay: string }[] = [
  { char: "</>", className: "left-[7%] top-[16%] text-brand/25", rotate: "-10deg", delay: "-1s" },
  { char: "{ }", className: "right-[9%] top-[22%] text-sky-500/25", rotate: "8deg", delay: "-2.6s" },
  { char: "✓", className: "left-[14%] bottom-[22%] text-emerald-500/25", rotate: "6deg", delay: "-4s" },
  { char: "~", className: "right-[13%] bottom-[30%] text-brand/20", rotate: "-6deg", delay: "-0.5s" },
  { char: "✦", className: "left-[42%] top-[5%] text-amber-400/40", rotate: "0deg", delay: "-3.2s" },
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

/** 打字机：逐字打出 → 停顿 → 删掉 → 换下一句 */
function useTypewriter() {
  const [typed, setTyped] = useState("");
  useEffect(() => {
    let index = 0;
    let position = 0;
    let direction = 1;
    let timer = 0;
    const tick = () => {
      const text = DEMO_COMMANDS[index].command;
      position += direction;
      setTyped(text.slice(0, position));
      let delay = direction > 0 ? 65 : 30;
      if (direction > 0 && position === text.length) {
        direction = -1;
        delay = 2000;
      } else if (direction < 0 && position === 0) {
        direction = 1;
        index = (index + 1) % DEMO_COMMANDS.length;
        delay = 400;
      }
      timer = window.setTimeout(tick, delay);
    };
    timer = window.setTimeout(tick, 600);
    return () => window.clearTimeout(timer);
  }, []);
  return typed;
}

/** 打字机当前进行到第几句（用于同步演示输出） */
function useDemoIndex() {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(
      () => setIndex((prev) => (prev + 1) % DEMO_COMMANDS.length),
      8000,
    );
    return () => window.clearInterval(timer);
  }, []);
  return index;
}

type Props = {
  /** 未配置厂商或模型时为 true，首屏优先展示设置引导 */
  needsSetup: boolean;
  workspacePath: string;
  onOpenSettings: () => void;
  onPickWorkspace: () => void;
  /** 点击建议卡后把对应 prompt 当作第一条消息发出去 */
  onRunTask: (prompt: string) => void;
};

/**
 * 空状态首屏。
 * 结构自上而下：价值主张 → 迷你终端演示 → 待办引导 → 能力亮点 → 可点击的建议任务，
 * 层层收窄，先把「这是什么」讲清楚，再引导开始第一个任务。
 */
export default function EmptyState({
  needsSetup,
  workspacePath,
  onOpenSettings,
  onPickWorkspace,
  onRunTask,
}: Props) {
  const showWorkspace = !needsSetup && !workspacePath;
  const typed = useTypewriter();
  const demoIndex = useDemoIndex();
  const fortune = useMemo(
    () => FORTUNES[Math.floor(Math.random() * FORTUNES.length)],
    [],
  );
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
    /* @container：卡片列数按中间区域的实际宽度响应，而不是按窗口宽度，
       否则侧栏拉宽后这里的卡片会被挤成一条 */
    <div className="@container relative flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-y-auto px-6 py-10">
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

      {/* 价值主张 */}
      <div className="animate-rise relative z-10 flex flex-col items-center gap-4 text-center">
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
          <p className="text-[12px] font-medium text-brand">
            {greeting()}，今天想做点什么？
          </p>
          <h2 className="text-[22px] leading-tight font-semibold tracking-tight">
            把编码任务交给{" "}
            <span className="animate-gradient-title bg-linear-to-r from-brand via-sky-500 to-brand bg-clip-text text-transparent">
              Codex
            </span>
          </h2>
          <p className="mx-auto max-w-lg text-[13px] leading-relaxed text-muted">
            接入你自己的模型，让它读取本地仓库、修改文件、执行命令；对话实时流式返回，改动逐条留痕。
          </p>
        </div>
      </div>

      {/* 迷你终端演示窗：循环播放「输入命令 → 得到结果」 */}
      <div
        className="animate-rise relative z-10 w-full max-w-2xl shrink-0 overflow-hidden rounded-xl bg-elev shadow-lg shadow-black/10"
        style={{ animationDelay: "0.12s" }}
      >
        <div className="flex items-center gap-1.5 bg-panel2 px-3 py-2">
          <span className="size-2.5 rounded-full bg-rose-400/80" />
          <span className="size-2.5 rounded-full bg-amber-400/80" />
          <span className="size-2.5 rounded-full bg-emerald-400/80" />
          <span className="ml-2 font-mono text-[10px] text-dim">codex — 演示</span>
          <span className="ml-auto -rotate-2 rounded-md bg-amber-400/15 px-2 py-0.5 text-[10px] text-amber-500">
            今日编码运势：{fortune}
          </span>
        </div>
        <div className="space-y-1.5 px-3.5 py-3 text-left font-mono text-[11.5px] leading-relaxed">
          <p className="break-all text-fg/90">
            <span className="mr-1.5 text-brand">PS&gt;</span>
            {typed}
            <span className="terminal-caret ml-px inline-block h-[1em] w-[0.5em] translate-y-[0.15em] bg-brand" />
          </p>
          <p className="text-emerald-500">{DEMO_COMMANDS[demoIndex].output}</p>
          <p className="text-dim"># 真实的由你来发起 —— 从下面的任务开始，或直接输入</p>
        </div>
      </div>

      {/* 卖点贴纸：微微歪斜，悬浮摆正 */}
      

      {/* 未完成的准备工作，优先级高于下面的内容 */}
      {(needsSetup || showWorkspace) && (
        <div
          className="animate-rise flex w-full max-w-2xl flex-col gap-2"
          style={{ animationDelay: "0.26s" }}
        >
          {needsSetup && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex items-center gap-3 rounded-xl bg-brand/10 px-4 py-3 text-left transition hover:bg-brand/15"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand/15 text-brand">
                <GearIcon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium text-fg">还没有配置模型厂商</span>
                <span className="mt-0.5 block text-[11px] text-dim">
                  填入厂商地址、API Key 和模型名后即可开始对话
                </span>
              </span>
              <span className="shrink-0 text-[11.5px] text-brand">去设置</span>
            </button>
          )}

          {showWorkspace && (
            <button
              type="button"
              onClick={onPickWorkspace}
              className="flex items-center gap-3 rounded-xl bg-panel2 px-4 py-3 text-left transition hover:bg-elev"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-elev text-brand">
                <FolderIcon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium text-fg">选择一个工作空间</span>
                <span className="mt-0.5 block text-[11px] text-dim">
                  选定本地目录后，Codex 才能读取、修改文件并执行命令；不选也能正常聊天
                </span>
              </span>
              <span className="shrink-0 text-[11.5px] text-brand">去选择</span>
            </button>
          )}
        </div>
      )}

      {/* 建议任务：点击即作为第一条消息真实发给模型 */}
      <ul
        className="animate-rise grid w-full max-w-2xl grid-cols-1 gap-2 @lg:grid-cols-2"
        style={{ animationDelay: "0.38s" }}
      >
        {SUGGESTIONS.map((item) => (
          <li key={item.title}>
            <button
              type="button"
              onClick={() => onRunTask(item.prompt)}
              className="group flex h-full w-full items-center gap-3 rounded-xl bg-panel2 px-3.5 py-3 text-left transition hover:-translate-y-0.5 hover:bg-elev hover:shadow-lg hover:shadow-black/5"
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[12.5px] font-medium text-fg">{item.title}</span>
                  <span className="shrink-0 rounded-full bg-elev px-1.5 py-px text-[10px] text-dim">
                    {item.tag}
                  </span>
                </span>
                <span className="mt-1 block truncate text-[11px] text-dim">{item.hint}</span>
              </span>
              <ChevronIcon className="size-3.5 shrink-0 -rotate-90 text-dim transition group-hover:translate-x-0.5 group-hover:text-brand" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
