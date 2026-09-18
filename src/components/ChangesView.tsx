import { memo, useEffect, useMemo, useState } from "react";
import { DiffIcon } from "./Icons";
import type { FileChange } from "../types";

function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "text-dim";
  if (line.startsWith("@@")) return "text-brand";
  if (line.startsWith("+")) return "bg-emerald-500/10 text-emerald-300";
  if (line.startsWith("-")) return "bg-rose-500/10 text-rose-300/80";
  return "text-muted";
}

/** 本次任务产生的文件改动列表 + 逐行差异 */
const ChangesView = memo(function ChangesView({ changes }: { changes: FileChange[] }) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  // 同一个文件可能被改多次，只保留最后一次；列表按改动顺序倒序
  const files = useMemo(() => {
    const latestByPath = new Map<string, FileChange>();
    for (const change of changes) latestByPath.set(change.path, change);
    return [...latestByPath.values()].reverse();
  }, [changes]);

  const current = files.find((f) => f.path === selectedPath) ?? files[0] ?? null;

  // 选中的文件从列表里消失时回落到第一个
  useEffect(() => {
    if (selectedPath && !files.some((f) => f.path === selectedPath)) {
      setSelectedPath(null);
    }
  }, [files, selectedPath]);

  const totalAdded = files.reduce((sum, f) => sum + f.added, 0);
  const totalRemoved = files.reduce((sum, f) => sum + f.removed, 0);

  if (files.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <DiffIcon className="size-5 text-dim" />
        <p className="text-[12px] text-muted">本次任务还没有文件改动</p>
        <p className="text-[11px] leading-relaxed text-dim">
          选择一个工作空间后，Codex 写文件或改文件时，这里会实时列出逐行差异。
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="font-mono text-[10px] text-dim">
          {files.length} 个文件
        </span>
        <span className="ml-auto font-mono text-[10px] text-emerald-400">+{totalAdded}</span>
        <span className="font-mono text-[10px] text-rose-400/80">-{totalRemoved}</span>
      </div>

      <ul className="max-h-[40%] shrink-0 overflow-y-auto border-b border-line p-2">
        {files.map((file) => {
          const active = file.path === current?.path;
          return (
            <li key={file.path}>
              <button
                type="button"
                onClick={() => setSelectedPath(file.path)}
                title={file.path}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                  active ? "bg-elev" : "hover:bg-panel2"
                }`}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-fg/85">
                  {file.path}
                </span>
                {file.kind === "create" && (
                  <span className="shrink-0 rounded-sm border border-line px-1 text-[9.5px] text-dim">
                    新建
                  </span>
                )}
                <span className="shrink-0 font-mono text-[10px] text-emerald-400">+{file.added}</span>
                <span className="shrink-0 font-mono text-[10px] text-rose-400/80">-{file.removed}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="min-h-0 flex-1 overflow-auto">
        {current && (
          <pre className="font-mono text-[11px] leading-[1.7]">
            <code>
              {current.diff
                .replace(/\n$/, "")
                .split("\n")
                .map((line, index) => (
                  <span
                    key={`${index}-${line.slice(0, 12)}`}
                    className={`block whitespace-pre px-2 ${lineClass(line)}`}
                  >
                    {line || " "}
                  </span>
                ))}
            </code>
          </pre>
        )}
      </div>
    </div>
  );
});

export default ChangesView;
