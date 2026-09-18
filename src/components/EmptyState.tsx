import type { ComponentType, SVGProps } from "react";
import { SUGGESTIONS } from "../data";
import { ChevronIcon, DiffIcon, FolderIcon, GearIcon, TerminalIcon } from "./Icons";

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

/** 首屏卖点，一条一句，用来建立差异化认知 */
const HIGHLIGHTS = ["本地运行", "自带 API Key", "实时流式", "改动可回溯"];

const FEATURES: { icon: IconComponent; title: string; desc: string }[] = [
  {
    icon: FolderIcon,
    title: "读懂你的仓库",
    desc: "在工作区内检索、阅读、修改文件，支持多文件协作。",
  },
  {
    icon: TerminalIcon,
    title: "替你跑命令",
    desc: "构建、测试、脚本一次到位，执行输出实时回显。",
  },
  {
    icon: DiffIcon,
    title: "改动看得见",
    desc: "每次修改都有逐行 diff，随时对比与回滚。",
  },
];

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
 * 结构自上而下：价值主张 → 待办引导 → 能力亮点 → 可点击的建议任务，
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

  return (
    /* @container：卡片列数按中间区域的实际宽度响应，而不是按窗口宽度，
       否则侧栏拉宽后这里的卡片会被挤成一条 */
    <div className="@container flex min-h-0 flex-1 flex-col items-center justify-center gap-7 overflow-y-auto px-6 py-10">
      {/* 价值主张 */}
      <div className="flex flex-col items-center gap-4 text-center">
        <span className="grid size-14 place-items-center rounded-2xl bg-brand bg-linear-to-br from-[#a6b0ff] via-brand to-[#4f59df] text-white shadow-lg shadow-brand/25">
          <TerminalIcon className="size-7" strokeWidth={2} />
        </span>

        <div className="space-y-2">
          <h2 className="text-[22px] leading-tight font-semibold tracking-tight">
            把编码任务交给 Codex
          </h2>
          <p className="mx-auto max-w-lg text-[13px] leading-relaxed text-muted">
            接入你自己的模型，让它读取本地仓库、修改文件、执行命令；对话实时流式返回，改动逐条留痕。
          </p>
        </div>

        <ul className="flex flex-wrap items-center justify-center gap-1.5">
          {HIGHLIGHTS.map((item) => (
            <li
              key={item}
              className="rounded-full border border-line bg-panel px-2.5 py-1 text-[11px] text-muted"
            >
              {item}
            </li>
          ))}
        </ul>
      </div>

      {/* 未完成的准备工作，优先级高于下面的内容 */}
      {(needsSetup || showWorkspace) && (
        <div className="flex w-full max-w-2xl flex-col gap-2">
          {needsSetup && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex items-center gap-3 rounded-xl border border-brand/40 bg-brand/5 px-4 py-3 text-left transition hover:border-brand/60 hover:bg-brand/10"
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
              className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3 text-left transition hover:border-line2 hover:bg-panel2"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-panel2 text-brand">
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

      {/* 能力亮点 */}
      <ul className="grid w-full max-w-2xl grid-cols-1 gap-2 @xl:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, desc }) => (
          <li
            key={title}
            className="flex items-start gap-3 rounded-xl border border-line bg-panel p-3.5 transition hover:border-line2 hover:bg-panel2"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-panel2 text-brand">
              <Icon className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-[12.5px] font-medium text-fg">{title}</span>
              <span className="mt-1 block text-[11px] leading-relaxed text-dim">{desc}</span>
            </span>
          </li>
        ))}
      </ul>

      {/* 建议任务：点击即作为第一条消息真实发给模型 */}
      <ul className="grid w-full max-w-2xl grid-cols-1 gap-2 @lg:grid-cols-2">
        {SUGGESTIONS.map((item) => (
          <li key={item.title}>
            <button
              type="button"
              onClick={() => onRunTask(item.prompt)}
              className="group flex h-full w-full items-center gap-3 rounded-xl border border-line bg-panel px-3.5 py-3 text-left transition hover:border-brand/40 hover:bg-panel2"
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[12.5px] font-medium text-fg">{item.title}</span>
                  <span className="shrink-0 rounded-full border border-line px-1.5 py-px text-[10px] text-dim">
                    {item.tag}
                  </span>
                </span>
                <span className="mt-1 block truncate text-[11px] text-dim">{item.hint}</span>
              </span>
              <ChevronIcon className="size-3.5 shrink-0 -rotate-90 text-dim transition group-hover:text-brand" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
