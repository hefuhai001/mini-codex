import { useEffect, useState, type ReactNode } from "react";
import {
  AlertIcon,
  CheckIcon,
  CloudIcon,
  EyesIcon,
  EyesOffIcon,
  GearIcon,
  KeyIcon,
  LoaderIcon,
  PlugIcon,
  PlusIcon,
  TrashIcon,
  XIcon,
} from "./Icons";
import { PROVIDER_PRESETS, createProvider } from "../lib/providers";
import {
  listModels,
  testMcpServer,
  testProvider,
  type AppSettings,
  type McpServerConfig,
  type McpTestResult,
  type ProviderConfig,
} from "../lib/api";
import {
  MCP_PRESETS,
  createMcpServer,
  describeMcpServer,
  formatArgs,
  formatEnv,
  parseArgs,
  parseEnv,
} from "../lib/mcp";

type Props = {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSave: (settings: AppSettings) => Promise<void>;
};

type Feedback = { tone: "ok" | "error" | "info"; text: string } | null;

const GENERAL = "__general__";
const MCP = "__mcp__";

const SHELL_OPTIONS = [
  { value: "auto", label: "自动", desc: "Windows 用 PowerShell，其它平台用 sh" },
  { value: "powershell", label: "PowerShell", desc: "Windows 自带，ls / cat 等别名可用" },
  { value: "pwsh", label: "pwsh", desc: "PowerShell 7，需要另外安装" },
  { value: "cmd", label: "cmd", desc: "传统命令提示符，启动最快" },
  { value: "bash", label: "sh / bash", desc: "Unix shell" },
];

/** 三种工作模式，由后端 ReAct 循环按模式裁剪工具集与提示词 */
const MODE_OPTIONS = [
  {
    value: "agent",
    label: "Agent",
    desc: "完全自主：可以读写文件、执行命令，直到任务完成",
  },
  {
    value: "plan",
    label: "Plan",
    desc: "只调研并给出可执行的计划，不改动任何文件、不执行命令",
  },
  {
    value: "readonly",
    label: "只读",
    desc: "只能检索和阅读工作区，不写文件、不执行命令",
  },
];

export default function SettingsDialog({ open, settings, onClose, onSave }: Props) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [selectedId, setSelectedId] = useState<string>(GENERAL);
  const [revealKey, setRevealKey] = useState(false);
  const [adding, setAdding] = useState(false);
  const [modelInput, setModelInput] = useState("");
  const [busy, setBusy] = useState<"test" | "models" | "save" | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);

  // 每次打开都从外部配置重新拉一份草稿
  useEffect(() => {
    if (!open) return;
    setDraft(settings);
    setSelectedId(settings.providers[0]?.id ?? GENERAL);
    setAdding(settings.providers.length === 0);
    setFeedback(null);
    setModelInput("");
    setRevealKey(false);
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selected = draft.providers.find((p) => p.id === selectedId) ?? null;
  const isMcp = selectedId === MCP;
  const isGeneral = !isMcp && (selectedId === GENERAL || !selected);
  // 旧版本配置文件里可能没有这个字段
  const mcpServers = draft.mcpServers ?? [];

  function patchMcpServers(next: McpServerConfig[]) {
    setDraft((prev) => ({ ...prev, mcpServers: next }));
  }

  function patchProvider(id: string, patch: Partial<ProviderConfig>) {
    setDraft((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  }

  function addProvider(presetName: string) {
    const preset =
      PROVIDER_PRESETS.find((p) => p.name === presetName) ?? PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
    const provider = createProvider(preset.name, preset.baseUrl, preset.models);
    setDraft((prev) => ({
      ...prev,
      providers: [...prev.providers, provider],
      activeProviderId: prev.activeProviderId || provider.id,
      activeModel: prev.activeModel || preset.models[0] || "",
    }));
    setSelectedId(provider.id);
    setAdding(false);
    setFeedback(null);
  }

  function removeProvider(id: string) {
    setDraft((prev) => {
      const providers = prev.providers.filter((p) => p.id !== id);
      const wasActive = prev.activeProviderId === id;
      return {
        ...prev,
        providers,
        activeProviderId: wasActive ? (providers[0]?.id ?? "") : prev.activeProviderId,
        activeModel: wasActive ? (providers[0]?.models[0] ?? "") : prev.activeModel,
      };
    });
    setSelectedId(GENERAL);
    setFeedback(null);
  }

  function addModel(name: string) {
    const value = name.trim();
    if (!selected || !value || selected.models.includes(value)) return;
    patchProvider(selected.id, { models: [...selected.models, value] });
    setModelInput("");
  }

  async function handleTest() {
    if (!selected) return;
    setBusy("test");
    setFeedback(null);
    try {
      const model = draft.activeModel && selected.id === draft.activeProviderId
        ? draft.activeModel
        : (selected.models[0] ?? "");
      const text = await testProvider(selected, model);
      setFeedback({ tone: "ok", text });
    } catch (error) {
      setFeedback({ tone: "error", text: String(error) });
    } finally {
      setBusy(null);
    }
  }

  async function handleFetchModels() {
    if (!selected) return;
    setBusy("models");
    setFeedback(null);
    try {
      const models = await listModels(selected);
      patchProvider(selected.id, { models });
      setFeedback({ tone: "ok", text: `已获取 ${models.length} 个模型` });
    } catch (error) {
      setFeedback({ tone: "error", text: String(error) });
    } finally {
      setBusy(null);
    }
  }

  async function handleSave() {
    const invalid = draft.providers.find((p) => !p.baseUrl.trim());
    if (invalid) {
      setSelectedId(invalid.id);
      setFeedback({ tone: "error", text: `「${invalid.name}」还没有填写 Base URL` });
      return;
    }

    const brokenMcp = mcpServers.find((server) =>
      server.transport === "stdio" ? !server.command.trim() : !server.url.trim(),
    );
    if (brokenMcp) {
      setSelectedId(MCP);
      setFeedback({
        tone: "error",
        text: `MCP 服务「${brokenMcp.name || "未命名"}」${
          brokenMcp.transport === "stdio" ? "还没有填写启动命令" : "还没有填写服务地址"
        }`,
      });
      return;
    }

    setBusy("save");
    try {
      await onSave(draft);
      onClose();
    } catch (error) {
      setFeedback({ tone: "error", text: String(error) });
    } finally {
      setBusy(null);
    }
  }

  const activeProvider = draft.providers.find((p) => p.id === draft.activeProviderId);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-scrim p-4 backdrop-blur-sm">
      <div className="flex h-[600px] max-h-[88vh] w-[880px] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60">
        {/* 头部 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
          <GearIcon className="size-4 text-muted" />
          <span className="text-[13px] font-medium">设置</span>
          <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-[10px] text-dim">
            {activeProvider ? `${activeProvider.name} · ${draft.activeModel || "未选模型"}` : "未配置"}
          </span>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            className="ml-auto grid size-7 place-items-center rounded-md text-muted transition hover:bg-elev hover:text-fg"
          >
            <XIcon className="size-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* 左侧列表 */}
          <div className="flex w-[208px] shrink-0 flex-col border-r border-line">
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              <p className="px-2 py-1.5 text-[10.5px] tracking-wider text-dim uppercase">厂商</p>

              {draft.providers.length === 0 && (
                <p className="px-2 py-2 text-[11.5px] leading-relaxed text-dim">
                  还没有厂商，先添加一个。
                </p>
              )}

              <ul className="space-y-0.5">
                {draft.providers.map((provider) => {
                  const cur = provider.id === selectedId;
                  const isActive = provider.id === draft.activeProviderId;
                  return (
                    <li key={provider.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(provider.id);
                          setAdding(false);
                          setFeedback(null);
                        }}
                        className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                          cur ? "bg-elev" : "hover:bg-panel2"
                        }`}
                      >
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${
                            provider.apiKey ? "bg-emerald-400" : "bg-line2"
                          }`}
                          title={provider.apiKey ? "已填写 API Key" : "未填写 API Key"}
                        />
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-fg">
                          {provider.name || "未命名"}
                        </span>
                        {isActive && <CheckIcon className="size-3 shrink-0 text-brand" />}
                      </button>
                    </li>
                  );
                })}
              </ul>

              <button
                type="button"
                onClick={() => setAdding(true)}
                className={`mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] transition ${
                  adding ? "bg-elev text-fg" : "text-muted hover:bg-panel2 hover:text-fg"
                }`}
              >
                <PlusIcon className="size-3.5" />
                添加厂商
              </button>

              <div className="my-2 h-px bg-line" />

              <button
                type="button"
                onClick={() => {
                  setSelectedId(MCP);
                  setAdding(false);
                  setFeedback(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] transition ${
                  isMcp ? "bg-elev text-fg" : "text-muted hover:bg-panel2 hover:text-fg"
                }`}
              >
                <PlugIcon className="size-3.5" />
                MCP 服务
                {mcpServers.length > 0 && (
                  <span className="ml-auto rounded-full bg-panel2 px-1.5 text-[10px] text-dim">
                    {mcpServers.filter((item) => item.enabled).length}/{mcpServers.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setSelectedId(GENERAL);
                  setAdding(false);
                  setFeedback(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] transition ${
                  isGeneral ? "bg-elev text-fg" : "text-muted hover:bg-panel2 hover:text-fg"
                }`}
              >
                <CloudIcon className="size-3.5" />
                通用参数
              </button>
            </div>
          </div>

          {/* 右侧内容 */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {adding ? (
              <div>
                <h3 className="text-[13px] font-medium">选择厂商模板</h3>
                <p className="mt-1 text-[11.5px] text-dim">
                  全部走 OpenAI 兼容协议，添加后还能手动改 Base URL 和模型名。
                </p>
                <ul className="mt-4 grid grid-cols-2 gap-2">
                  {PROVIDER_PRESETS.map((preset) => (
                    <li key={preset.name}>
                      <button
                        type="button"
                        onClick={() => addProvider(preset.name)}
                        className="h-full w-full rounded-xl border border-line bg-panel2 px-3 py-2.5 text-left transition hover:border-line2 hover:bg-elev"
                      >
                        <span className="block text-[12.5px] text-fg">{preset.name}</span>
                        <span className="mt-1 block font-mono text-[10.5px] break-all text-dim">
                          {preset.baseUrl || "手动填写地址"}
                        </span>
                        <span className="mt-1.5 block text-[10.5px] text-dim">{preset.hint}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : isMcp ? (
              <McpPane servers={mcpServers} onChange={patchMcpServers} />
            ) : isGeneral ? (
              <GeneralPane draft={draft} onChange={setDraft} />
            ) : selected ? (
              <ProviderPane
                provider={selected}
                isActive={selected.id === draft.activeProviderId}
                activeModel={selected.id === draft.activeProviderId ? draft.activeModel : ""}
                revealKey={revealKey}
                modelInput={modelInput}
                busy={busy}
                onRevealKey={() => setRevealKey((v) => !v)}
                onModelInput={setModelInput}
                onAddModel={addModel}
                onPatch={(patch) => patchProvider(selected.id, patch)}
                onSetActive={() =>
                  setDraft((prev) => ({
                    ...prev,
                    activeProviderId: selected.id,
                    activeModel: selected.models[0] ?? "",
                  }))
                }
                onPickModel={(model) =>
                  setDraft((prev) => ({
                    ...prev,
                    activeProviderId: selected.id,
                    activeModel: model,
                  }))
                }
                onTest={handleTest}
                onFetchModels={handleFetchModels}
                onRemove={() => removeProvider(selected.id)}
              />
            ) : null}
          </div>
        </div>

        {/* 底部 */}
        <div className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-3">
          {feedback && (
            <span
              className={`flex min-w-0 items-center gap-1.5 text-[11.5px] ${
                feedback.tone === "error" ? "text-rose-400" : "text-emerald-400"
              }`}
            >
              {feedback.tone === "error" ? (
                <AlertIcon className="size-3.5 shrink-0" />
              ) : (
                <CheckIcon className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{feedback.text}</span>
            </span>
          )}
          {!feedback && (
            <span className="text-[11px] text-dim">API Key 只保存在本机配置文件里，不会上传到任何地方。</span>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-line px-3 py-1.5 text-[12px] text-muted transition hover:border-line2 hover:text-fg"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={busy === "save"}
              className="flex items-center gap-1.5 rounded-lg bg-fg px-3.5 py-1.5 text-[12px] font-medium text-bg transition enabled:hover:opacity-90 disabled:opacity-60"
            >
              {busy === "save" && <LoaderIcon className="size-3.5 animate-spin" />}
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ 厂商表单 ------------------------------ */

type ProviderPaneProps = {
  provider: ProviderConfig;
  isActive: boolean;
  activeModel: string;
  revealKey: boolean;
  modelInput: string;
  busy: "test" | "models" | "save" | null;
  onRevealKey: () => void;
  onModelInput: (value: string) => void;
  onAddModel: (value: string) => void;
  onPatch: (patch: Partial<ProviderConfig>) => void;
  onSetActive: () => void;
  onPickModel: (model: string) => void;
  onTest: () => void;
  onFetchModels: () => void;
  onRemove: () => void;
};

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="flex items-center gap-2">
        <span className="text-[11.5px] text-muted">{label}</span>
        {hint && <span className="text-[10.5px] text-dim">{hint}</span>}
      </span>
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

const inputClass =
  "w-full rounded-lg border border-line bg-panel2 px-3 py-2 text-[12.5px] text-fg outline-none transition focus:border-line2 placeholder:text-dim";

function ProviderPane({
  provider,
  isActive,
  activeModel,
  revealKey,
  modelInput,
  busy,
  onRevealKey,
  onModelInput,
  onAddModel,
  onPatch,
  onSetActive,
  onPickModel,
  onTest,
  onFetchModels,
  onRemove,
}: ProviderPaneProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-medium">{provider.name || "未命名厂商"}</h3>
        {isActive ? (
          <span className="rounded-full border border-brand/40 bg-brand/10 px-2 py-0.5 text-[10px] text-brand">
            正在使用
          </span>
        ) : (
          <button
            type="button"
            onClick={onSetActive}
            className="rounded-full border border-line px-2 py-0.5 text-[10px] text-muted transition hover:border-line2 hover:text-fg"
          >
            设为当前使用
          </button>
        )}
        <button
          type="button"
          onClick={onRemove}
          title="删除该厂商"
          className="ml-auto grid size-7 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-rose-400"
        >
          <TrashIcon className="size-3.5" />
        </button>
      </div>

      <Field label="显示名称">
        <input
          value={provider.name}
          onChange={(event) => onPatch({ name: event.currentTarget.value })}
          placeholder="例如 DeepSeek"
          className={inputClass}
        />
      </Field>

      <Field label="Base URL" hint="兼容 OpenAI 的 /v1 前缀地址">
        <input
          value={provider.baseUrl}
          onChange={(event) => onPatch({ baseUrl: event.currentTarget.value })}
          placeholder="https://api.deepseek.com/v1"
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
      </Field>

      <Field label="API Key" hint="留空适用于本地推理服务">
        <span className="relative block">
          <KeyIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" />
          <input
            type={revealKey ? "text" : "password"}
            value={provider.apiKey}
            onChange={(event) => onPatch({ apiKey: event.currentTarget.value })}
            placeholder="sk-..."
            spellCheck={false}
            autoComplete="off"
            className={`${inputClass} pr-9 pl-8 font-mono`}
          />
          <button
            type="button"
            onClick={onRevealKey}
            title={revealKey ? "隐藏" : "显示"}
            className="absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-fg"
          >
            {revealKey ? <EyesOffIcon className="size-3.5" /> : <EyesIcon className="size-3.5" />}
          </button>
        </span>
      </Field>

      <div>
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] text-muted">模型列表</span>
          <span className="text-[10.5px] text-dim">点击选中为当前模型</span>
          <button
            type="button"
            onClick={onFetchModels}
            disabled={busy === "models"}
            className="ml-auto flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[11.5px] text-muted transition enabled:hover:border-line2 enabled:hover:text-fg disabled:opacity-60"
          >
            {busy === "models" ? (
              <LoaderIcon className="size-3.5 animate-spin" />
            ) : (
              <CloudIcon className="size-3.5" />
            )}
            从接口获取
          </button>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {provider.models.length === 0 && (
            <span className="text-[11.5px] text-dim">还没有模型，手动添加或从接口获取。</span>
          )}
          {provider.models.map((model) => {
            const picked = isActive && model === activeModel;
            return (
              <span
                key={model}
                className={`group flex items-center gap-1.5 rounded-lg border py-1 pr-1.5 pl-2 font-mono text-[11.5px] transition ${
                  picked
                    ? "border-brand/50 bg-brand/10 text-fg"
                    : "border-line bg-panel2 text-fg/85 hover:border-line2"
                }`}
              >
                <button type="button" onClick={() => onPickModel(model)} className="truncate">
                  {model}
                </button>
                <button
                  type="button"
                  title="移除"
                  onClick={() =>
                    onPatch({ models: provider.models.filter((item) => item !== model) })
                  }
                  className="grid size-4 place-items-center rounded-full text-dim transition hover:bg-line2 hover:text-fg"
                >
                  <XIcon className="size-2.5" />
                </button>
              </span>
            );
          })}
        </div>

        <div className="mt-2 flex gap-2">
          <input
            value={modelInput}
            onChange={(event) => onModelInput(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onAddModel(modelInput);
              }
            }}
            placeholder="输入模型名后回车添加"
            spellCheck={false}
            className={`${inputClass} font-mono`}
          />
          <button
            type="button"
            onClick={() => onAddModel(modelInput)}
            className="shrink-0 rounded-lg border border-line px-3 text-[12px] text-muted transition hover:border-line2 hover:text-fg"
          >
            添加
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-panel2 p-3">
        <div className="flex items-center gap-2">
          <PlugIcon className="size-3.5 text-dim" />
          <span className="text-[11.5px] text-fg/85">连通性测试</span>
          <button
            type="button"
            onClick={onTest}
            disabled={busy === "test"}
            className="ml-auto flex items-center gap-1.5 rounded-lg bg-elev px-2.5 py-1 text-[11.5px] text-fg transition enabled:hover:opacity-90 disabled:opacity-60"
          >
            {busy === "test" && <LoaderIcon className="size-3.5 animate-spin" />}
            测试连接
          </button>
        </div>
        <p className="mt-2 text-[10.5px] leading-relaxed text-dim">
          会向该模型发一条 max_tokens=8 的最小请求，用于确认地址、Key 和模型名都正确。
        </p>
      </div>
    </div>
  );
}

/* ------------------------------ 通用参数 ------------------------------ */

function GeneralPane({
  draft,
  onChange,
}: {
  draft: AppSettings;
  onChange: (updater: (prev: AppSettings) => AppSettings) => void;
}) {
  return (
    <div className="space-y-5">
      <h3 className="text-[13px] font-medium">通用参数</h3>

      <div>
        <span className="text-[11.5px] text-muted">终端 Shell</span>
        <span className="mt-0.5 block text-[10.5px] leading-relaxed text-dim">
          决定右侧终端面板和 Agent 的 run_command 工具用哪个 shell。
          PowerShell 启动比 cmd 慢一些，但 ls / cat / rm / pwd 这些别名可以直接用。
        </span>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {SHELL_OPTIONS.map((option) => {
            const active = draft.shell === option.value;
            return (
              <button
                key={option.value}
                type="button"
                title={option.desc}
                onClick={() => onChange((prev) => ({ ...prev, shell: option.value }))}
                className={`rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                  active
                    ? "border-brand/50 bg-brand/10 text-fg"
                    : "border-line bg-panel2 text-muted hover:border-line2 hover:text-fg"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <span className="text-[11.5px] text-muted">工作模式</span>
        <span className="mt-0.5 block text-[10.5px] leading-relaxed text-dim">
          决定 Agent 能用哪些工具。Plan 和只读模式只暴露检索类工具，后端会直接拒绝写文件与执行命令。
        </span>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {MODE_OPTIONS.map((option) => {
            const active = (draft.mode || "agent") === option.value;
            return (
              <button
                key={option.value}
                type="button"
                title={option.desc}
                onClick={() => onChange((prev) => ({ ...prev, mode: option.value }))}
                className={`rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                  active
                    ? "border-brand/50 bg-brand/10 text-fg"
                    : "border-line bg-panel2 text-muted hover:border-line2 hover:text-fg"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <Field label="温度" hint={draft.temperature.toFixed(2)}>
        <span className="flex items-center gap-3">
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={draft.temperature}
            onChange={(event) => {
              // 注意：必须在事件处理器里同步取值。
              // updater 可能会被 React 推迟到渲染阶段才执行，那时 event.currentTarget 已被置为 null。
              const temperature = Number(event.currentTarget.value);
              onChange((prev) => ({ ...prev, temperature }));
            }}
            className="flex-1 cursor-pointer accent-white"
          />
          <span className="w-14 text-right font-mono text-[11.5px] text-dim">
            {draft.temperature.toFixed(2)}
          </span>
        </span>
      </Field>

      <Field label="最大输出 Token" hint="留空表示不限制">
        <input
          type="number"
          min={1}
          value={draft.maxTokens ?? ""}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            const maxTokens = raw ? Number(raw) : null;
            onChange((prev) => ({ ...prev, maxTokens }));
          }}
          placeholder="不限制"
          className={inputClass}
        />
      </Field>

      <Field label="单次提问的工具轮次上限" hint="1 到 40，默认 12">
        <input
          type="number"
          min={1}
          max={40}
          value={draft.maxTurns}
          onChange={(event) => {
            const raw = Number(event.currentTarget.value);
            const maxTurns = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 40) : 12;
            onChange((prev) => ({ ...prev, maxTurns }));
          }}
          className={inputClass}
        />
      </Field>

      <Field label="系统提示词" hint="会作为 system 角色插入每条对话最前面">
        <textarea
          rows={6}
          value={draft.systemPrompt}
          onChange={(event) => {
            const systemPrompt = event.currentTarget.value;
            onChange((prev) => ({ ...prev, systemPrompt }));
          }}
          placeholder="例如：你是一个资深前端工程师，回答尽量简洁，代码用 TypeScript。"
          className={`${inputClass} resize-none leading-relaxed`}
        />
      </Field>

      <label className="flex items-start gap-3 rounded-xl border border-line bg-panel2 p-3">
        <input
          type="checkbox"
          checked={draft.stream}
          onChange={(event) => {
            const stream = event.currentTarget.checked;
            onChange((prev) => ({ ...prev, stream }));
          }}
          className="mt-0.5 size-4 accent-white"
        />
        <span>
          <span className="block text-[12.5px] text-fg">流式输出</span>
          <span className="mt-0.5 block text-[10.5px] leading-relaxed text-dim">
            开启后逐字返回，体验更好。若厂商不支持 SSE，关掉后改为一次性请求。
          </span>
        </span>
      </label>
    </div>
  );
}

/* ------------------------------ MCP 服务 ------------------------------ */

function McpPane({
  servers,
  onChange,
}: {
  servers: McpServerConfig[];
  onChange: (next: McpServerConfig[]) => void;
}) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[13px] font-medium">MCP 服务</h3>
        <p className="mt-1 text-[11.5px] leading-relaxed text-dim">
          接入外部 MCP（Model Context Protocol）服务。每次任务开始时会连接所有已启用的服务，
          把其中的工具以 <span className="font-mono text-fg/80">mcp__服务__工具</span> 的名字
          一起交给模型，调用结果自动回灌进对话。
        </p>
      </div>

      <div>
        <span className="text-[11.5px] text-muted">从模板添加</span>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {MCP_PRESETS.map((preset) => (
            <button
              key={preset.name}
              type="button"
              title={preset.hint}
              onClick={() => onChange([...servers, createMcpServer(preset)])}
              className="flex items-center gap-1.5 rounded-lg border border-line bg-panel2 px-2.5 py-1 text-[11.5px] text-muted transition hover:border-line2 hover:text-fg"
            >
              <PlusIcon className="size-3" />
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {servers.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-3 py-6 text-center text-[11.5px] text-dim">
          还没有配置 MCP 服务。可以先从上面的模板加一个，再按需修改。
        </p>
      ) : (
        <div className="space-y-3">
          {servers.map((server) => (
            <McpServerCard
              key={server.id}
              server={server}
              onChange={(patch) =>
                onChange(
                  servers.map((item) => (item.id === server.id ? { ...item, ...patch } : item)),
                )
              }
              onRemove={() => onChange(servers.filter((item) => item.id !== server.id))}
            />
          ))}
        </div>
      )}

      <p className="text-[10.5px] leading-relaxed text-dim">
        服务连接失败不会中断任务，只会在对话里提示一次并跳过它的工具。
        配置与鉴权 Token 都只保存在本机的 settings.json 里。
      </p>
    </div>
  );
}

function McpServerCard({
  server,
  onChange,
  onRemove,
}: {
  server: McpServerConfig;
  onChange: (patch: Partial<McpServerConfig>) => void;
  onRemove: () => void;
}) {
  // 参数与环境变量用多行文本编辑：这里保存原始文本，
  // 否则刚敲下的换行会被立刻解析掉，光标位置跟着乱跳。
  const [argsText, setArgsText] = useState(() => formatArgs(server.args));
  const [envText, setEnvText] = useState(() => formatEnv(server.env));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<McpTestResult | null>(null);
  const [error, setError] = useState("");

  const isStdio = server.transport === "stdio";

  async function handleTest() {
    setBusy(true);
    setResult(null);
    setError("");
    try {
      setResult(await testMcpServer(server));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-line bg-panel2 p-3">
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={server.enabled}
          onChange={(event) => onChange({ enabled: event.currentTarget.checked })}
          title={server.enabled ? "已启用，任务开始时会连接" : "已停用，不会连接"}
          className="size-4 shrink-0 accent-white"
        />
        <input
          value={server.name}
          onChange={(event) => onChange({ name: event.currentTarget.value })}
          placeholder="服务名称，例如 word2pdf"
          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-dim"
        />
        <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-[10px] text-dim">
          {isStdio ? "stdio" : "HTTP"}
        </span>
        <button
          type="button"
          onClick={onRemove}
          title="移除该服务"
          className="grid size-7 shrink-0 place-items-center rounded-md text-dim transition hover:bg-elev hover:text-rose-400"
        >
          <TrashIcon className="size-3.5" />
        </button>
      </div>

      <p className="mt-1 truncate font-mono text-[10.5px] text-dim">{describeMcpServer(server)}</p>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <TransportButton
          active={!isStdio}
          label="Streamable HTTP"
          onClick={() => onChange({ transport: "http" })}
        />
        <TransportButton
          active={isStdio}
          label="stdio（本地进程）"
          onClick={() => onChange({ transport: "stdio" })}
        />
      </div>

      {isStdio ? (
        <div className="mt-3 space-y-3">
          <Field label="启动命令" hint="Windows 下由 cmd /C 启动，可直接写 npx / uv / python">
            <input
              value={server.command}
              onChange={(event) => onChange({ command: event.currentTarget.value })}
              placeholder="npx"
              spellCheck={false}
              className={`${inputClass} font-mono`}
            />
          </Field>

          <Field label="命令参数" hint="一行一个">
            <textarea
              rows={3}
              value={argsText}
              spellCheck={false}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setArgsText(value);
                onChange({ args: parseArgs(value) });
              }}
              placeholder={"-y\n@modelcontextprotocol/server-filesystem\n."}
              className={`${inputClass} resize-none font-mono leading-relaxed`}
            />
          </Field>

          <Field label="环境变量" hint="一行一个 KEY=VALUE，可留空">
            <textarea
              rows={3}
              value={envText}
              spellCheck={false}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setEnvText(value);
                onChange({ env: parseEnv(value) });
              }}
              placeholder="API_KEY=sk-..."
              className={`${inputClass} resize-none font-mono leading-relaxed`}
            />
          </Field>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <Field label="服务地址" hint="MCP 端点，通常以 /mcp 结尾">
            <input
              value={server.url}
              onChange={(event) => onChange({ url: event.currentTarget.value })}
              placeholder="http://127.0.0.1:8000/mcp"
              spellCheck={false}
              className={`${inputClass} font-mono`}
            />
          </Field>

          <Field label="鉴权 Token" hint="以 Authorization: Bearer 发送，留空表示不需要">
            <input
              type="password"
              value={server.authToken}
              onChange={(event) => onChange({ authToken: event.currentTarget.value })}
              placeholder="可选"
              spellCheck={false}
              autoComplete="off"
              className={`${inputClass} font-mono`}
            />
          </Field>
        </div>
      )}

      <label className="mt-3 flex items-start gap-2.5 rounded-lg border border-line bg-panel px-2.5 py-2">
        <input
          type="checkbox"
          checked={server.readOnly}
          onChange={(event) => onChange({ readOnly: event.currentTarget.checked })}
          className="mt-0.5 size-3.5 shrink-0 accent-white"
        />
        <span>
          <span className="block text-[11.5px] text-fg/85">规划 / 只读模式下也允许调用</span>
          <span className="mt-0.5 block text-[10.5px] leading-relaxed text-dim">
            只对确定没有副作用的服务勾选，例如纯查询、格式转换类的工具。
          </span>
        </span>
      </label>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={handleTest}
          disabled={busy}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-elev px-2.5 py-1 text-[11.5px] text-fg transition enabled:hover:opacity-90 disabled:opacity-60"
        >
          {busy ? <LoaderIcon className="size-3.5 animate-spin" /> : <PlugIcon className="size-3.5" />}
          测试连接
        </button>
        {error && (
          <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-rose-400">
            <AlertIcon className="size-3.5 shrink-0" />
            <span className="truncate" title={error}>
              {error}
            </span>
          </span>
        )}
      </div>

      {result && (
        <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-400">
            <CheckIcon className="size-3.5 shrink-0" />
            <span className="truncate">
              连接成功
              {result.serverName
                ? ` · ${result.serverName}${result.serverVersion ? ` v${result.serverVersion}` : ""}`
                : ""}
            </span>
            <span className="ml-auto shrink-0 font-mono text-[10px] text-dim">
              {result.protocolVersion}
            </span>
          </div>

          <p className="mt-2 text-[10.5px] text-dim">
            发现 {result.tools.length} 个工具（Agent 模式下可直接调用）：
          </p>
          <ul className="mt-1 space-y-1">
            {result.tools.map((tool) => (
              <li key={tool.name} className="text-[11px] leading-relaxed">
                <span className="font-mono text-fg/85">{tool.name}</span>
                {tool.description && <span className="ml-1.5 text-dim">{tool.description}</span>}
              </li>
            ))}
            {result.tools.length === 0 && (
              <li className="text-[11px] text-dim">该服务没有暴露任何工具。</li>
            )}
          </ul>

          {result.instructions && (
            <p className="mt-2 text-[10.5px] leading-relaxed text-dim">
              服务说明：{result.instructions}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function TransportButton({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
        active
          ? "border-brand/50 bg-brand/10 text-fg"
          : "border-line bg-panel text-muted hover:border-line2 hover:text-fg"
      }`}
    >
      {label}
    </button>
  );
}
