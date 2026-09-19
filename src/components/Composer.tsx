import { useEffect, useRef, useState } from "react";
import { ClipIcon, SendIcon, StopIcon } from "./Icons";
import ModelPicker from "./ModelPicker";
import WorkspacePicker from "./WorkspacePicker";
import { PendingAttachments } from "./AttachmentList";
import { fileToAttachment, revokeAttachment } from "../utils";
import type { Attachment, SendPayload } from "../types";

type Props = {
  draft: string;
  onDraftChange: (value: string) => void;
  busy: boolean;
  models: string[];
  model: string;
  onModelChange: (model: string) => void;
  onSend: (payload: SendPayload) => void;
  onStop: () => void;
  onOpenSettings: () => void;
  workspace: string;
  onPickWorkspace: () => void;
  onClearWorkspace: () => void;
  /** Agent 工作模式：agent | plan | readonly */
  mode: string;
  onModeChange: (mode: string) => void;
};

/** 点击循环切换。真正的工具裁剪由后端 ReAct 循环完成，这里只负责选模式。 */
const MODES = [
  { value: "agent", label: "Agent", hint: "可以读写文件、执行命令，直到任务完成" },
  { value: "plan", label: "Plan", hint: "只调研并给出执行计划，不改动任何文件" },
  { value: "readonly", label: "ReadOnly", hint: "只能读取和搜索，不写文件、不执行命令" },
] as const;

const MAX_ATTACHMENTS = 5;
const MAX_ROWS_HEIGHT = 200;

export default function Composer({
  draft,
  onDraftChange,
  busy,
  models,
  model,
  onModelChange,
  onSend,
  onStop,
  onOpenSettings,
  workspace,
  onPickWorkspace,
  onClearWorkspace,
  mode,
  onModeChange,
}: Props) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);

  const activeMode = MODES.find((item) => item.value === mode) ?? MODES[0];

  const areaRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  // 输入框跟随内容高度
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_ROWS_HEIGHT)}px`;
  }, [draft]);

  useEffect(() => {
    areaRef.current?.focus();
  }, []);

  function addFiles(files: File[]) {
    if (files.length === 0) return;
    setAttachments((prev) => {
      const room = MAX_ATTACHMENTS - prev.length;
      if (room <= 0) return prev;
      return [...prev, ...files.slice(0, room).map(fileToAttachment)];
    });
  }

  function removeAttachment(id: string) {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) revokeAttachment(target);
      return prev.filter((item) => item.id !== id);
    });
  }

  function submit() {
    if (busy) return;
    if (!draft.trim() && attachments.length === 0) return;
    onSend({ text: draft, attachments });
    setAttachments([]);
  }

  return (
    <div className="px-6 pt-3 pb-4">
      <div className="mx-auto w-full max-w-3xl">
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(Array.from(event.currentTarget.files ?? []));
            // 允许重复选择同一个文件
            event.currentTarget.value = "";
          }}
        />

        <div
          onDragEnter={(event) => {
            event.preventDefault();
            dragDepth.current += 1;
            setDragging(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => {
            dragDepth.current -= 1;
            if (dragDepth.current <= 0) {
              dragDepth.current = 0;
              setDragging(false);
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            dragDepth.current = 0;
            setDragging(false);
            addFiles(Array.from(event.dataTransfer.files));
          }}
          className={`relative rounded-3xl p-1 transition ${
            dragging ? "bg-brand/10" : "bg-panel2"
          }`}
        >
          {dragging && (
            <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl border border-dashed border-brand/60 bg-bg/70">
              <span className="text-[12px] text-fg">松开鼠标即可添加文件</span>
            </div>
          )}

          {/* 上半部分：白色圆角输入区；灰色卡片底作为加厚的"边框" */}
          <div className="rounded-2xl bg-panel">
          <PendingAttachments items={attachments} onRemove={removeAttachment} />

          <textarea
            ref={areaRef}
            rows={1}
            value={draft}
            onChange={(event) => onDraftChange(event.currentTarget.value)}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files);
              if (files.length > 0) addFiles(files);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder="描述你想让 Codex 完成的任务…  可拖入文件，Enter 发送，Shift + Enter 换行"
            className="max-h-[240px] min-h-[76px] w-full resize-none bg-transparent px-3 py-3 text-[13.5px] leading-relaxed text-fg outline-none placeholder:text-dim"
          />

          <div className="flex items-center gap-2 px-2 pb-2 pt-1">
            <button
              type="button"
              title="添加文件（也可直接拖拽或粘贴）"
              onClick={() => inputRef.current?.click()}
              disabled={attachments.length >= MAX_ATTACHMENTS}
              className="grid size-7 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ClipIcon className="size-4" />
            </button>

            <button
              type="button"
              title={activeMode.hint}
              onClick={() => {
                const index = MODES.findIndex((item) => item.value === activeMode.value);
                onModeChange(MODES[(index + 1) % MODES.length].value);
              }}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-muted transition hover:bg-elev hover:text-fg"
            >
              <span className="size-1.5 rounded-full bg-brand" />
              {activeMode.label}
            </button>

            <div className="ml-auto">
              <ModelPicker
                models={models}
                value={model}
                onChange={onModelChange}
                placement="top"
                onOpenSettings={onOpenSettings}
              />
            </div>

            {busy ? (
              <button
                type="button"
                onClick={onStop}
                title="停止生成"
                className="grid size-7 place-items-center rounded-lg bg-elev text-muted transition hover:bg-line2 hover:text-fg"
              >
                <StopIcon className="size-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                title="发送"
                disabled={!draft.trim() && attachments.length === 0}
                className="grid size-7 place-items-center rounded-lg bg-fg text-bg transition enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:bg-elev disabled:text-dim"
              >
                <SendIcon className="size-4" />
              </button>
            )}
          </div>
          </div>

          {/* 下半部分：灰色背景上的工作目录选择 + 提示文字 */}
          <div className="flex min-w-0 items-center gap-2 px-3 py-2">
            <WorkspacePicker
              workspace={workspace}
              onPick={onPickWorkspace}
              onClear={onClearWorkspace}
            />
            <span className="ml-auto hidden truncate text-[11px] text-dim sm:block">
              附件最多 {MAX_ATTACHMENTS} 个 · Codex 可能会出错，请检查生成的代码与命令
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
