# django-mcp · Word 转 PDF 服务

基于 Django 的 Word（`.doc` / `.docx`）转 PDF 服务，同时提供三种访问方式：

- **HTML 测试页面** —— Vue 3 + Tailwind CSS（CDN），拖拽上传、在线预览
- **REST 接口** —— `POST /api/convert/`，上传文件直接返回 PDF 字节流
- **MCP 服务** —— Streamable HTTP 端点 `/mcp`，供外部 Agent 调用

一个进程即可全部提供：

```powershell
uv run uvicorn django_mcp.asgi:application --host 0.0.0.0 --port 8000
```

## 目录结构

```
django_mcp/
├── django_mcp/
│   ├── settings.py          # DEBUG / ALLOWED_HOSTS 支持环境变量
│   ├── urls.py              # 挂载 converter 应用
│   ├── asgi.py              # 把 MCP 服务挂到 Django ASGI 上
│   ├── mcp_server.py        # MCP 服务：工具定义、下载路由、可选鉴权
│   └── tests_mcp.py         # MCP 端到端测试（真实起服务 + 官方客户端）
├── converter/
│   ├── services.py          # 转换核心：Word COM + LibreOffice 双引擎
│   ├── views.py             # HTML 页面与 REST 接口
│   ├── urls.py
│   ├── tests.py
│   └── fixtures/sample.docx # 测试样例
├── examples/
│   └── mcp_client_demo.py   # MCP 客户端调用示例（可直接运行）
├── templates/index.html     # Vue + Tailwind 测试页
└── media/converted/         # 转换结果输出目录（自动创建）
```

## 环境要求

- Python `>= 3.12`（Django 6.1 要求）
- 包管理使用 [uv](https://docs.astral.sh/uv/)

### 转换引擎（至少安装一个）

| 引擎 | 平台 | 说明 |
|---|---|---|
| Microsoft Word | Windows | 通过 COM 自动化调用，依赖 `pywin32`。保真度最高 |
| LibreOffice | 全平台 | `soffice --headless --convert-to pdf`。`soffice` 需在 `PATH` 中，或位于默认安装目录 |

服务会先尝试 Word，失败则回退 LibreOffice；调用 `conversion_engines` 工具可查询当前可用引擎。

## 安装与启动

```powershell
uv sync
uv run uvicorn django_mcp.asgi:application --host 0.0.0.0 --port 8000
```

访问：

| 地址 | 说明 |
|---|---|
| `http://127.0.0.1:8000/` | HTML 测试页面 |
| `http://127.0.0.1:8000/api/convert/` | REST 接口 |
| `http://127.0.0.1:8000/mcp` | MCP 端点 |

> **注意**：`manage.py runserver` 使用 WSGI，**不会**加载 `asgi.py`，因此无法提供 MCP 服务。
> 只测试网页与 REST 接口时可以用 `uv run python manage.py runserver`，
> 需要 MCP 时必须使用 `uvicorn`。

### 只启动 MCP 服务

```powershell
uv run python -m django_mcp.mcp_server    # 默认 0.0.0.0:8001，可用 MCP_PORT 修改
```

## REST 接口

### `POST /api/convert/`

`multipart/form-data`，字段名 `file`。

| 限制 | 值 |
|---|---|
| 支持格式 | `.doc`、`.docx` |
| 最大体积 | 20 MB |

**响应**

| 状态码 | 内容 |
|---|---|
| `200` | `application/pdf` 文件流，带 `Content-Disposition: attachment` |
| `400` | `{"detail": "..."}` —— 缺少 `file`、格式或体积不合法 |
| `405` | `{"detail": "..."}` —— 非 POST 请求 |
| `500` | `{"detail": "..."}` —— 转换失败（含引擎排查提示） |

已开启 CORS（`Access-Control-Allow-Origin: *`）并豁免 CSRF，
所以 `templates/index.html` 直接双击用 `file://` 打开也能调通
（此时需把页面里的 `API_URL` 改成 `http://127.0.0.1:8000/api/convert/`）。

**示例**

```powershell
curl.exe -X POST http://127.0.0.1:8000/api/convert/ -F "file=@报告.docx" -o 报告.pdf
```

## MCP 服务

传输方式为 **Streamable HTTP**，端点默认 `/mcp`（由 `MCP_PATH` 控制）。

### 工具

#### `word_to_pdf`

把 Base64 编码的 Word 内容转换为 PDF。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `filename` | string | 是 | 原始文件名，须以 `.doc` 或 `.docx` 结尾 |
| `content_base64` | string | 是 | Word 文件的 Base64 内容（允许包含换行） |
| `return_base64` | bool | 否 | 为 `true` 时结果中附带 PDF 的 Base64 内容，默认 `false` |

#### `word_to_pdf_from_path`

转换服务器磁盘上已有的 Word 文件，**只能读取 `WORD2PDF_INPUT_DIRS` 配置目录内的文件**。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `file_path` | string | 是 | 服务器上的路径（绝对路径，或相对允许目录的相对路径） |
| `return_base64` | bool | 否 | 同上 |

#### `conversion_engines`

无参数。返回可用引擎、支持的格式、体积上限、输出目录与文件保留时间，便于 Agent 在失败前自查。

**返回示例**

```json
{
  "engines": ["microsoft-word"],
  "word_available": true,
  "ready": true,
  "supported_formats": [".doc", ".docx"],
  "max_input_mb": 20,
  "output_dir": ".../media/converted",
  "file_ttl_seconds": 86400
}
```

### 结果下载

转换结果保存在 `media/converted/`，通过普通 HTTP 拉取：

```
GET /mcp/files/<文件名>
```

文件名为 `<随机前缀>-<原名>.pdf`，随机前缀同时充当不可猜测的下载凭证。
超过 `WORD2PDF_FILE_TTL`（默认 24 小时）的文件会在下一次转换时被自动清理。

### 如何调用（三种方式）

#### 方式一：运行示例脚本（最快上手）

先启动服务，再另开一个终端运行：

```powershell
uv run python examples/mcp_client_demo.py
```

脚本会依次完成：连接 → 打印工具列表 → 查询可用引擎 → 转换示例文档 → 下载 PDF 到当前目录。
常用参数：

```powershell
uv run python examples/mcp_client_demo.py --file "C:/Users/xiaohe/桌面/报告.docx"
uv run python examples/mcp_client_demo.py --url http://192.168.1.10:8000/mcp
uv run python examples/mcp_client_demo.py --token 你的token
```

#### 方式二：MCP Inspector（官方可视化调试工具）

不需要写代码，浏览器里点点按钮就能调用（需要 Node.js）：

```powershell
npx @modelcontextprotocol/inspector
```

在打开的网页里：**Transport Type** 选 `Streamable HTTP`，**URL** 填
`http://127.0.0.1:8000/mcp`，点 Connect → Tools → List Tools → 选中工具 → Run。

#### 方式三：接入支持 MCP 的客户端

大多数客户端使用统一的 JSON 配置格式：

```json
{
  "mcpServers": {
    "word2pdf": {
      "url": "http://192.168.1.10:8000/mcp"
    }
  }
}
```

- **Claude Desktop**：设置 → Connectors → 添加自定义连接器，填入上面的 URL
- **Cursor**：写入项目根目录的 `.cursor/mcp.json`
- **Cherry Studio / 各类 IDE 插件**：在「MCP 服务器」设置里新增一条，类型选 `streamableHttp`

启用鉴权时（见 `MCP_AUTH_TOKEN`），客户端需额外携带请求头：

```
Authorization: Bearer <your-token>
```

### 用代码调用

```python
import anyio
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


async def main():
    async with streamable_http_client("http://127.0.0.1:8000/mcp") as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()                       # 握手

            tools = await session.list_tools()               # 列出工具
            print([t.name for t in tools.tools])

            result = await session.call_tool(                # 调用工具
                "conversion_engines", {}
            )
            print(result.structured_content)


anyio.run(main)
```

完整可运行版本见 `examples/mcp_client_demo.py`。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MCP_PATH` | `/mcp` | MCP 端点路径 |
| `MCP_BIND_HOST` | `0.0.0.0` | 对外主机名。设为 `127.0.0.1` / `localhost` / `::1` 时，SDK 会自动开启 DNS rebinding 保护，仅允许本机来源 |
| `MCP_AUTH_TOKEN` | 空 | 设置后 MCP 端点需携带 `Authorization: Bearer <token>`；下载链接不受影响，仍可直接访问 |
| `MCP_PORT` | `8001` | 仅独立模式（`python -m django_mcp.mcp_server`）的监听端口 |
| `WORD2PDF_OUTPUT_DIR` | `<项目根>/media/converted` | 生成 PDF 的存放目录 |
| `WORD2PDF_INPUT_DIRS` | 项目根 | `word_to_pdf_from_path` 可读目录白名单，`;` 分隔 |
| `WORD2PDF_FILE_TTL` | `86400` | 生成文件的保留秒数 |
| `WORD2PDF_PUBLIC_BASE_URL` | 空 | 让返回的 `pdf_url` 变成绝对地址，例如 `http://192.168.1.10:8000` |
| `DJANGO_DEBUG` | `1` | 设为 `0` 关闭调试模式 |
| `DJANGO_ALLOWED_HOSTS` | 空 | 逗号分隔。**局域网/外部访问时必填**，否则 Django 路由会返回 400（MCP 端点不受影响） |

**对外暴露时的最小安全配置示例**

```powershell
$env:DJANGO_DEBUG = "0"
$env:DJANGO_ALLOWED_HOSTS = "192.168.1.10"
$env:MCP_AUTH_TOKEN = "请换成一个足够随机的长字符串"
$env:WORD2PDF_PUBLIC_BASE_URL = "http://192.168.1.10:8000"
uv run uvicorn django_mcp.asgi:application --host 0.0.0.0 --port 8000
```

## 测试

```powershell
uv run python manage.py test
```

共 16 个用例，覆盖：

- 测试页面渲染、REST 接口的参数校验与错误码
- 真实 `.docx → .pdf` 转换（本机无引擎时自动跳过）
- MCP 端到端链路：后台线程启动 uvicorn，用官方 MCP 客户端完成
  `initialize → list_tools → call_tool → 下载 PDF`，并校验 MCP 与 Django 路由共存

部分用例依赖本机已安装 Microsoft Word 或 LibreOffice，否则会 `skipped`。

## 实现说明

- **双引擎回退**：`converter/services.py` 中 `convert_word_to_pdf()` 先试 Word COM，再试 LibreOffice，全部失败时汇总各引擎的错误原因一并抛出。
- **COM 线程模型**：Word COM 需要按线程 `CoInitialize`，且 Django 的请求可能落在不同线程上，因此每次转换都独立初始化/释放。
- **不阻塞事件循环**：MCP 工具写成 `async def` 并用 `anyio.to_thread.run_sync` 把阻塞的转换放到线程池执行。
- **lifespan 转发**：Django 的 ASGI handler 遇到非 `http` 的 scope 会直接抛 `ValueError`，
  而 MCP 的 `StreamableHTTPSessionManager` 依赖 `lifespan` 事件启停会话，因此 `asgi.py`
  中把 `lifespan` 单独转交给 MCP 应用。
- **模板语法冲突**：测试页里 Vue 使用 `delimiters: ['[[', ']]']`，避免与 Django 模板的 `{{ }}` 冲突。

## 常见问题

**Q：转换返回 500，提示"未检测到 LibreOffice"**

本机既没有可用的 Word COM，也没有 LibreOffice。安装 Microsoft Word，或安装 LibreOffice
（确保 `soffice` 在 `PATH` 中，或位于 `C:\Program Files\LibreOffice\program\soffice.exe`）。

**Q：`/mcp` 返回 404**

多半是用 `manage.py runserver` 启动的。MCP 需要 ASGI，请改用
`uv run uvicorn django_mcp.asgi:application`。

**Q：网页能打开，但 API 返回 400 `Invalid HTTP_HOST header`**

设置了 `DJANGO_DEBUG=0` 但没有配置 `DJANGO_ALLOWED_HOSTS`。把访问用的主机名或 IP 加进去。

**Q：跑测试时 stderr 出现 `Windows fatal exception: code 0x800706be`**

这是 Microsoft Word 的 COM 进程退出时的 RPC 提示，由测试运行器启用的 `faulthandler`
打印，不影响测试结果，正常通过 `uvicorn` 运行时不会出现。
