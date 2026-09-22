import { memo, useEffect, useMemo, useState } from "react";
import { wsReadFile, wsReadImage, type ImageResult } from "../lib/api";
import { highlightCode, languageFromPath } from "../lib/highlight";
import { formatBytes, isBrowserOpenable, isImageFile } from "../utils";
import { AlertIcon, GlobeIcon, LoaderIcon } from "./Icons";

type State = {
  loading: boolean;
  error?: string;
  content?: string;
  /** 图片预览的结果，与 content 二选一 */
  image?: ImageResult;
  totalLines?: number;
  truncated?: boolean;
  binary?: boolean;
};

/** 只读预览工作区里的一个文件：文本走语法高亮，图片走 <img> */
const FileViewer = memo(function FileViewer({
  workspace,
  path,
  onOpenInBrowser,
}: {
  workspace: string;
  path: string;
  /** 把静态页交给内置浏览器渲染，传入时才显示对应按钮 */
  onOpenInBrowser?: (path: string) => void;
}) {
  const [state, setState] = useState<State>({ loading: true });
  const image = isImageFile(path);

  // 图片走二进制通道
  useEffect(() => {
    if (!image) return;
    let cancelled = false;
    setState({ loading: true });

    wsReadImage(workspace, path)
      .then((result) => {
        if (!cancelled) setState({ loading: false, image: result });
      })
      .catch((cause) => {
        if (!cancelled) setState({ loading: false, error: String(cause) });
      });

    return () => {
      cancelled = true;
    };
  }, [workspace, path, image]);

  // 其余文件走文本通道
  useEffect(() => {
    if (image) return;
    let cancelled = false;
    setState({ loading: true });

    wsReadFile(workspace, path, 0, 1500)
      .then((result) => {
        if (cancelled) return;
        setState({
          loading: false,
          content: result.content,
          totalLines: result.totalLines,
          truncated: result.truncated,
          binary: result.binary,
        });
      })
      .catch((cause) => {
        if (!cancelled) setState({ loading: false, error: String(cause) });
      });

    return () => {
      cancelled = true;
    };
  }, [workspace, path, image]);

  const html = useMemo(
    () => (!image && state.content ? highlightCode(state.content, languageFromPath(path)) : null),
    [image, state.content, path],
  );

  if (state.loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[11.5px] text-dim">
        <LoaderIcon className="size-3.5 animate-spin" />
        正在读取…
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <AlertIcon className="size-5 text-rose-400" />
        <p className="text-[11.5px] break-all text-rose-300/90">{state.error}</p>
      </div>
    );
  }

  const meta = state.image
    ? `${state.image.mime} · ${formatBytes(state.image.size)}`
    : state.binary
      ? "二进制"
      : `${state.totalLines} 行${state.truncated ? "（已截断）" : ""}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim" title={path}>
          {path}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-dim">{meta}</span>
        {onOpenInBrowser && isBrowserOpenable(path) && (
          <button
            type="button"
            onClick={() => onOpenInBrowser(path)}
            title="在内置浏览器中打开"
            aria-label="在内置浏览器中打开"
            className="grid size-6 shrink-0 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
          >
            <GlobeIcon className="size-3.5" />
          </button>
        )}
      </div>

      {state.image ? (
        <div
          className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4"
          // 棋盘格底：透明背景的 PNG 也能看清边界
          style={{
            backgroundImage:
              "conic-gradient(#0000 0 25%, var(--color-elev) 0 50%, #0000 0 75%, var(--color-elev) 0)",
            backgroundSize: "16px 16px",
          }}
        >
          <img
            src={state.image.dataUrl}
            alt={path}
            className="max-h-full max-w-full rounded-lg object-contain shadow-lg shadow-black/20"
          />
        </div>
      ) : state.binary ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-8 text-center text-[11.5px] text-dim">
          这是二进制文件，无法以文本方式预览
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <pre className="px-3 py-2.5 font-mono text-[11px] leading-[1.7]">
            {html ? (
              <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <code className="text-fg/85">{state.content}</code>
            )}
          </pre>
        </div>
      )}
    </div>
  );
});

export default FileViewer;
