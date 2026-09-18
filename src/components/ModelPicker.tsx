import { useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronIcon, GearIcon } from "./Icons";

type Props = {
  models: string[];
  value: string;
  onChange: (model: string) => void;
  /** 面板展开方向：输入框内的选择器向上弹，顶栏的向下弹 */
  placement?: "top" | "bottom";
  /** 还没有配置厂商时，引导用户去设置 */
  onOpenSettings: () => void;
};

export default function ModelPicker({
  models,
  value,
  onChange,
  placement = "bottom",
  onOpenSettings,
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const configured = models.length > 0;

  // 点击外部 / Esc 关闭
  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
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
      <button
        type="button"
        onClick={() => (configured ? setOpen((v) => !v) : onOpenSettings())}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={configured ? "切换模型" : "还没有配置模型厂商"}
        className={`flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] transition ${
          open ? "bg-elev text-fg" : "text-muted hover:bg-elev hover:text-fg"
        }`}
      >
        <span
          className={`size-1.5 shrink-0 rounded-full ${configured ? "bg-brand" : "bg-dim"}`}
        />
        <span className="max-w-[150px] truncate">{value || "未配置模型"}</span>
        {configured ? (
          <ChevronIcon className="size-3 shrink-0" />
        ) : (
          <GearIcon className="size-3 shrink-0" />
        )}
      </button>

      {open && configured && (
        <div
          role="listbox"
          className={`absolute right-0 z-30 max-h-[320px] w-[250px] overflow-y-auto rounded-xl border border-line bg-elev p-1 shadow-2xl shadow-black/50 ${
            placement === "top" ? "bottom-full mb-2" : "top-full mt-2"
          }`}
        >
          <p className="px-2.5 pt-1.5 pb-2 text-[11px] tracking-wider text-dim uppercase">
            可用模型
          </p>
          {models.map((model) => {
            const selected = model === value;
            return (
              <button
                key={model}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(model);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  selected ? "bg-panel2" : "hover:bg-panel2"
                }`}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
                  {model}
                </span>
                {selected && <CheckIcon className="size-3.5 shrink-0 text-brand" />}
              </button>
            );
          })}

          <div className="mt-1 border-t border-line pt-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-muted transition hover:bg-panel2 hover:text-fg"
            >
              <GearIcon className="size-3.5" />
              管理模型与厂商
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
