# 开源同类产品参考（REFERENCES）

> 本文为 mini-codex 对标 Codex / Claude Code 时收集的**开源可二次开发项目参考**，与 `ROADMAP.md` 配套使用。
> 检索时间：2026-09-21。开源项目演进极快，采纳前请以官方仓库为准。

> ⚠️ **数据可靠性提示**：网络上的"CLI agent 横评/awesome 列表"中大量存在 AI 生成的夸大数据（异常星标数、虚构事件）。本文只保留**可公开核验的主流项目**，并对可疑项做了标注。

---

## 一、架构最接近（Rust + Agent Loop）——首选参考

与 mini-codex 的技术选型、分层思路几乎一致，读代码收益最高。

| 项目 | 仓库 | 语言 / 许可 | 为什么值得看 |
| --- | --- | --- | --- |
| **OpenAI Codex CLI** | `openai/codex` | **Rust** / Apache-2.0 | 与 `agent/react.rs` 同构（Rust 侧跑 loop）。重点看 **approval modes**、**OS 级沙箱**（Landlock / Seatbelt）、`config.toml` 设计 |
| **Goose** | `block/goose` | **Rust** / Apache-2.0 | 已捐给 Linux Foundation。重点看 **MCP 扩展体系**的接入方式与 provider 抽象层 |
| **Crush** | `charmbracelet/crush` | **Go** / FSL-1.1（发布两年后转 MIT） | Charm 团队出品，TUI 体验标杆。看**会话中途切换模型**、LSP 感知的工具设计 |

---

## 二、TypeScript 生态（与前端 React 同语言）

| 项目 | 仓库 | 定位 / 许可 | 借鉴点 |
| --- | --- | --- | --- |
| **OpenCode** | `sst/opencode`（现 `anomalyco/opencode`） | 终端原生 agent / MIT | **build / plan 双 agent 模式**与三模式思路相近；**LSP 集成 20+ 语言**；MCP 支持完整，社区最活跃的开源 harness 之一 |
| **Cline** | `cline/cline` | 一份 agent 覆盖 IDE / CLI / SDK / Apache-2.0 | **无头模式 / SDK** 的三形态统一；并行 agent + Kanban 看板 |
| **Continue** | `continuedev/continue` | Apache-2.0 | **`permissions.yaml` 权限策略**文件（对应审批规则持久化）；已转向 CI PR 检查（`.continue/checks/`） |
| **Kilo Code** | `Kilo-Org/kilocode` | MIT（Roo → Cline 血统，CLI 基于 OpenCode） | 编排模式、检查点、skills 的成熟实现 |

---

## 三、Python 生态（代码最易读，适合快速理解设计）

| 项目 | 仓库 | 定位 / 许可 | 借鉴点 |
| --- | --- | --- | --- |
| **Aider** | `Aider-AI/aider` | 结对编程 / Apache-2.0 | **基于 tree-sitter 的 repomap**（100+ 语言代码地图），显著提升大仓库理解；**git 原生自动提交** |
| **OpenHands** | `All-Hands-AI/OpenHands` | 完整 agentic 开发环境 / MIT | **沙箱化运行时**（Docker）、100+ provider（含 vLLM / MLX）、真正 headless 用于 CI |
| **gptme** | `ErikBjare/gptme` | 小而可读 | git 支撑记忆、持久自治循环，适合通读全流程 |
| **SWE-agent** | `SWE-agent/SWE-agent` | 学术向 | 为真实 repo issue 设计 agent-computer interface |

> ⚠️ 注意停滞项目：**Roo Code 已归档**、**Plandex 已废弃**、**Trae Agent 长期闲置**、**Aider 一度静默**——不宜作为主参考。

---

## 四、大厂官方开源（架构规范，可放心 fork）

| 项目 | 仓库 | 许可 | 说明 |
| --- | --- | --- | --- |
| **Gemini CLI** | `google-gemini/gemini-cli` | Apache-2.0 | fork 生态成熟，Qwen Code 即其 fork |
| **Qwen Code** | `QwenLM/qwen-code` | Apache-2.0 | 参考"如何为特定模型调优 harness" |
| **OpenAI Codex CLI** | `openai/codex` | Apache-2.0 | 见第一节 |

---

## 五、按 ROADMAP 缺口对照：直接抄作业

每个 P0 / P1 缺口对应的现成开源实现：

| mini-codex 的缺口 | 直接去看 | 学什么 |
| --- | --- | --- |
| **OS 级沙箱**（P0-1） | Codex CLI | Landlock / Seatbelt 的能力探测 + 降级策略 |
| **审批模式 + 权限规则**（P0-1） | Codex CLI / Continue | approval modes 分层、`permissions.yaml` 的 allow / ask / deny 规则格式 |
| **API Key 安全存储**（P0-1） | Goose / Crush | 系统凭据库集成（Keychain / Credential Manager / libsecret） |
| **摘要式上下文压缩**（P0-2） | Aider / OpenCode | repomap + 摘要策略，替代字符截断 |
| **Prompt caching**（P0-2） | 支持缓存的厂商 SDK 实现 | 缓存命中与成本控制 |
| **项目记忆 AGENTS.md**（P0-3） | 几乎所有主流项目 | 分层加载约定文件 |
| **MCP 客户端**（P0-4） | Goose / OpenCode / Crush | 三种 transport 实现与工具动态注册 |
| **Hooks / 斜杠命令 / Skills**（P0-4） | Goose / Cline | 扩展点设计与生命周期事件 |
| **编辑器闭环 / Checkpoint / Rewind**（P1-5） | CodeWhale / Reasonix / BitFun | 工作区快照与逐轮回滚 |
| **TodoWrite / 规划**（P1-6） | Cline / Kilo Code | 任务清单数据结构与前端展示 |
| **子 Agent / 并行**（P1-6） | Cline / Codebuff | 多 agent 编排与结果聚合 |
| **无头模式 / SDK**（P2） | Cline / Continue / OpenHands | `-p` 一次性执行、SDK 接口设计 |
| **多协议（Anthropic 等）**（P2） | OpenCode / Continue | 异构协议适配层 |

---

## 六、许可证与风险提示

**可自由商用二次开发的**：MIT、Apache-2.0（本文多数项目）。

**使用前需要留意的**：

- **Crush** 使用 FSL-1.1（发布满两年后才转 MIT）
- **Warp** 使用 AGPL-3.0（对商业闭源不友好）
- 少数项目使用 BUSL / SUL / PolyForm（源码可见但**限制商用**）

**数据陷阱**：

- `bradAGI/awesome-cli-coding-agents` 收录 130+ 项目，但多个星标数（20 万+ / 39 万+）明显异常、事件描述可疑——**当作关键词索引用，不要当事实**。
- "开源"要核实：部分项目仅模型权重开源，harness 本身并未公开。

---

## 七、优先阅读顺序建议

覆盖所有 P0 的三个最小集合：

```
1. openai/codex   —— Rust 架构同构 + 沙箱 + 审批模式（技术镜像）
2. sst/opencode   —— TS 生态 + LSP + MCP + 双 agent 模式（前端可借鉴）
3. block/goose    —— MCP 扩展体系教科书
```

后续可按 `ROADMAP.md` 的四个阶段，逐条对照本文第五节实现。
