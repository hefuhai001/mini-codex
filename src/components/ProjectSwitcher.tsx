import { useEffect, useRef, useState } from "react";
import { ChevronIcon, FolderIcon, PencilIcon, PlusIcon, TrashIcon } from "./Icons";
import type { Project } from "../types";

type Props = {
  projects: Project[];
  /** 当前激活的项目 id（目录路径），空表示默认项目 */
  activeProjectId: string;
  onSwitch: (id: string) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void;
};

/**
 * 侧栏顶部的项目切换器：下拉列出所有工作目录，
 * 支持切换 / 添加 / 移除 / 重命名。移除项目不会删除它名下的对话，
 * 重新添加同一目录即可找回。
 */
export default function ProjectSwitcher({
  projects,
  activeProjectId,
  onSwitch,
  onAdd,
  onRemove,
  onRename,
}: Props) {
  const [open, setOpen] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  const active = projects.find((p) => p.id === activeProjectId) ?? null;
  const activeName = active?.name ?? "默认项目";

  // 点击面板其它位置时收起下拉
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function startRename(project: Project) {
    setEditingId(project.id);
    setEditingValue(project.name);
  }

  function commitRename() {
    if (editingId) {
      const next = editingValue.trim();
      if (next) onRename(editingId, next);
    }
    setEditingId(null);
  }

  return (
    <div ref={rootRef} className="relative px-2 pb-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={active?.path || "未选择工作目录"}
        className="flex w-full items-center gap-2 rounded-lg border border-line bg-panel2 px-2.5 py-1.5 text-left transition hover:border-line2"
      >
        <FolderIcon className="size-3.5 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] text-fg">{activeName}</span>
        </span>
        <ChevronIcon
          className={`size-3.5 shrink-0 text-dim transition ${open ? "" : "-rotate-90"}`}
        />
      </button>

      {open && (
        <div className="absolute inset-x-2 top-full z-30 rounded-xl border border-line bg-panel2 py-1 shadow-lg shadow-black/20">
          {/* 默认项目：承载未选择目录的对话 */}
          <MenuItem
            icon={<ChatDotIcon active={activeProjectId === ""} />}
            label="默认项目"
            desc="不归属任何目录的对话"
            active={activeProjectId === ""}
            onClick={() => {
              onSwitch("");
              setOpen(false);
            }}
          />

          {projects.map((project) =>
            editingId === project.id ? (
              <div key={project.id} className="px-2 py-1">
                <input
                  autoFocus
                  value={editingValue}
                  onChange={(event) => setEditingValue(event.currentTarget.value)}
                  onBlur={commitRename}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitRename();
                    if (event.key === "Escape") setEditingId(null);
                  }}
                  className="w-full rounded-md border border-line2 bg-panel px-2 py-1.5 text-[12.5px] text-fg outline-none"
                />
              </div>
            ) : confirmRemoveId === project.id ? (
              <div key={project.id} className="px-2 py-1">
                <div className="rounded-lg border border-line bg-panel px-2.5 py-2">
                  <p className="text-[12px] text-fg">移除项目「{project.name}」？</p>
                  <p className="mt-0.5 text-[10.5px] leading-relaxed text-dim">
                    名下的对话会保留，重新添加该目录即可找回。
                  </p>
                  <div className="mt-2 flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onRemove(project.id);
                        setConfirmRemoveId(null);
                        setOpen(false);
                      }}
                      className="flex-1 rounded-md bg-rose-500/90 px-2 py-1 text-[11.5px] text-white transition hover:bg-rose-500"
                    >
                      移除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveId(null)}
                      className="flex-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-muted transition hover:text-fg"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <MenuItem
                key={project.id}
                icon={<FolderIcon className="size-3.5 shrink-0 text-brand" />}
                label={project.name}
                desc={project.path}
                active={project.id === activeProjectId}
                onClick={() => {
                  onSwitch(project.id);
                  setOpen(false);
                }}
                actions={
                  <>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        startRename(project);
                      }}
                      title="重命名"
                      className="grid size-5 place-items-center rounded-md text-dim transition hover:bg-panel2 hover:text-fg"
                    >
                      <PencilIcon className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setConfirmRemoveId(project.id);
                      }}
                      title="移除项目"
                      className="grid size-5 place-items-center rounded-md text-dim transition hover:bg-panel2 hover:text-rose-400"
                    >
                      <TrashIcon className="size-3" />
                    </button>
                  </>
                }
              />
            ),
          )}

          <div className="mt-1 border-t border-line pt-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onAdd();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px] text-muted transition hover:bg-elev hover:text-fg"
            >
              <PlusIcon className="size-3.5" />
              添加项目目录…
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  desc,
  active,
  onClick,
  actions,
}: {
  icon: React.ReactNode;
  label: string;
  desc: string;
  active: boolean;
  onClick: () => void;
  actions?: React.ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      className={`group flex cursor-pointer items-center gap-2.5 px-3 py-2 transition ${
        active ? "bg-elev" : "hover:bg-elev"
      }`}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-fg">{label}</span>
        {desc && (
          <span className="block truncate font-mono text-[10px] text-dim">{desc}</span>
        )}
      </span>
      {actions && (
        <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
          {actions}
        </span>
      )}
      {active && !actions && (
        <span className="size-1.5 shrink-0 rounded-full bg-brand group-hover:hidden" />
      )}
    </div>
  );
}

/** 默认项目的圆点标识（没有目录可画） */
function ChatDotIcon({ active }: { active: boolean }) {
  return (
    <span
      className={`grid size-3.5 shrink-0 place-items-center rounded-full border ${
        active ? "border-brand" : "border-line2"
      }`}
    >
      <span className={`size-1.5 rounded-full ${active ? "bg-brand" : "bg-line2"}`} />
    </span>
  );
}
