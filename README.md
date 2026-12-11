# mini-codex

一个本地优先的桌面 AI 编程助手：自带文件读写、代码搜索、命令执行能力，由大模型自主编排完成编码任务。

底层用 Tauri 2 + Rust 做后端，前端是 React 19 + TypeScript + Vite + Tailwind CSS 4。所有对话与配置都留在本机，只有模型请求会发往你自己配置的厂商。

![主界面](screnshots/Snipaste_2026-12-11_14-19-39.png)

## 特性

- **后端 ReAct 循环**：整个「思考 → 行动 → 观察」的循环跑在 Rust 侧，前端只消费事件流。长时间任务不会因为界面卡顿或切窗口而中断。
- **三种工作模式**：Agent（自主执行）、Plan（只调研并产出计划）、只读（只检索和阅读），输入框和设置里都能一键切换。
- **工作区沙箱**：所有文件操作都被限制在选定的工作区目录内，拒绝绝对路径、拒绝 `..` 越界、符号链接穿透也会被拦下。
- **兼容任意 OpenAI 协议端点**：内置 OpenAI、DeepSeek、Kimi、GLM、通义千问、SiliconFlow、Ollama 等模板，也可以手填 Base URL。
- **流式输出与思维链**：逐字返回，DeepSeek R1 等模型的 `reasoning_content` 会单独折叠展示。
- **可回看的执行过程**：每次工具调用都有独立卡片，文件改动直接给出 unified diff。
- **一体化工作面板**：文件树、代码查看、集成终端、改动列表，宽度可拖拽。
- **MCP 客户端**：可配置任意多个 MCP 服务（Streamable HTTP 或 stdio），运行时动态拉取它们的工具交给模型调用。

## 界面

界面分成三栏：

| 区域 | 内容 |
| --- | --- |
| 左侧 | 会话列表，按项目（工作区）分组，支持搜索、重命名与一键打开项目目录 |
| 中间 | 对话流：正文、思维链、工具卡片、diff 预览 |
| 右侧 | 可折叠面板：文件树 / 代码编辑 / 终端 / 改动 / 浏览器 |

对话流里，正文、可折叠的思维链、工具卡片和文件 diff 依次排布：

![对话与执行过程](screnshots/Snipaste_2026-12-11_14-21-30.png)

设置里管理厂商、API Key、模型列表与 MCP 服务，所有配置只写在本机：

![设置 · 模型配置](screnshots/Snipaste_2026-12-11_14-20-14.png)

右侧面板的「浏览器」用**原生子 Webview** 承载网页，而不是 `<iframe>`：`X-Frame-Options`（Django 的默认值就是 `DENY`）与 `CSP: frame-ancestors` 只约束 iframe，`localhost` 上的开发服务器往往正好命中，表现为面板一片空白。原生视图是独立的顶层浏览上下文，不受这两类响应头影响。代价是它浮在所有 HTML 之上，所以切走 tab 会销毁、打开设置弹窗会临时隐藏。

> ⚠️ `src-tauri/src/browser.rs` 里的命令必须保留 `#[tauri::command(async)]`。`Window::add_child` 会阻塞等待主线程执行创建任务，而同步命令是在调用线程上内联执行的——Windows 下就是主线程，改成同步会直接把应用死锁（视图建不出来 + 整个界面卡死）。Tauri 官方「多窗口」文档对此有同样的要求（wry#583）。

「文件」面板里 HTML / XHTML / SVG 文件的右侧有一个地球图标，点一下就会把该文件送进浏览器视图渲染（文件查看器右上角也有同样的按钮）。相对路径到 `file://` 地址的转换由后端的 `browser_file_url` 完成，顺带过一遍工作区沙箱。

文件查看器还会直接预览图片：`png / jpg / jpeg / gif / webp / bmp / ico / avif` 由后端读成 data URL（`ws_read_image`，上限 8 MB，超限会给出提示），前端以棋盘格底居中渲染，透明 PNG 也能看清边界。SVG 不在此列——它是 XML，看源码更有用，要看渲染效果用上面的地球图标。

文本文件则是 **CodeMirror 6 编辑器**，可直接改、`Ctrl/Cmd + S` 保存（右上角也有按钮，未保存时标签上会出现小圆点，关闭标签前会拦一道确认）。几个要点：

- 读取走 `ws_read_document` 而不是 `ws_read_file`：后者是给模型看的预览，会截断行数与超长行，拿它的结果保存会把文件改短。超过 40 万字符或二进制文件自动退化成只读。
- 换行风格按文件原样保留（`EditorState.lineSeparator`），在 CRLF 项目里改一行不会把整个文件的行尾都换掉。
- 语言包来自 `@codemirror/language-data`，按需动态 `import`，Vite 各自拆成 chunk，只有真正打开对应类型的文件才下载。
- 编辑器是非受控的：内容由 CodeMirror 自己持有，换文件靠改 `key` 重新挂载，避免把父组件 state 回灌导致光标与撤销栈丢失。
- 配色引用 `index.css` 里的 `--color-*` / `--code-*` 变量，明暗主题切换不需要重建编辑器。

编辑器的保存**不会**出现在「改动」面板里——那里只汇总 Agent 工具产生的改动。

常用快捷键：

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl/Cmd + ,` | 打开设置 |
| `Ctrl/Cmd + K` | 聚焦会话搜索 |
| `Ctrl/Cmd + N` | 新建会话 |
| `Ctrl/Cmd + S` | 保存右侧编辑器里的当前文件 |
| `Enter` / `Shift + Enter` | 发送 / 换行 |
| `↑` / `↓` | 终端里的命令历史 |

## 快速开始

### 前置要求

- **Node.js** 18+ 与 npm（或 pnpm）
- **Rust** stable 工具链（`rustup` 安装）
- **Windows**：WebView2 运行时（Win10/11 通常自带）+ MSVC 生成工具
- **macOS**：Xcode Command Line Tools
- **Linux**：见 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)

### 开发

```bash
pnpm install          # 或 npm install
pnpm tauri:dev        # 启动桌面应用（Vite 端口固定 1420）
```

只想调前端可以单独跑 `pnpm dev`，此时处于**浏览器预览模式**：不会连接真实后端，聊天走本地模拟输出，设置与聊天记录存在 `localStorage`。

### 构建

```bash
pnpm tauri:build      # 产出安装包，见 src-tauri/target/release/bundle/
```

## 配置模型

打开设置（`Ctrl/Cmd + ,`）→ 从模板添加厂商 → 填 API Key → 点「从接口获取」拉模型列表，或手动添加模型名 → 「测试连接」发一条 `max_tokens=8` 的最小请求验证。

API Key 为空时会跳过鉴权，方便对接 Ollama 这类本地推理服务。

## 工作模式

模式决定 Agent 能用哪些工具，以及 system prompt 怎么要求它。切换入口有两个：输入框左侧的模式按钮（点击循环切换）和设置里的「工作模式」。

| 模式 | 可用工具 | 行为 |
| --- | --- | --- |
| `agent` | 全部 7 个 | 自主读写文件、执行命令，直到任务完成 |
| `plan` | 4 个只读工具 | 调研现状后输出编号计划，不改动任何文件，提示用户切到 Agent 执行 |
| `readonly` | 4 个只读工具 | 只能检索和阅读，回答中明确说明未做改动 |

拦截是两层的：只读模式**不会把写类工具暴露给模型**；即使模型硬要调用，后端也会返回 `denied` 并把拒绝理由回灌，让循环体面地继续而不是报错。

## 工具清单

| 工具 | 说明 | Agent | Plan / 只读 |
| --- | :-- | :---: | :---: |
| `list_dir` | 列出目录条目 | ✅ | ✅ |
| `read_file` | 按行区间读取文本文件 | ✅ | ✅ |
| `search_files` | 按 glob 匹配文件名或路径 | ✅ | ✅ |
| `grep` | 在工作区内容里搜文本 | ✅ | ✅ |
| `write_file` | 整体写入 / 新建文件 | ✅ | ❌ |
| `edit_file` | 精确字符串替换（要求唯一匹配） | ✅ | ❌ |
| `run_command` | 执行 shell 命令并返回输出 | ✅ | ❌ |

遍历时会自动跳过 `.git`、`node_modules`、`target`、`dist`、`.venv` 等目录；单文件超过 2 MB 不参与搜索，读取有行数与字符数上限，避免把上下文打爆。

## MCP 服务

设置（`Ctrl/Cmd + ,`）→ 左栏「MCP 服务」，可以从模板添加，也可以手动配置。支持两种传输：

| 传输 | 用途 | 关键字段 |
| --- | --- | --- |
| `Streamable HTTP` | 远端或本地 HTTP 上的 MCP 服务（最常见） | 服务地址、可选鉴权 Token |
| `stdio` | 以子进程方式启动的 MCP 服务 | 启动命令、命令参数、环境变量 |

配置存进 `settings.json` 的 `mcpServers` 字段，形如：

```json
{
  "mcpServers": [
    {
      "id": "mcp_1",
      "name": "word2pdf",
      "enabled": true,
      "transport": "http",
      "url": "http://127.0.0.1:8000/mcp",
      "authToken": "",
      "command": "",
      "args": [],
      "env": {},
      "readOnly": false
    }
  ]
}
```

### 工具是怎么接进来的

1. 每次任务开始前，后端并发连接所有 `enabled` 的服务，走 `initialize → notifications/initialized → tools/list`；
2. 每个工具登记成 `mcp__<服务 slug>__<工具名>`，描述前面加上 `[MCP · 服务名]`；
3. 模型调用时后端再新建一个会话执行 `tools/call`，把 `content` 与 `structuredContent` 拼成文本回灌。

几个已考虑到的点：

- **单个服务连不上不会中断任务**：只会在对话里推一条提示并跳过它的工具，其余服务与内置工具照常。
- **不依赖工作空间**：MCP 工具在没有选择工作空间时也能用（内置文件/命令工具仍然需要）。
- **工具名清洗**：服务名压成 `[a-z0-9_]` 的 slug，工具名里的非法字符替换成 `_`，总长截到 64，满足 OpenAI function name 的约束；服务重名时自动加序号。
- **权限门禁**：MCP 工具默认只在 Agent 模式暴露。服务勾选「规划 / 只读模式下也允许调用」后，Plan 与只读模式才把它发给模型；即使模型硬要调用，后端也会返回 `denied`。
- **鉴权**：填了 Token 就以 `Authorization: Bearer <token>` 发送，每次会话都会带上。
- **无状态会话**：每个请求独立握手、用完即弃，不维护跨请求连接池，也不会有子进程残留。

### 「测试连接」

每个服务卡片都有「测试连接」，会真实握手一次并列出该服务暴露的工具、协议版本与服务端返回的说明。排查配置问题先点它。

### 示例：本地 Word 转 PDF

服务侧（`django-mcp`）按它自己的 README 启动：

```powershell
uv run uvicorn django_mcp.asgi:application --host 0.0.0.0 --port 8000
```

客户端侧选模板「Word 转 PDF」（地址已预填 `http://127.0.0.1:8000/mcp`），点「测试连接」应当看到 `word_to_pdf`、`word_to_pdf_from_path`、`conversion_engines` 三个工具。之后在 Agent 模式下直接说「把这个 docx 转成 PDF」即可。

`stdio` 传输在 Windows 下统一由 `cmd /C` 启动，所以 `npx`、`uv` 这类脚本可以直接写进「启动命令」，不需要手动补 `.cmd`。

## 架构

```
src/                     前端：只负责渲染与设置
  hooks/useChat.ts       消费 Agent 事件流，维护会话状态
  lib/api.ts             IPC 封装与事件类型
  components/            Composer、MessageList、SidePanel、SettingsDialog 等

src-tauri/src/           后端：Agent 与工具的真身
  agent/
    mod.rs               agent_run 命令入口
    mode.rs              三种模式与工具白名单
    prompt.rs            ReAct system prompt 组装
    registry.rs          工具 schema + 执行 + 结果格式化
    react.rs             主循环、单轮请求、上下文压缩
    event.rs             推给前端的事件流
  tools/
    fs.rs                列目录、读写与编辑文件
    search.rs            文件名 glob 与内容检索
    shell.rs             shell 选择与命令执行
    mod.rs               公共常量与编码/截断小工具
  mcp/
    mod.rs               MCP 类型、工具名生成、工具注册与「测试连接」命令
    http.rs              Streamable HTTP：JSON-RPC over POST + SSE 响应解析
    stdio.rs             子进程：换行分隔的 JSON-RPC，Windows 下走 cmd /C
  llm.rs                 OpenAI 兼容的流式对话（裸对话原语）
  workspace.rs           工作区路径沙箱
  settings.rs            settings.json 读写（含 MCP 服务配置）
  storage.rs             conversations.json 原子写入
```

### 一次任务是怎么跑的

1. 前端调一次 `agent_run`，带上历史消息、模式、工作区、模型配置与 MCP 服务列表。
2. 后端先连接启用的 MCP 服务、登记它们的工具，再按模式组装 system prompt（ReAct 规则 + 工作区约束 + MCP 说明 + 收尾要求），把过滤后的工具 schema 一起发出。
3. 模型返回正文 / 思维链 / 工具调用，后端边流式转发边累积工具参数。
4. 有工具调用就**在后端直接执行**，结果作为 `tool` 消息回灌，进入下一轮。
5. 重复 3–4，直到模型不再调用工具、用户取消、或触及轮次上限（1–40，默认 12）。

长任务跑到后期消息会很长，`react.rs` 里的 `compact()` 会折叠较早的工具输出。它只替换 `tool` 消息的正文，**不动 assistant 的 `tool_calls` 与 `tool` 结果的配对关系**——破坏配对会让厂商直接返回 400。

### 事件协议

前端通过 `Channel` 接收以下 `AgentEvent`：

| 事件 | 含义 |
| --- | --- |
| `step` | 新一轮开始（`turn` / `maxTurns` / `mode`） |
| `delta` / `reasoning` | 正文与思维链增量 |
| `toolStart` | 即将执行某个工具（含原始 `args`） |
| `toolEnd` | 执行结束，带 `status`（`done` / `error` / `denied`）、输出与文件改动 |
| `notice` | 提示性文案，例如触及轮次上限或上下文被折叠 |
| `done` | 任务结束（含 `turns`、`stopped`、`finishReason`） |
| `error` | 请求失败 |

## 数据与隐私

配置和聊天记录都在应用数据目录下，应用内提供了「打开数据目录」入口，可以直接在文件管理器里查看：

| 文件 | 内容 |
| --- | --- |
| `settings.json` | 厂商、API Key、模型、模式、shell、MCP 服务列表等 |
| `conversations.json` | 全部会话与消息（原子写入，避免半截文件） |

各平台目录：

- **Windows**：`%APPDATA%\com.xiaohe.mini-codex\`
- **macOS**：`~/Library/Application Support/com.xiaohe.mini-codex/`
- **Linux**：`~/.config/com.xiaohe.mini-codex/`

除了「模型请求」与「你配置的 MCP 服务」之外，应用不做任何网络通信；API Key 与 MCP 鉴权 Token 都只存在于本机配置文件里。

## 安全边界

**路径沙箱**（`workspace.rs`）对所有文件工具生效，三道防线：

1. 拒绝绝对路径与盘符写法；
2. 逐段归一化 `..`，越界立即报错；
3. 对已存在的目标做 `canonicalize` 校验，挡住符号链接穿透。

**命令执行没有沙箱**：`run_command` 会以你的用户身份在系统里真实执行，能访问工作区之外的文件。Agent 模式下请把它当作「你自己在终端里敲命令」来看待，不要在不受信任的项目里放开跑。需要保险时切到 `plan` 或 `readonly`。

**MCP 工具也不受沙箱约束**：它们跑在别的进程或别的机器上，能力完全由那个服务决定。只添加你信任的 MCP 服务；`stdio` 传输会以你的用户身份启动命令，等同于在终端里执行。不确定是否有副作用时，别勾「规划 / 只读模式下也允许调用」。

## 开发

```bash
cd src-tauri
cargo test            # 单元测试（模式白名单、消息构造、上下文压缩、原子写入、MCP 命名与解析等）
cargo check           # 快速编译检查

npx tsc --noEmit      # 前端类型检查
```

还有一个默认忽略的 MCP 联调用例，需要本机先把服务跑起来：

```powershell
$env:MINI_CODEX_TEST_MCP_URL = "http://127.0.0.1:8000/mcp"
cd src-tauri; cargo test --lib live_probe -- --ignored --nocapture
```

### 扩展点

- **加工具**：在 `agent/registry.rs` 的 `all_schemas()` 里加 schema、`ALL_TOOLS` 里登记名字、`run()` 里加分支，再去 `src/lib/tools.ts` 的 `TOOL_META` 补一个中文名。
- **加 MCP 传输**：在 `mcp/` 下加一个模块，实现 `probe()` 与 `call_tool()` 两个函数，再到 `mcp/mod.rs` 的 `is_stdio()` 分发处加分支；`McpServer.transport` 是字符串，前端加一个传输按钮即可。
- **加模式**：改 `agent/mode.rs` 的枚举、`allows()` 与 `prompt.rs` 的三处文案即可，ReAct 循环本身不用动。
- **换厂商**：`src/lib/providers.ts` 里维护模板列表。

## 已知限制

- 上下文压缩是「折叠较早工具输出」的轻量策略，没有做 LLM 摘要，超长会话仍可能触到模型窗口上限。
- `edit_file` 要求 `old_string` 在文件中唯一，重复代码块需要补上下文或显式 `replace_all`。
- 单次任务默认 12 轮工具调用（上限 40），特别大的重构建议拆成几次提问。
- 只支持 OpenAI 兼容的 `/chat/completions`，不兼容 Anthropic Messages 等异构协议。
