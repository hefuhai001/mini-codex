# 对标 Codex / Claude Code 的差距分析与升级路线

> 本文基于对当前代码库的完整梳理，评估 mini-codex 距离 Codex / Claude Code 这类成熟产品的差距，并给出分阶段可落地的升级路线。

## 总评

当前 mini-codex 是一个**架构正确、能跑通闭环的单机雏形**——ReAct 循环在 Rust 侧、工作区沙箱、unified diff、流式输出、多厂商兼容这些骨架都已经对了。

但和 Codex / Claude Code 相比，缺的不是"锦上添花"，而是**几个决定产品形态的核心能力**：沙箱执行、审批机制、MCP 生态、项目记忆、可扩展性、编辑器闭环。

---

## P0：不补上就无法称为同类产品

### 1. 安全执行模型（最致命差距）

README 自己已写明"命令执行没有沙箱"。这是 Codex / Claude Code 的核心竞争力所在。

- **OS 级沙箱**：Codex 用 Linux `Landlock` + `seccomp`、macOS `Seatbelt`；Claude Code 限制文件系统与网络访问。至少要按平台做能力探测 + 降级策略。
- **交互式审批**：现在只有"模式白名单"这层静态拦截，没有运行前确认机制。需要：
  - 权限模式：`read-only` / `auto-edit` / `full-auto`（对齐 Codex 的 approval modes）
  - 逐命令 / 逐工具的 **allow / ask / deny 规则**，且可持久化到 `settings.json`
  - 危险命令启发式检测（`rm -rf`、`curl | sh`、`git push --force` 等）
- **API Key 安全存储**：现在是明文存于 `settings.json`，应改用系统凭据库（Windows Credential Manager / macOS Keychain / libsecret）。

### 2. 上下文管理升级

`react.rs` 的 `compact()` 只是折叠旧工具输出，**没有 LLM 摘要**，超长会话必爆窗。

- **摘要式压缩**：用一个便宜模型对早期对话做摘要，而非直接截断。
- **精确 token 计数**：现在按字符数（120k chars）估算，误差很大。应引入 tiktoken / 厂商 tokenizer，按真实窗口动态预算。
- **Prompt caching**：Anthropic `cache_control`、OpenAI 自动缓存命中，长会话可省 60%+ 成本，Claude Code 正是靠这个。

### 3. 项目记忆 / 指令文件

Codex 的 `AGENTS.md`、Claude Code 的 `CLAUDE.md` 是刚需——团队约定、构建命令、代码规范需要被自动注入。

- 支持分层读取：工作区根 + 子目录的 `AGENTS.md` / `MINI_CODEX.md`
- 每次会话自动加载，且能被工具写回（"帮我把这个约定记到 AGENTS.md"）

### 4. 可扩展性：MCP + Hooks

- ✅ **MCP 客户端**：已支持 Streamable HTTP 与 stdio 两种 transport，在设置里可增删改与「测试连接」，
  运行时动态注册工具（`mcp__服务__工具`）到 `registry.rs`，并按工作模式做权限门禁。
  详见 README 的「MCP 服务」一节。尚缺：SSE（旧版 HTTP+SSE transport）、持久会话复用、服务端 prompts / resources 的接入。
- **Hooks**：`PreToolUse` / `PostToolUse` / `UserPromptSubmit` 等，让用户插入格式化、lint、校验逻辑——这是 Claude Code 生态的关键。
- **斜杠命令 / Skills**：可复用的自定义 prompt 与工作流。

---

## P1：体验与能力的显著差距

### 5. 编辑器闭环（部分完成）

右侧面板的 `FileViewer` 已经能编辑：CodeMirror 6 + `Ctrl/Cmd + S` 保存，
语法高亮按需加载语言包，换行风格按文件保留，未保存状态在标签上可见、关闭前会拦截。
还没做的：

- ✅ 真正的代码编辑器（CodeMirror 6）
- 变更的逐 hunk **接受 / 拒绝 / 回滚**
- Checkpoint / Rewind：回到任意历史步骤恢复文件状态（Claude Code 的杀手锏）
- 内联 diff 应用
- 手工保存的改动目前不进「改动」面板（那里只汇总 Agent 工具产生的改动）

### 6. 规划与任务编排

- **TodoWrite 工具**：让 Agent 显式维护任务清单、前端展示进度（Claude Code 的标志性体验）
- **子 Agent / 并行执行**：大任务分解成可并行的子任务
- **续跑 / 恢复**：中断后 `--continue` 接着跑

### 7. 工具系统补全

| 缺口 | 说明 |
| --- | --- |
| `web_search` / `web_fetch` | 查最新文档、报错，刚需 |
| 多模态输入 | 读截图 / 设计稿（前端尤其需要） |
| Git 深度集成 | status / diff / commit / branch / PR，Codex 能直接开 PR |
| `apply_patch` 通用补丁 | 比 `edit_file` 的唯一匹配更鲁棒 |
| 后台长时任务 | `npm run dev` 这类不能阻塞 ReAct 循环 |
| Notebook 编辑 | 数据科学场景 |

### 8. Agent 稳定性

- **循环检测**：现在没有防止 Agent 反复调同一个工具打转的机制
- **错误恢复策略**：工具失败后如何"体面继续"已有雏形（denied 回灌），可推广到所有错误
- **轮次上限**：默认 12 偏低，Codex / Claude 基本不设硬上限，改用 token / 成本预算约束

---

## P2：协议、工程化、生态

### 9. 模型与协议

- **仅支持 OpenAI 兼容协议**是明显短板。补 Anthropic Messages（`/v1/messages`）、Gemini 协议。
- **模型路由**：小模型做摘要 / 标题 / 分类，大模型做编码，成本能降一个数量级。
- **reasoning effort / thinking budget** 可配置（现在只被动消费 `reasoning_content`）。
- **并行 tool calls** 的兼容处理（部分厂商不支持）。

### 10. 无头模式 / SDK / CI

Claude Code 有 `claude -p` 和 SDK，Codex 有 `codex exec`。这是从"玩具"到"工具"的分水岭——能被 CI、脚本、其他程序调用。

### 11. 工程与产品化

- **前端性能**：`MessageList` 没有虚拟列表，长会话会卡。
- **自动更新**（Tauri updater）、**代码签名**、多平台打包。
- **可观测性**：结构化日志、可选 OpenTelemetry、成本 / token 统计面板。
- **测试**：后端有单测，但缺 Agent 行为层的 E2E（用 mock LLM 跑全流程）。
- **并发安全**：`useChat` 的落盘防抖 + 事件消费在快速切换会话时是否有竞态，值得压测。

---

## 建议的落地顺序

```
第一阶段（对齐安全与上下文）
  审批机制 + 权限规则  →  摘要式压缩 + token 精确预算  →  AGENTS.md 记忆

第二阶段（对齐生态）
  MCP 客户端  →  Hooks  →  斜杠命令 / Skills

第三阶段（对齐体验）
  TodoWrite + 编辑器闭环  →  Checkpoint / Rewind  →  子 Agent / 并行

第四阶段（对齐工程）
  无头模式 / SDK  →  多协议(Anthropic)  →  自动更新 / 签名 / 可观测性
```

---

## 一句话总结

架构选择是对的（Rust 侧 Agent 循环、三栏 GUI、路径沙箱），起点比很多同类项目高。

但产品化的缺口集中在三块——**安全执行模型**（沙箱 + 审批 + 密钥）、**上下文工程**（摘要 + token 预算 + 缓存 + 记忆）、**生态扩展**（MCP + Hooks + Skills）。

这三块补完，才有资格和 Codex / Claude Code 放在同一张桌子上比。
