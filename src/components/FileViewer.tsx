import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  wsReadDocument,
  wsReadImage,
  wsWriteFile,
  type Document,
  type ImageResult,
} from "../lib/api";
import { formatBytes, isBrowserOpenable, isImageFile } from "../utils";
import CodeEditor from "./CodeEditor";
import { AlertIcon, GlobeIcon, LoaderIcon, SaveIcon } from "./Icons";

/** 图片走独立的读取通道，与文本文档互不干扰 */
type ImageState = {
  loading: boolean;
  error?: string;
  image?: ImageResult;
};

/**
 * 编辑器内部统一按 `\n` 处理。
 *
 * 这不是偷懒：CodeMirror 的 `doc.toString()` **恒定**以 `\n` 拼接行，
 * `EditorState.lineSeparator` 只影响 `state.lineBreak`（比如回车插入什么），
 * 对序列化毫无作用（已实测确认）。所以 CRLF 文件必须在这里转换来回，
 * 否则「改一行、保存」会把整个文件的行尾都改掉。
 */
function toEditorText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** 按文件原本的换行风格还原成落盘内容 */
function toFileText(text: string, eol: string): string {
  const lf = text.replace(/\r\n?/g, "\n");
  return eol === "crlf" ? lf.replace(/\n/g, "\r\n") : lf;
}

/**
 * 工作区文件的查看器。
 *
 * - 图片：后端读成 data URL 后直接 `<img>`
 * - 文本：CodeMirror 编辑器，可编辑并保存（二进制与超大文件退化成只读）
 */
const FileViewer = memo(function FileViewer({
  workspace,
  path,
  onOpenInBrowser,
  onDirtyChange,
}: {
  workspace: string;
  path: string;
  /** 把静态页交给内置浏览器渲染，传入时才显示对应按钮 */
  onOpenInBrowser?: (path: string) => void;
  /** 报告未保存状态，父级据此在关闭标签前拦一道 */
  onDirtyChange?: (path: string, dirty: boolean) => void;
}) {
  const image = isImageFile(path);

  const [imageState, setImageState] = useState<ImageState>({ loading: true });

  const [doc, setDoc] = useState<Document | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(true);
  /** 变化即重建编辑器：换文件、重新加载时用它丢掉旧的光标与撤销栈 */
  const [editorKey, setEditorKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedHint, setSavedHint] = useState<string | null>(null);

  /** 交给编辑器的初始文本（已归一化成 \n），只在重新加载时更新 */
  const [editorText, setEditorText] = useState("");
  /** 编辑器里的当前文本，只用于保存与脏判断，不回灌给编辑器 */
  const textRef = useRef("");
  /** 已落盘的内容，脏判断的基准，与编辑器同样按 \n 归一化 */
  const baselineRef = useRef("");

  // 卸载时也要汇报一次，否则重新打开同一文件会一直显示「未保存」
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;

  useEffect(() => {
    if (!image) return;
    let cancelled = false;
    setImageState({ loading: true });

    wsReadImage(workspace, path)
      .then((result) => {
        if (!cancelled) setImageState({ loading: false, image: result });
      })
      .catch((cause) => {
        if (!cancelled) setImageState({ loading: false, error: String(cause) });
      });

    return () => {
      cancelled = true;
    };
  }, [workspace, path, image]);

  useEffect(() => {
    if (image) return;
    let cancelled = false;
    setLoadingDoc(true);
    setDocError(null);
    setSaveError(null);
    setSavedHint(null);

    wsReadDocument(workspace, path)
      .then((result) => {
        if (cancelled) return;
        // 基准与编辑器都用归一化后的文本，否则 CRLF 文件一打开就显示「未保存」
        const text = toEditorText(result.content);
        baselineRef.current = text;
        textRef.current = text;
        setDirty(false);
        setDoc(result);
        setEditorText(text);
        setEditorKey((value) => value + 1);
        setLoadingDoc(false);
      })
      .catch((cause) => {
        if (cancelled) return;
        setDocError(String(cause));
        setLoadingDoc(false);
      });

    return () => {
      cancelled = true;
    };
  }, [workspace, path, image]);

  useEffect(() => {
    reportDirty.current?.(path, dirty);
  }, [dirty, path]);

  useEffect(() => {
    const report = reportDirty.current;
    return () => report?.(path, false);
  }, [path]);

  useEffect(() => {
    if (!savedHint) return;
    const timer = window.setTimeout(() => setSavedHint(null), 3000);
    return () => window.clearTimeout(timer);
  }, [savedHint]);

  // 逐字回调要保持稳定：它挂在编辑器内部，换函数不会重建编辑器，但频繁 setState 会
  const handleChange = useCallback((value: string) => {
    textRef.current = value;
    setDirty(value !== baselineRef.current);
  }, []);

  const save = useCallback(async () => {
    if (!doc?.editable || saving) return;
    const content = textRef.current;
    if (content === baselineRef.current) return;

    setSaving(true);
    setSaveError(null);
    try {
      // 按文件原本的换行风格写回，别把 CRLF 项目整篇改成 LF
      const change = await wsWriteFile(workspace, path, toFileText(content, doc.eol));
      baselineRef.current = content;
      setDirty(false);
      setSavedHint(`已保存 +${change.added} −${change.removed}`);
    } catch (cause) {
      setSaveError(String(cause));
    } finally {
      setSaving(false);
    }
  }, [doc, path, saving, workspace]);

  /* ---------- 图片 ---------- */

  if (image) {
    if (imageState.loading) {
      return (
        <div className="flex h-full items-center justify-center gap-2 text-[11.5px] text-dim">
          <LoaderIcon className="size-3.5 animate-spin" />
          正在读取…
        </div>
      );
    }

    if (imageState.error || !imageState.image) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
          <AlertIcon className="size-5 text-rose-400" />
          <p className="text-[11.5px] break-all text-rose-300/90">{imageState.error}</p>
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
            {imageState.image.mime} · {formatBytes(imageState.image.size)}
          </span>
        </div>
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
            src={imageState.image.dataUrl}
            alt={path}
            className="max-h-full max-w-full rounded-lg object-contain shadow-lg shadow-black/20"
          />
        </div>
      </div>
    );
  }

  /* ---------- 文本 ---------- */

  if (loadingDoc) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[11.5px] text-dim">
        <LoaderIcon className="size-3.5 animate-spin" />
        正在读取…
      </div>
    );
  }

  if (docError || !doc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <AlertIcon className="size-5 text-rose-400" />
        <p className="text-[11.5px] break-all text-rose-300/90">{docError}</p>
      </div>
    );
  }

  const status = saving
    ? "保存中…"
    : dirty
      ? "未保存"
      : (savedHint ?? "");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim" title={path}>
          {path}
        </span>

        <span
          className="shrink-0 rounded-sm bg-panel2 px-1.5 py-0.5 font-mono text-[9.5px] text-dim"
          title="文件的换行风格，保存时按原样写回"
        >
          {doc.eol === "crlf" ? "CRLF" : "LF"}
        </span>

        {status && (
          <span
            className={`shrink-0 font-mono text-[10px] ${
              saving ? "text-dim" : dirty ? "text-brand" : "text-emerald-400"
            }`}
          >
            {status}
          </span>
        )}

        {doc.editable && (
          <button
            type="button"
            onClick={save}
            disabled={!dirty || saving}
            title="保存 (Ctrl/Cmd + S)"
            aria-label="保存"
            className="grid size-6 shrink-0 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg disabled:opacity-35 disabled:hover:bg-transparent"
          >
            {saving ? (
              <LoaderIcon className="size-3.5 animate-spin" />
            ) : (
              <SaveIcon className="size-3.5" />
            )}
          </button>
        )}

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

      {!doc.editable && (
        <p className="shrink-0 border-b border-line bg-panel2 px-3 py-1.5 text-[10.5px] leading-relaxed text-dim">
          {doc.reason}
        </p>
      )}

      {saveError && (
        <p className="shrink-0 border-b border-line px-3 py-1.5 text-[10.5px] leading-relaxed break-all text-rose-400">
          保存失败：{saveError}
        </p>
      )}

      <div className="min-h-0 flex-1">
        <CodeEditor
          key={editorKey}
          path={path}
          initialValue={editorText}
          readOnly={!doc.editable}
          onChange={handleChange}
          onSave={save}
        />
      </div>
    </div>
  );
});

export default FileViewer;
