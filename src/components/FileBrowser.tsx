import { memo, useEffect, useState } from "react";
import { wsListDir, type DirEntry } from "../lib/api";
import { ChevronIcon, FileIcon, FolderIcon, GlobeIcon, LoaderIcon, RefreshIcon } from "./Icons";
import { formatBytes, isBrowserOpenable } from "../utils";

type TreeProps = {
  workspace: string;
  entry: DirEntry;
  depth: number;
  onOpenFile: (path: string) => void;
  activePath?: string;
  onOpenInBrowser?: (path: string) => void;
};

function TreeNode({
  workspace,
  entry,
  depth,
  onOpenFile,
  activePath,
  onOpenInBrowser,
}: TreeProps) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<DirEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDir = entry.kind === "dir";
  const active = !isDir && entry.path === activePath;
  // HTML 之类的静态页可以直接丢给内置浏览器渲染
  const browserOpenable = !isDir && isBrowserOpenable(entry.name) && Boolean(onOpenInBrowser);

  async function toggle() {
    if (!isDir) return;
    const next = !open;
    setOpen(next);

    // 目录内容懒加载，展开过一次就缓存住
    if (next && children === null && !loading) {
      setLoading(true);
      try {
        setChildren(await wsListDir(workspace, entry.path));
        setError(null);
      } catch (cause) {
        setError(String(cause));
      } finally {
        setLoading(false);
      }
    }
  }

  return (
    <li>
      {/* 行本身是按钮，「在浏览器中打开」是它的兄弟节点：按钮不能嵌套按钮 */}
      <div
        className={`group flex w-full items-center rounded-lg pr-1 transition ${
          active ? "bg-elev" : "hover:bg-panel2"
        }`}
      >
        <button
          type="button"
          onClick={() => (isDir ? void toggle() : onOpenFile(entry.path))}
          title={entry.path}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1 pr-1 text-left transition ${
            active ? "text-fg" : "text-fg/80 group-hover:text-fg"
          }`}
        >
          {isDir ? (
            <ChevronIcon
              className={`size-3 shrink-0 text-dim transition ${open ? "" : "-rotate-90"}`}
            />
          ) : (
            <span className="size-3 shrink-0" />
          )}

          {isDir ? (
            <FolderIcon className="size-3.5 shrink-0 text-brand/80" />
          ) : (
            <FileIcon className="size-3.5 shrink-0 text-dim" />
          )}

          <span className="min-w-0 flex-1 truncate text-[11.5px]">{entry.name}</span>

          {!isDir && (
            <span className="shrink-0 font-mono text-[9.5px] text-dim">
              {formatBytes(entry.size)}
            </span>
          )}
          {isDir && loading && <LoaderIcon className="size-3 shrink-0 animate-spin text-dim" />}
        </button>

        {browserOpenable && (
          <button
            type="button"
            onClick={() => onOpenInBrowser?.(entry.path)}
            title="在内置浏览器中打开"
            aria-label={`在内置浏览器中打开 ${entry.name}`}
            className="grid size-5 shrink-0 place-items-center rounded-md text-dim transition hover:bg-line2 hover:text-fg"
          >
            <GlobeIcon className="size-3.5" />
          </button>
        )}
      </div>

      {open && error && (
        <p
          style={{ paddingLeft: `${20 + depth * 12}px` }}
          className="py-1 text-[10.5px] text-rose-400"
        >
          {error}
        </p>
      )}

      {open && children && children.length > 0 && (
        <ul>
          {children.map((child) => (
            <TreeNode
              key={child.path}
              workspace={workspace}
              entry={child}
              depth={depth + 1}
              onOpenFile={onOpenFile}
              activePath={activePath}
              onOpenInBrowser={onOpenInBrowser}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

type Props = {
  workspace: string;
  onOpenFile: (path: string) => void;
  activePath?: string;
  /** 把工作区内的 HTML 之类文件交给内置浏览器打开 */
  onOpenInBrowser?: (path: string) => void;
};

const FileBrowser = memo(function FileBrowser({
  workspace,
  onOpenFile,
  activePath,
  onOpenInBrowser,
}: Props) {
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    setLoading(true);
    wsListDir(workspace)
      .then((list) => {
        if (!cancelled) {
          setEntries(list);
          setError(null);
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, reloadKey]);

  if (!workspace) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <FolderIcon className="size-5 text-dim" />
        <p className="text-[12px] text-muted">还没有选择工作空间</p>
        <p className="text-[11px] text-dim">在下方输入框底部选择目录后即可浏览文件</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim" title={workspace}>
          {workspace}
        </span>
        <button
          type="button"
          onClick={() => {
            setEntries(null);
            setReloadKey((v) => v + 1);
          }}
          title="刷新"
          className="grid size-6 shrink-0 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
        >
          <RefreshIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-1.5">
        {error && <p className="px-2 py-1 text-[11px] text-rose-400">{error}</p>}
        {!error && entries && entries.length === 0 && (
          <p className="px-2 py-1 text-[11px] text-dim">目录是空的</p>
        )}
        {!error && entries && (
          <ul>
            {entries.map((entry) => (
              <TreeNode
                key={entry.path}
                workspace={workspace}
                entry={entry}
                depth={0}
                onOpenFile={onOpenFile}
                activePath={activePath}
                onOpenInBrowser={onOpenInBrowser}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
});

export default FileBrowser;
