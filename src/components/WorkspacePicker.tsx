import { FolderIcon, XIcon } from "./Icons";

type Props = {
  workspace: string;
  onPick: () => void;
  onClear: () => void;
};

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** 输入框下方的工作空间选择器 */
export default function WorkspacePicker({ workspace, onPick, onClear }: Props) {
  if (!workspace) {
    return (
      <button
        type="button"
        onClick={onPick}
        title="选择一个本地目录作为工作空间，之后我才能读写文件"
        className="flex items-center gap-1.5 rounded-lg border border-dashed border-line2 px-2.5 py-1 text-[11.5px] text-muted transition hover:border-brand/60 hover:text-fg"
      >
        <FolderIcon className="size-3.5" />
        选择工作空间
      </button>
    );
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5 rounded-lg border border-line bg-panel2 py-1 pr-1 pl-2 text-[11.5px]">
      <FolderIcon className="size-3.5 shrink-0 text-brand" />
      <button
        type="button"
        onClick={onPick}
        title={`点击更换工作空间\n${workspace}`}
        className="max-w-[160px] shrink-0 truncate text-fg/90 transition hover:text-fg"
      >
        {baseName(workspace)}
      </button>
      <span className="hidden min-w-0 truncate font-mono text-[10px] text-dim md:inline">{workspace}</span>
      <button
        type="button"
        onClick={onClear}
        title="移除工作空间"
        className="grid size-4 shrink-0 place-items-center rounded-full text-dim transition hover:bg-line2 hover:text-fg"
      >
        <XIcon className="size-2.5" />
      </button>
    </span>
  );
}
