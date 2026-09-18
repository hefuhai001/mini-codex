import { useEffect, useRef, useState } from "react";
import { CloudIcon, ExternalIcon, GearIcon, InfoIcon, TrashIcon, UserIcon } from "./Icons";
import { isDesktop } from "../lib/api";

type Props = {
  providerName: string;
  modelName: string;
  onOpenSettings: () => void;
  onOpenConfigFile: () => void;
  onClearConversations: () => void;
};

export default function AccountMenu({
  providerName,
  modelName,
  onOpenSettings,
  onOpenConfigFile,
  onClearConversations,
}: Props) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setConfirming(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        setConfirming(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      {open && (
        <div className="absolute bottom-full left-0 z-40 mb-2 w-[248px] overflow-hidden rounded-xl border border-line bg-elev p-1 shadow-2xl shadow-black/50">
          {confirming ? (
            <div className="px-2.5 py-2">
              <p className="text-[12.5px] text-fg">清空所有对话？</p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-dim">
                本地保存的聊天记录会被删除，无法恢复。工作空间里的文件不受影响。
              </p>
              <div className="mt-2.5 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onClearConversations();
                    setConfirming(false);
                    setOpen(false);
                  }}
                  className="flex-1 rounded-md bg-rose-500/90 px-2 py-1 text-[11.5px] text-white transition hover:bg-rose-500"
                >
                  确认清空
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="flex-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-muted transition hover:text-fg"
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="px-2.5 py-2">
                <p className="text-[12.5px] text-fg">xiaohe</p>
                <p className="mt-0.5 truncate text-[10.5px] text-dim">
                  {providerName ? `${providerName} · ${modelName || "未选模型"}` : "尚未配置模型厂商"}
                </p>
              </div>

              <div className="my-1 h-px bg-line" />

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-fg/85 transition hover:bg-panel2 hover:text-fg"
              >
                <GearIcon className="size-3.5 text-dim" />
                模型设置
                <span className="ml-auto font-mono text-[10px] text-dim">⌘,</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenConfigFile();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-fg/85 transition hover:bg-panel2 hover:text-fg"
              >
                <ExternalIcon className="size-3.5 text-dim" />
                打开数据目录
              </button>

              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-fg/85 transition hover:bg-panel2 hover:text-rose-400"
              >
                <TrashIcon className="size-3.5 text-dim" />
                清空所有对话
              </button>

              <div className="my-1 h-px bg-line" />

              <button
                type="button"
                onClick={() => setOpen(false)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-fg/85 transition hover:bg-panel2 hover:text-fg"
              >
                <InfoIcon className="size-3.5 text-dim" />
                关于 Codex
              </button>

              {!isDesktop() && (
                <p className="px-2.5 pt-1 pb-1.5 text-[10.5px] leading-relaxed text-dim">
                  当前是浏览器预览模式，设置与聊天记录存在 localStorage，工具类功能不可用。
                </p>
              )}
            </>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
          open ? "bg-elev" : "hover:bg-elev"
        }`}
      >
        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-line bg-elev text-muted">
          <UserIcon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] text-fg">xiaohe</span>
          <span className="flex items-center gap-1 truncate text-[10px] text-dim">
            <CloudIcon className="size-2.5 shrink-0" />
            {providerName || "未配置厂商"}
          </span>
        </span>
      </button>
    </div>
  );
}
