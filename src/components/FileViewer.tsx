import { memo, useEffect, useMemo, useState } from "react";
import { wsReadFile } from "../lib/api";
import { highlightCode, languageFromPath } from "../lib/highlight";
import { isBrowserOpenable } from "../utils";
import { AlertIcon, GlobeIcon, LoaderIcon } from "./Icons";

type State = {
  loading: boolean;
  error?: string;
  content?: string;
  totalLines?: number;
  truncated?: boolean;
  binary?: boolean;
};

/** 只读预览工作区里的一个文件 */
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

  useEffect(() => {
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
  }, [workspace, path]);

  const html = useMemo(
    () => (state.content ? highlightCode(state.content, languageFromPath(path)) : null),
    [state.content, path],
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

  if (state.binary) {
    return (
      <div className="flex h-full items-center justify-center px-8 text-center text-[11.5px] text-dim">
        这是二进制文件，无法以文本方式预览
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim" title={path}>
          {path}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-dim">
          {state.totalLines} 行
          {state.truncated && "（已截断）"}
        </span>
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

      <div className="min-h-0 flex-1 overflow-auto">
        <pre className="px-3 py-2.5 font-mono text-[11px] leading-[1.7]">
          {html ? (
            <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <code className="text-fg/85">{state.content}</code>
          )}
        </pre>
      </div>
    </div>
  );
});

export default FileViewer;
