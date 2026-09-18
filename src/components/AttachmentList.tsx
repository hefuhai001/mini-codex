import { FileIcon, ImageIcon, XIcon } from "./Icons";
import { formatBytes } from "../utils";
import type { Attachment } from "../types";

/** 输入框上方的待发送附件，可逐个移除 */
export function PendingAttachments({
  items,
  onRemove,
}: {
  items: Attachment[];
  onRemove: (id: string) => void;
}) {
  if (items.length === 0) return null;

  return (
    <ul className="flex flex-wrap gap-2 px-1 pb-2">
      {items.map((item) => (
        <li
          key={item.id}
          className="group/att relative flex items-center gap-2 rounded-lg border border-line bg-elev py-1 pr-6 pl-1.5"
        >
          {item.kind === "image" && item.preview ? (
            <img
              src={item.preview}
              alt={item.name}
              className="size-7 rounded-md object-cover"
            />
          ) : (
            <span className="grid size-7 place-items-center rounded-md bg-panel2 text-dim">
              <FileIcon className="size-3.5" />
            </span>
          )}
          <span className="min-w-0 max-w-[150px]">
            <span className="block truncate text-[11.5px] text-fg/90">{item.name}</span>
            <span className="block font-mono text-[10px] text-dim">{formatBytes(item.size)}</span>
          </span>
          <button
            type="button"
            onClick={() => onRemove(item.id)}
            title="移除"
            className="absolute top-1/2 right-1 grid size-4 -translate-y-1/2 place-items-center rounded-full bg-panel2 text-dim transition hover:bg-line2 hover:text-fg"
          >
            <XIcon className="size-2.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 消息气泡里的附件：图片走缩略图，其它走文件行 */
export function MessageAttachments({ items }: { items: Attachment[] }) {
  const images = items.filter((item) => item.kind === "image" && item.preview);
  const files = items.filter((item) => item.kind !== "image" || !item.preview);

  return (
    <div className="mb-2 space-y-2">
      {images.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {images.map((item) => (
            <img
              key={item.id}
              src={item.preview}
              alt={item.name}
              title={item.name}
              className="h-24 w-auto max-w-[180px] rounded-lg border border-line object-cover"
            />
          ))}
        </div>
      )}

      {files.map((item) => (
        <div
          key={item.id}
          className="flex items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-1.5"
        >
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-elev text-dim">
            {item.kind === "image" ? (
              <ImageIcon className="size-3.5" />
            ) : (
              <FileIcon className="size-3.5" />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-fg/85">{item.name}</span>
          <span className="shrink-0 font-mono text-[10px] text-dim">{formatBytes(item.size)}</span>
        </div>
      ))}
    </div>
  );
}
