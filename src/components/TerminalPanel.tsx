import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { wsRunCommand, wsShellLabel, type CommandResult } from "../lib/api";
import { LoaderIcon, TerminalIcon, XIcon } from "./Icons";

type Entry = {
  id: string;
  command: string;
  running: boolean;
  result?: CommandResult;
  error?: string;
};

/** 保留的输出条数上限，避免长时间使用后内存一直涨 */
const MAX_ENTRIES = 100;

function promptFor(shell: string): string {
  if (shell === "cmd") return ">";
  if (shell === "sh") return "$";
  return "PS>";
}

const TerminalPanel = memo(function TerminalPanel({
  workspace,
  shell,
}: {
  workspace: string;
  shell: string;
}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [value, setValue] = useState("");
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [shellLabel, setShellLabel] = useState("Shell");

  const scrollRef = useRef<HTMLDivElement>(null);
  /** 终端容器：点击聚焦后直接在上面接键盘，不再依赖隐藏输入框 */
  const termRef = useRef<HTMLDivElement>(null);

  const dirName = workspace ? (workspace.split(/[\\/]/).filter(Boolean).pop() ?? workspace) : "";
  const prompt = promptFor(shell === "auto" ? "powershell" : shell);

  const focusInput = useCallback(() => {
    termRef.current?.focus();
  }, []);

  // 后端决定实际用哪个 shell（auto 要看平台）
  useEffect(() => {
    let cancelled = false;
    wsShellLabel(shell)
      .then((label) => {
        if (!cancelled) setShellLabel(label);
      })
      .catch(() => {
        if (!cancelled) setShellLabel(shell === "cmd" ? "cmd" : "PowerShell");
      });
    return () => {
      cancelled = true;
    };
  }, [shell]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, value]);

  // 切换工作空间后把焦点交回输入
  useEffect(() => {
    focusInput();
  }, [workspace, focusInput]);

  // 命令执行结束后（渲染完成、输入框恢复可用后）再聚焦，不能在 finally 里同步调，
  // 那时 disabled 还没解除，focus 会被浏览器忽略
  useEffect(() => {
    if (!running) focusInput();
  }, [running, focusInput]);

  async function run() {
    const command = value.trim();
    if (!command || running || !workspace) return;

    // 清屏命令本地处理，不发给后端
    if (command === "clear" || command === "cls") {
      setEntries([]);
      setValue("");
      return;
    }

    const id = `cmd-${Date.now()}`;
    setValue("");
    setHistoryIndex(-1);
    setHistory((prev) => (prev[prev.length - 1] === command ? prev : [...prev, command]));
    setRunning(true);
    setEntries((prev) => [...prev, { id, command, running: true }].slice(-MAX_ENTRIES));

    try {
      const result = await wsRunCommand(workspace, command, undefined, undefined, shell);
      setEntries((prev) =>
        prev.map((entry) => (entry.id === id ? { ...entry, running: false, result } : entry)),
      );
    } catch (cause) {
      setEntries((prev) =>
        prev.map((entry) => (entry.id === id ? { ...entry, running: false, error: String(cause) } : entry)),
      );
    } finally {
      setRunning(false);
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (running) return;
      // 空命令也换行：像真实终端一样输出一个新的空提示符行
      if (!value.trim()) {
        setEntries((prev) =>
          [...prev, { id: `cmd-${Date.now()}`, command: "", running: false }].slice(-MAX_ENTRIES),
        );
        setValue("");
        return;
      }
      void run();
      return;
    }

    // Ctrl+L 清屏，和真实终端一致
    if (event.key.toLowerCase() === "l" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setEntries([]);
      return;
    }

    if (running) return;

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (history.length === 0) return;
      const next = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setValue(history[next]);
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (historyIndex < 0) return;
      const next = historyIndex + 1;
      if (next >= history.length) {
        setHistoryIndex(-1);
        setValue("");
        return;
      }
      setHistoryIndex(next);
      setValue(history[next]);
      return;
    }

    if (event.key === "Backspace") {
      event.preventDefault();
      setValue((prev) => prev.slice(0, -1));
      return;
    }

    // 修饰键组合（复制、刷新等）交给浏览器默认行为
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    // 单字符按键直接拼进命令行；粘贴由 onPaste 处理
    if (event.key.length === 1) {
      event.preventDefault();
      setValue((prev) => prev + event.key);
    }
  }

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>) {
    if (running) return;
    event.preventDefault();
    const text = event.clipboardData.getData("text").replace(/\r?\n/g, " ");
    if (text) setValue((prev) => prev + text);
  }

  if (!workspace) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <TerminalIcon className="size-5 text-dim" />
        <p className="text-[12px] text-muted">还没有选择工作空间</p>
        <p className="text-[11px] text-dim">命令需要一个工作目录来执行</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mx-2 mt-2 flex shrink-0 items-center gap-2 rounded-lg bg-panel2 px-3 py-2">
        <span className="shrink-0 rounded-sm bg-elev px-1.5 py-0.5 font-mono text-[10px] text-muted">
          {shellLabel}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim" title={workspace}>
          {workspace}
        </span>
        {entries.length > 0 && (
          <button
            type="button"
            onClick={() => setEntries([])}
            title="清空输出 (Ctrl+L)"
            className="grid size-6 shrink-0 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </div>

      {/* 终端容器：可聚焦，键盘事件直接挂在容器上；灰色圆角区域 */}
      <div
        ref={termRef}
        tabIndex={0}
        role="textbox"
        aria-label="终端命令输入"
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        className="mx-2 mb-2 mt-2 min-h-0 flex-1 cursor-text overflow-hidden rounded-lg bg-panel2 outline-none focus-visible:outline-none"
      >
        <div ref={scrollRef} className="h-full overflow-auto px-3 py-2.5">
          {entries.length === 0 && (
            <div className="space-y-1.5 font-mono text-[11px] leading-relaxed text-dim">
              <p>{shellLabel} 已就绪，工作目录为当前工作空间。</p>
              {shellLabel === "PowerShell" && (
                <p className="text-dim/80">
                  ls / cat / rm / pwd / cp 这些别名都可以直接用。
                </p>
              )}
              <p className="text-dim/80">
                支持 ↑ ↓ 翻历史命令，Ctrl+L 清屏。
              </p>
            </div>
          )}

          {entries.map((entry) => (
            <div key={entry.id} className="mb-3">
              <p className="flex items-center gap-1.5 font-mono text-[11px] text-fg/90">
                <span className="shrink-0 text-brand">{prompt}</span>
                <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{entry.command}</span>
                {entry.running && <LoaderIcon className="size-3 shrink-0 animate-spin text-dim" />}
              </p>

              {entry.result && (
                <>
                  {entry.result.stdout.trim() && (
                    <pre className="mt-1 font-mono text-[10.5px] leading-[1.6] whitespace-pre-wrap text-fg/80">
                      {entry.result.stdout.trimEnd()}
                    </pre>
                  )}
                  {entry.result.stderr.trim() && (
                    <pre className="mt-1 font-mono text-[10.5px] leading-[1.6] whitespace-pre-wrap text-rose-300/80">
                      {entry.result.stderr.trimEnd()}
                    </pre>
                  )}
                  <p className="mt-1 font-mono text-[10px] text-dim">
                    {entry.result.timedOut && <span className="text-rose-400">超时 · </span>}
                    <span className={entry.result.exitCode === 0 ? "" : "text-rose-400/80"}>
                      退出码 {entry.result.exitCode ?? "未知"}
                    </span>
                    {" · "}
                    {entry.result.shell} · {entry.result.durationMs}ms
                  </p>
                </>
              )}

              {entry.error && (
                <p className="mt-1 font-mono text-[10.5px] break-all text-rose-400">{entry.error}</p>
              )}
            </div>
          ))}

          {/* 内联输入行：光标紧跟在输入文字后面（不用 flex-1，避免被推到行尾） */}
          <div className="break-all font-mono text-[11px] leading-relaxed text-fg/90">
            <span className="shrink-0 text-brand">{prompt} </span>
            {!value && !running && <span className="text-dim/60">{dirName}</span>}
            <span className="whitespace-pre-wrap">{value}</span>
            {running ? (
              <LoaderIcon className="ml-1.5 inline-block size-3 animate-spin align-[-0.15em] text-dim" />
            ) : (
              <span className="terminal-caret ml-px inline-block h-[1.05em] w-[0.55em] translate-y-[0.18em] bg-brand" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default TerminalPanel;
