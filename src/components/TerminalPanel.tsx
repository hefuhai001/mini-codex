import { memo, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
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
  const inputRef = useRef<HTMLInputElement>(null);

  const dirName = workspace ? (workspace.split(/[\\/]/).filter(Boolean).pop() ?? workspace) : "";
  const prompt = promptFor(shell === "auto" ? "powershell" : shell);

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
  }, [entries]);

  // 切换工作空间后把焦点交回输入框
  useEffect(() => {
    inputRef.current?.focus();
  }, [workspace]);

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
      inputRef.current?.focus();
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      void run();
      return;
    }

    // Ctrl+L 清屏，和真实终端一致
    if (event.key.toLowerCase() === "l" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setEntries([]);
      return;
    }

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
    }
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
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="shrink-0 rounded-sm border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted">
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

      <div
        ref={scrollRef}
        onClick={() => inputRef.current?.focus()}
        className="min-h-0 flex-1 overflow-auto px-3 py-2.5"
      >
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
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2">
        <span className="shrink-0 font-mono text-[11px] text-brand">{prompt}</span>
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
          disabled={running}
          placeholder={running ? "正在执行…" : dirName}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-fg outline-none placeholder:text-dim/60 disabled:opacity-50"
        />
        {running && <LoaderIcon className="size-3 shrink-0 animate-spin text-dim" />}
      </div>
    </div>
  );
});

export default TerminalPanel;
