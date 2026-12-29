<h1 align="center">MCP Tester</h1>

<p align="center">
  <strong>MCP Server 桌面测试工具</strong><br />
  在桌面端连接任意 MCP Server：浏览能力、填参调用、查看 JSON-RPC 报文、回放历史，并在同一个 Windows 桌面应用里完成回归测试与负载测试。
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://tauri.app/"><img src="assets/badges/tauri.svg" alt="Tauri 2" /></a>
  <a href="https://react.dev/"><img src="assets/badges/react.svg" alt="React 19" /></a>
  <a href="https://www.rust-lang.org/"><img src="assets/badges/rust.svg" alt="Rust 2024" /></a>
  <a href="https://modelcontextprotocol.io/"><img src="assets/badges/mcp.svg" alt="MCP 2026-07-28" /></a>
  <a href="#系统要求"><img src="assets/badges/windows.svg" alt="Windows 10/11" /></a>
  <a href="../../releases"><img src="assets/badges/version.svg" alt="version 0.8.13" /></a>
  <a href="LICENSE"><img src="assets/badges/license.svg" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#核心功能">核心功能</a> ·
  <a href="#工具对比">工具对比</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#使用指南">使用指南</a> ·
  <a href="#7-负载测试">负载测试</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="#本地开发">本地开发</a>
</p>

<p align="center">
  <img src="assets/images/mcptester.png" alt="MCP Tester 服务器页：列出两个 MCP 服务器，提供连接、JSON、复制、编辑、删除操作；OAuth 服务器额外显示登录、诊断与清除注册。" />
</p>

MCP Tester 是一款面向 **Model Context Protocol（MCP）** 的 Windows 桌面测试客户端，支持本地 `stdio`、远程 `Streamable HTTP` 与遗留 `HTTP + SSE` 服务器。它把服务器管理、能力发现、Schema 表单调用、JSON-RPC 报文观察、调用重放、回归测试与负载测试放进同一个本地优先的应用。

- **双协议世代，自动协商** —— 支持现代世代 `2026-07-28`（`server/discover`），失败时自动回退到旧版 `initialize`，也可按服务器固定版本。
- **内置 OAuth 2.1** —— 授权码 + PKCE，支持 DCR、CIMD 与预注册客户端，补齐授权 scope、刷新 token，并提供诊断面板。
- **可观察的调用** —— Schema 表单、CodeMirror JSON 编辑器、成对配对的 JSON-RPC 报文日志，以及服务端通知与 stdio `stderr`。
- **可重复的测试** —— SQLite 调用历史与一键重放；按 Schema、历史或 LLM 提示词生成回归用例；基线对比与契约漂移报告；闭环负载测试。
- **本地优先** —— 无账号、无遥测、无云同步；安装版的敏感值进入系统凭据库，便携版数据放在可执行文件旁。MIT 开源。

> [!NOTE]
> 当前版本为 **v0.8.13**，以 Windows 为主要发布平台；界面提供简体中文与 English，全新安装默认英文。项目仍在快速迭代中。

## 核心功能

| 模块 | 能力 |
| --- | --- |
| **服务器管理** | 添加、编辑、删除 `stdio`、`Streamable HTTP`、`HTTP + SSE` 服务器；拖动排序；连接、断开、重连、健康探测；保存前可「测试连接」，逐步查看握手、协议版本与接口数量；请求头支持批量粘贴（`Name: value`、`Name=value`、cURL `-H` / `--header`），自动识别敏感项。 |
| **界面语言** | 内置简体中文与 English 两套完整文案，在设置页切换后立即生效；界面、错误提示、报告、LLM 提示词、复制内容与日期 / 数字格式均跟随语言；全新安装默认英文，已有数据或旧设置的安装保持中文。 |
| **认证与 OAuth** | 支持无认证、`Authorization` 请求头与 OAuth 2.1 授权码 + PKCE；动态客户端注册（DCR）、CIMD 与预注册客户端；token 刷新、撤销、补充授权与诊断。 |
| **接口浏览器** | 枚举 Tools、Resources、Resource Templates、Prompts；可收藏常用接口，列表按「收藏 / 最近使用 / 其他」分组，最近使用条数可配置；搜索范围可切换为「仅名称」或「名称 + 内容」（描述、参数与字段名），结果按名称匹配 / 内容匹配分组并高亮；服务端推送列表变更时自动刷新。 |
| **Schema 表单** | 根据工具的 `inputSchema` 生成表单，支持必填、类型、枚举校验；JSON 模式使用 CodeMirror，提供语法高亮、错误诊断、查找替换、折叠、跳行与顶层 Schema 补全，并可补全必填 / 插入可选 / 格式化；「必填优先」只调整字段显示顺序；校验不通过时可显式选择「仍要发送」；按接口保留未发送草稿（含表单值、JSON 原文与模式）。 |
| **调用与取消** | 发起 `tools/call`、`resources/read`、`prompts/get`；在途调用可取消；资源模板自动提取并校验变量；`Ctrl+Enter` 发送；「最近参数」一键回填。 |
| **服务器请求输入** | 支持现代世代 MRTR 与旧世代 elicitation；服务器可发起表单或 URL 输入请求，多轮交互中可接受、拒绝或稍后处理；输入超时、待处理数量与单轮请求数均有上限；输入内容写入本地历史。 |
| **结果查看** | 按 MCP 内容块渲染文本、Markdown、图片、音频、资源、链接与结构化 JSON；渲染 / 结构 / 原文三视图，请求 / 响应页签与原始 JSON-RPC 帧；复制请求、响应、成对内容、Markdown、参数、文本摘要与 HTTP 请求骨架，可选脱敏。 |
| **链路观察** | 事件面板把 JSON-RPC 请求与响应按 id 配对，展示耗时、大小与错误状态；支持按方法、关键词、仅错误筛选，支持暂停、跟随最新与导出。同时查看服务端通知和 stdio `stderr`。 |
| **历史与重放** | 调用记录落 SQLite；按服务器、方法、状态、关键词与接口筛选；一键载入调用台重放；支持复制参数、删除、清空与导出 JSON（可选原始帧）。 |
| **测试与报告** | 测试套件与用例管理；按 Schema、历史或 LLM 生成用例；运行、取消、断言与失败分类；基线对比、覆盖率、契约漂移；报告导出 HTML / JSON / JUnit / Markdown。 |
| **负载测试** | 以测试套件的用例为操作集做闭环压测：多阶段 VU 阶梯（每阶段可设置入口线性爬坡）、每 VU 独立或单会话共享、思考时间与超时；按占比或相对权重分配调用；实时看板展示 RPS、p95 / p99、错误率与活动 VU，图表按阶段着色；错误率、p99、连续传输错误与空闲超时可自动中止；结果落库并可导出 JSON。 |
| **接口清单导出** | 把已连接服务器的能力导出为接口清单 CSV、参数明细 CSV 或能力快照 JSON；接口清单 CSV 可选包含完整 Schema，CSV 文件带 UTF-8 BOM 与 CRLF，便于直接用 Excel 打开。 |
| **导入导出** | 识别 Claude Desktop / Cursor 的 `mcpServers` 与 VS Code 的 `servers` 格式；导出服务器配置时敏感值统一替换为占位符。 |
| **启动配置** | 通过 `mcptester.config.json` 预置服务器、默认服务器与自动连接；只补缺失项，不覆盖用户修改。 |
| **便携与安全** | 安装版凭据进入系统凭据库；便携模式数据随程序目录；日志字段级脱敏；超过 1 MB 的结果自动落盘。 |

几个设计目标：

- **可观察**：不只看调用结果，还能看到完整的 JSON-RPC 往返、原始帧、通知和进程输出。
- **可复现**：参数与结果可回放，测试用例带随机种子与基线，便于定位偶发问题和验证修复。
- **可迁移**：服务器配置可在 MCP Tester 与 Claude Desktop / Cursor / VS Code 的配置格式之间导入导出。

## 工具对比

MCP Tester 并不替代官方 [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector)，也不替代 [Postman 的 MCP 请求](https://learning.postman.com/docs/use/send-requests/protocols/mcp-requests/overview)，而是面向另一段工作流：一个持久化的桌面工作台，用于日常调试、可重复的回归测试与负载测试，并且不依赖 Node.js 运行时、不需要账号。

| 能力 | **MCP Tester** | **MCP Inspector**（官方参考工具） | **Postman**（MCP 请求） |
| --- | --- | --- | --- |
| 形态 | Windows 桌面应用（MSI / 便携 ZIP），不需要 Node.js 运行时 | 通过 `npx @modelcontextprotocol/inspector` 运行 Web UI、CLI 与 TUI，需要 Node.js | 桌面应用、云端工作区与 CLI |
| 传输方式 | `stdio`、`Streamable HTTP`、`HTTP + SSE` | `stdio`、`Streamable HTTP`、`HTTP + SSE` | `stdio`、`Streamable HTTP`（可切换到 Legacy 选项） |
| 协议世代 | 现代 `2026-07-28` + 多个旧版，自动协商或固定版本 | 现代与旧版，按连接协商 | 无状态与旧版，自动检测或切换 Legacy 选项 |
| OAuth | OAuth 2.1 + PKCE，DCR / CIMD / 预注册客户端，补齐 scope，诊断面板 | 完整 MCP 授权流程，含 DCR、CIMD 与共享 token 存储 | 通过 Postman 认证配置使用 OAuth |
| 调用与报文查看 | Schema 表单、JSON 编辑器、可取消调用、成对 JSON-RPC 日志、通知与 stdio `stderr` | Tools / Resources / Prompts 页签，协议与网络报文记录 | MCP 请求页签，可加脚本、断言并查看原始 JSON-RPC |
| 调用历史与重放 | SQLite 历史、筛选、一键重放与 JSON 导出 | — | 保存的请求与集合运行记录 |
| 回归测试 | 按 Schema、历史或 LLM 提示词生成用例；断言、失败分类、基线对比、覆盖率、契约漂移；HTML / JSON / JUnit / Markdown 报告 | 可用 CLI 写 CI 脚本；无内置套件、基线或漂移检测 | 脚本与 `pm.test` 断言；Collection Runner 与 CLI |
| 负载测试 | 内置闭环压测：多阶段 VU 阶梯、入口爬坡、p95 / p99、自动中止阈值 | — | — |
| 账号与数据 | 无账号、无遥测、无云同步；本地 SQLite + 系统凭据库 | 本地运行，无需账号 | Postman 账号与云端工作区 |

> [!NOTE]
> 对比信息基于各工具截至 2026 年 12 月的官方文档；"—" 表示未在官方文档中找到对应能力。功能变化较快，选型前请以各工具最新文档为准。

## 快速开始

### 下载安装

前往 [Releases](../../releases) 下载最新版本。

| 发行形态 | 适用场景 | 数据与凭据 |
| --- | --- | --- |
| **MSI 安装版** | 日常使用，支持标准安装与卸载 | 数据在系统用户目录；敏感值存入系统凭据库 |
| **便携版 ZIP** | 免安装、随身携带、隔离环境 | 数据在解压目录的 `data/`；敏感值与 OAuth token 明文保存在本地数据库 |

> [!WARNING]
> 便携版会把请求头、环境变量、OAuth refresh token 与 client secret 以明文写入 `data/mcptester.db`。请勿把包含真实凭据的便携目录对外分发。当前 MSI 未做代码签名，首次运行时 Windows 可能显示 SmartScreen 提示。

### 系统要求

| 依赖 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11（x64） |
| WebView2 | Windows 11 已内置；Windows 10 可能需要安装 WebView2 Runtime |
| Node.js | 20 或更高版本 |
| pnpm | 9 或更高版本（仓库使用 `pnpm-lock.yaml`） |
| Rust | stable，需支持 edition 2024 |
| 构建工具 | Visual Studio Build Tools（勾选「使用 C++ 的桌面开发」） |

### 从源码运行

```bash
pnpm install
pnpm tauri dev
```

首次启动会下载并编译 Rust 依赖，耗时取决于网络和机器性能。

### 构建与便携版

```bash
pnpm build        # TypeScript 类型检查 + 前端构建
pnpm tauri build  # 生成 MSI
```

MSI 产物位于 `src-tauri/target/release/bundle/msi/`。仓库同时提供带归档与校验的构建脚本：

| 命令 | 构建档位 | 产物 |
| --- | --- | --- |
| `pnpm release` | 速度优先（thin LTO、`codegen-units=16`、`opt-level=3`） | `artifacts/<version>/` |
| `pnpm release:size` | 体积优先（fat LTO、`codegen-units=1`、`opt-level=s`） | `artifacts-size/<version>/` |
| `pnpm portable` / `pnpm msi` | 仅生成对应形态 | `artifacts/<version>/` |

体积优先档需要全量重编，耗时明显更长，适合对外分发；日常开发建议使用默认档位。

如需手动制作便携版：

```powershell
pnpm tauri build --no-bundle
# 复制 src-tauri/target/release/mcptester.exe 到目标目录
# 在同目录创建空文件 mcptester.portable 即启用便携模式
```

## 使用指南

### 1. 添加并连接服务器

- 在「服务器」页点击「新建服务器」。
- `stdio`：填写命令、参数（每行一个）、环境变量和工作目录。命令解析方式建议保持 `resolve`；`cmd_shell` 存在转义风险；`never` 主要用于排障。
- `HTTP / SSE`：填写 MCP 端点 URL、请求头、超时覆盖；仅本地自签证书场景才建议勾选「允许不安全 TLS」。
- 请求头可点「批量粘贴」一次性导入多行：支持 `Name: value`、`Name=value`、`-H 'Name: value'` 与 `--header` 形式，也可直接粘贴整条 cURL 命令；重复键名、非法头名与保留头（`Host`、`Content-Length` 等）会在粘贴结果中提示，敏感键名自动勾选「敏感」。
- 认证方式三选一：**无认证**、**Authorization 请求头**（支持完整 `Bearer xxx` 或裸 token）、**OAuth 2.1**（仅 `Streamable HTTP`，详见[认证与 OAuth](#认证与-oauth)）。
- 「测试连接」只验证配置，不保存、不写历史；保存后点击「连接」，再到「接口」页枚举能力。
- 服务器较多时可拖动左侧手柄排序；接口页、历史页与测试页的服务器选择器会按连接状态分组，组内沿用该顺序。

### 2. 浏览与调用接口

- 进入「接口」页，选择已连接的服务器，必要时点击「刷新接口」。
- 顶部页签分别对应 Tools、Resources、Resource Templates、Prompts；左侧列表支持关键字搜索，`Ctrl+F` / `Cmd+F` 聚焦搜索框，`Esc` 清空。
- 接口列表按「收藏 / 最近使用 / 其他」分组；点击条目右侧星标可收藏或取消收藏，最近使用按手工调用时间倒序（失败与取消也会计入），其余接口保持服务端顺序。最近使用条数可在设置页调整（0 表示关闭，默认 10，最大 50），清空最近使用不会删除收藏。
- 搜索范围可切换：「名称」只匹配接口名与 URI；「名称 + 内容」还会匹配描述、参数名与字段名。命中结果按「名称匹配 / 内容匹配」分组并高亮，无结果时可直接切到全内容搜索。
- 调用工具时，表单会依据 JSON Schema 生成；也可以切换到 JSON 模式直接编辑参数。JSON 模式基于 CodeMirror，提供语法高亮、行列级错误诊断、查找 / 替换、折叠与跳行，并按 Schema 补全顶层字段与枚举 / 布尔值；工具栏可「补全必填」「插入可选」「格式化」，也可从「参数速查」面板插入字段。
- 表单工具栏可开启「必填优先」，把必填字段稳定地排到前面；组内仍保持服务端声明顺序，该偏好仅保存在本次运行内存中。
- 必填项缺失或类型不符时默认拦截发送，可显式点击「仍要发送」跳过前端校验；JSON 解析失败时不会提供该选项。
- 「最近参数」会列出同一服务器、同一接口的历史调用，可一键回填并撤销；切换接口时会保留尚未发送的草稿（含表单值、JSON 原文与当前模式，仅本次运行有效）。
- `Ctrl+Enter` 发送当前调用；资源模板会自动提取 `{变量}`，填写完整后才能读取；在途调用可以点击「取消」。
- 调用过程中若服务器请求输入（MRTR / elicitation），会弹出输入面板：表单模式按 Schema 生成控件并掩码敏感字段，URL 模式可打开链接；多轮请求可接受、拒绝或「稍后处理」，超时后自动失效。
- 顶部「导出接口」可把当前服务器的能力导出为 **接口清单（CSV）**、**参数明细（CSV）** 或 **能力快照（JSON）**；接口清单可选「包含完整 Schema」。导出要求服务器已连接，内容只含接口元数据，不含请求头与凭据。

### 3. 查看结果

- 结果头部展示状态、耗时、协议版本、传输类型、时间和大小。
- 「渲染」按 MCP 内容块展示；「结构」提供 JSON 树；「原文」保留原始响应。
- 结果区可在「响应 / 请求」之间切换；请求与响应优先展示线上原始 JSON-RPC 帧，缺失或超限时按调用记录重建，并标记「原始帧 / 部分原始 / 重建」。
- 多轮调用（MRTR）会显示「轮次」页签，可逐轮查看请求与响应；存在服务器输入时还会显示「输入」页签。
- 复制菜单支持：请求、响应、请求和响应（Markdown）、请求和响应（JSON）、请求参数、响应（JSON-RPC）、全部轮次（JSON）、服务器输入、HTTP 请求骨架与文本摘要；可开启「脱敏复制」，参数中的敏感字段会提前提示。
- HTTP 请求骨架仅适用于 `Streamable HTTP`，会省略 `Mcp-Session-Id` 等会话信息，并对 URL、请求头与 body 脱敏。
- 结果超过 1 MB 时数据库只保留前 1 MB，完整内容落在 `data/results/<record-id>.json`，可在结果区打开；读取超过 10 MB 的完整结果前会二次确认。

### 4. 观察链路

- 在接口页底部展开「事件面板」。
- 「报文」页签按 JSON-RPC id 配对请求与响应，显示方向、耗时、大小和状态，可按方法、关键词或「仅错误」筛选。
- 支持暂停、跟随最新、清空与导出；服务端通知和 stdio `stderr` 分别位于独立页签。
- 服务端发送 `*/list_changed` 通知时，接口列表会自动刷新。

### 5. 历史与重放

- 「历史」页记录每次工具调用、资源读取、提示词获取和探测。
- 可按服务器、方法、状态、关键词与接口筛选，查看完整参数与结果；筛选条件会同步到 URL，便于从其他页面直接定位。
- 点击「载入调用台重放」会回到接口页，自动定位服务器、接口并回填参数；也可复制参数后手工使用。
- 支持删除单条、按当前筛选清空以及导出 JSON；导出时可勾选「包含原始帧」（体积明显增大，上限 50 MB）。
- 保留天数与最大条数可在设置页调整。

### 6. 测试与报告

- 「测试」页按服务器管理套件与用例；套件必须绑定一个 MCP 服务器。用例支持 `tools/call`、`resources/read`、`prompts/get`，带优先级、风险等级与启用开关。
- 「生成用例」可按 **快速冒烟 / 标准回归 / 彻底检查** 三档生成，选择是否包含边界值、负向用例、资源、提示词与历史参数；破坏性工具默认跳过。生成结果先预览，勾选后保存，随机种子保证可复现。
- 「LLM 辅助」只导出接口定义（不含凭据与历史参数），把提示词交给任意模型后，将返回的 JSON 导入并人工复核。
- 运行时可选单用例超时与环境错误重试次数，支持运行套件、运行选中用例、取消与进度展示。
- 「测试报告」页汇总通过/失败/跳过数量、耗时、失败分类与覆盖率；可设为基线、与其他运行对比、重跑失败用例。
- 「契约漂移」会对比当前接口快照与套件基线，提示新增、删除或变更的接口。
- 报告可导出 HTML、JSON、JUnit XML 或 Markdown，并可选择是否包含敏感数据。
- 同一套件的启用用例可以直接作为[负载测试](#7-负载测试)的操作集。

### 7. 负载测试

- 「压测」页按服务器选择测试套件，操作集来自该套件中启用且非破坏性的用例。
- 「新建压测」可配置多阶段 VU 阶梯（最多 12 段，每阶段固定目标与入口爬坡）、会话模式（每 VU 独立会话 / 单会话共享）、思考时间与请求超时，并为每个操作设置调用占比或相对权重（最多 50 个操作，权重范围 1–1000）。
- 每个阶段可设置入口爬坡秒数：0 表示瞬时切换，大于 0 时在前 N 秒从上一阶段目标线性过渡到本阶段目标并保持；爬坡不能超过阶段时长，阶段边界不会中断正在执行的调用，配置对话框提供负载曲线预览。
- 风险控制：只读用例可直接运行；`write` / `unknown` 需要显式勾选授权；`destructive` 用例禁止参与压测；服务器标签包含 `prod` / `production` / `生产` 时按生产环境处理，必须再次确认授权后才能启动。
- 并发上限是保护性限制而非性能承诺：HTTP 100、SSE 20、stdio 20、共享会话 100；OAuth 服务器采用每 VU 独立会话时上限为 5。单阶段最长 3600 秒，单次压测总时长最长 7200 秒。
- 运行中实时展示 RPS、p95 / p99、错误率、活动 VU、完成调用与最近错误，并绘制按阶段着色的趋势曲线；可随时停止，未完成的调用会随会话一起收尾。
- 可设置错误率与 p99 中止阈值；连续传输错误和长时间无进展也会触发自动中止，并在结果中记录中止原因。
- 结果包含成功率、吞吐、延迟分位、错误分类（超时 / 传输 / 鉴权 / 工具错误等）、每个操作的汇总与错误样本，可导出为 JSON。
- 压测记录与测试报告一同保存在 SQLite；保留天数与最大运行数可在设置页调整。

### 8. 导入与导出

- 导入支持 **Claude Desktop / Cursor** 的 `{ "mcpServers": { ... } }` 和 **VS Code** 的 `{ "servers": { ... } }`。
- 可以从文件导入，也可以直接粘贴 JSON。
- 导入时按「键名优先 + 值模式兜底」识别敏感项；安装版写入系统凭据库，便携版随数据目录保存。
- 导出支持 `claude` 与 `vscode` 两种格式，所有敏感值统一替换为 `${MCPTESTER_SECRET}`。

## 界面语言

- 设置页的「界面语言」可在 **简体中文** 与 **English** 之间切换，保存后立即生效，无需重启。
- 全新安装默认英文；检测到已有服务器、历史或旧版设置时自动沿用中文，并把判定结果写回设置。
- 界面文案、后端错误与建议、测试报告（HTML / JUnit / Markdown）、LLM 提示词、复制内容以及日期 / 数字 / 百分比格式都会跟随当前语言。
- 切换失败时会回滚到之前的语言并提示原因，避免出现前端英文、后端中文的分裂。

## 认证与 OAuth

服务器表单提供三种认证方式：

| 方式 | 适用场景 | 说明 |
| --- | --- | --- |
| **无认证** | 本地或内网服务 | 不发送 `Authorization` |
| **Authorization 请求头** | 已有 Bearer Token / API Key | 完整 `Bearer xxx` 或裸 token 均可 |
| **OAuth 2.1** | 支持 MCP 授权规范的远程服务 | 授权码 + PKCE，仅支持 `Streamable HTTP` |

OAuth 登录流程：

1. 选择 OAuth 2.1，填写 scopes（留空时按授权服务器元数据自动选择），按需填写 `client_id`、`client_secret` 与回调地址。
2. 保存后在服务器卡片点击「登录」。应用会启动本地回调监听（默认 `http://127.0.0.1:33318/oauth/callback`）并打开系统浏览器。
3. 授权完成后 token 自动写入；连接返回 401 时提示登录，返回 403 `insufficient_scope` 时展示缺少的 scope 与「补充授权」按钮。
4. 卡片菜单提供「诊断」「退出登录」「清除注册」。诊断面板可查看端点、注册方式、PKCE、scope 与过期时间，并可强制刷新 token 或临时查看 access token。

互操作选项（高级）：

- 元数据发现不可用时，可手工填写 authorization / token / registration / issuer / revocation 端点；不规范的服务器可容忍缺少 issuer。
- 客户端注册支持 **DCR**（默认）、**CIMD**（`client_metadata_url`）与预注册 `client_id`；已用 DCR/CIMD 登录时，切换注册方式需先「清除注册」。
- 可指定 token 端点认证方式（`client_secret_basic` / `client_secret_post` / `none`）。
- 授权请求可附加额外参数（每行 `key=value`），但不能覆盖 `state`、PKCE、`client_id` 等保留参数。
- 自定义请求头默认只发往 MCP 服务器同源地址；显式开启后才会转发到跨源授权服务器，请确认不会泄露网关密钥。
- OAuth 模式会忽略 `Authorization` 请求头；未启用刷新令牌的授权仅本次会话有效，重启后需重新登录。

## 启动配置

可以在程序启动时预置服务器。示例文件见 [`mcptester.config.example.json`](mcptester.config.example.json)：

```json
{
  "mcptester": {
    "version": 1,
    "autoConnect": true,
    "defaultServer": "local-dev",
    "secretHeaders": ["X-Custom-Token"],
    "secretEnv": []
  },
  "servers": {
    "local-dev": {
      "name": "本地开发",
      "type": "http",
      "url": "http://127.0.0.1:8080/mcp",
      "headers": {
        "Authorization": "Bearer ${MCPTESTER_SECRET}"
      },
      "timeout_secs": 30
    },
    "filesystem": {
      "name": "本地文件系统",
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\data"],
      "env": {},
      "shell_wrap": "resolve"
    }
  }
}
```

**查找顺序**

1. 命令行参数 `--config <path>`
2. 环境变量 `MCPTESTER_CONFIG`
3. 可执行文件所在目录下的 `mcptester.config.json`
4. 数据目录下的 `mcptester.config.json`
5. Tauri 资源目录下的 `mcptester.config.json`

**应用规则**

- 只补充尚未应用过的服务器，**永不覆盖**已有配置。
- 已删除的预置服务器不会自动复活；可在设置页点击「重新应用配置」补回缺失项。
- `autoConnect` 与 `defaultServer` 只在首次 seed 或手动重新应用时生效。
- `secretHeaders` / `secretEnv` 用于把额外的键名标记为敏感项；值写成 `${MCPTESTER_SECRET}` 表示「待配置」，不会写入数据库或凭据库。
- 由配置文件预置的服务器，其请求头和环境变量会以明文保存在本地 SQLite；导出时仍会脱敏。
- OAuth 配置不通过启动配置文件预置，请在服务器编辑页登录后保存；已有 OAuth 服务器仍可参与 `autoConnect`。

> [!IMPORTANT]
> 不要把含真实凭据的 `mcptester.config.json` 提交到版本库。仓库中的 `.gitignore` 已忽略该文件，仅保留示例文件。

## 数据与便携模式

| 模式 | 触发方式 | 数据目录 | 凭据存储 |
| --- | --- | --- | --- |
| **安装模式** | 默认 | `%APPDATA%\com.mcptester.desktop` | 系统凭据库（含 OAuth token） |
| **便携模式** | 可执行文件旁存在 `mcptester.portable` | `<程序目录>\data` | 本地数据库明文（含 OAuth token） |
| **自定义目录** | 设置 `MCPTESTER_DATA_DIR` | 指定目录（相对路径按程序目录解析） | 由便携标记决定 |

如果便携目录不可写，应用会回退到用户数据目录，并在设置页提示本次运行未启用便携凭据策略。

常见文件：

| 路径 | 内容 |
| --- | --- |
| `mcptester.db` | 服务器配置、OAuth 凭据、设置、调用历史、测试报告、压测记录与接口使用记录（收藏 / 最近使用） |
| `results/` | 超过 1 MB 的完整调用结果 |
| `logs/` | 按天滚动的运行日志 |
| `mcptester.config.json` | 可选的启动配置 |

安装模式的日志默认位于 `%LOCALAPPDATA%\com.mcptester.desktop\logs`；完整路径以设置页显示为准。

## 安全设计

- **凭据隔离**：安装模式下敏感请求头、环境变量、OAuth refresh token 与 client secret 写入操作系统凭据库（Windows Credential Manager / macOS Keychain / Linux Secret Service），SQLite 只保存引用索引。
- **OAuth 边界**：access token 不落库；退出登录会清除本地 token，配置撤销端点时同时尝试远程撤销；`403 insufficient_scope` 只申请缺失的 scope。
- **掩码编辑**：界面只展示 `Beare****5678` 形式的掩码；编辑时留空表示不修改，输入新值才会替换，避免把掩码误写回凭据库。
- **导出脱敏**：导出服务器配置时，敏感值统一替换为 `${MCPTESTER_SECRET}`，不会带出明文。历史记录导出保留原始请求与响应；测试报告导出默认不包含敏感数据。分享前请自行确认内容。
- **复制脱敏**：复制菜单提供「脱敏复制」；参数、JSON-RPC 帧、HTTP 请求骨架与文本摘要会对 Bearer Token、JWT、`sk-` 密钥、URL token 参数和 userinfo 打码。
- **日志脱敏**：按精确字段名匹配敏感字段，并对 Bearer Token、JWT、`sk-` 密钥、URL token 参数和 URL userinfo 做值模式打码；`stderr` 与通知只进入内存缓冲，不写入日志文件。
- **本机优先**：应用不包含遥测或云端同步，服务器配置、调用历史、测试报告和响应内容只保存在本机。
- **压测边界**：压测使用独立的临时会话，不注册到连接管理器，也不写入报文日志；只读用例可直接运行，`write` / `unknown` 需显式授权，`destructive` 禁止压测，生产标签需二次确认，并设有并发与时长硬上限。
- **接口清单导出**：接口清单、参数明细与能力快照只包含接口元数据与 Schema，不包含请求头、环境变量或凭据。
- **交互输入**：服务器请求的输入内容会写入本地历史；表单模式对敏感字段显示掩码，JSON 模式不掩码；挂起请求设有数量、超时与单轮上限。
- **显式风险开关**：「允许不安全 TLS」仅用于本地自签证书，默认关闭；跨源 OAuth 请求头转发默认关闭；便携模式的明文凭据风险会在界面中明确提示。

## 协议支持

| 世代 | 协议版本 | 协商方式 |
| --- | --- | --- |
| **现代世代** | `2026-07-28` | `server/discover` |
| **旧世代** | `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05` | `initialize` 握手 |

默认自动协商：优先尝试现代世代，失败后回退到最新的旧世代版本。也可以在服务器配置中固定 `2026-07-28` 或 `2025-11-25`。

已支持的交互包括：

- `tools/list`、`tools/call`
- `resources/list`、`resources/read`、`resources/templates/list`
- `prompts/list`、`prompts/get`
- `subscriptions/listen`（现代世代列表变更通知）
- 旧世代 `ping` 健康探测；现代世代使用幂等枚举探测
- 调用取消与在途请求中止
- OAuth 2.1 授权码 + PKCE，含 RFC 9728 资源元数据、RFC 8414 授权服务器元数据、DCR 与 CIMD 客户端注册
- `x-mcp-header` 参数头（`2026-07-28` + `Streamable HTTP` + `tools/call`，仅顶层 `string` / `integer` / `boolean` 参数）
- 服务器请求输入：现代世代 MRTR 多轮交互与旧世代 elicitation（表单 / URL）

> [!NOTE]
> `HTTP + SSE` 是 MCP 规范中已弃用的旧传输，仅为兼容旧服务器保留。新项目建议使用 `Streamable HTTP`。

## 技术架构

```mermaid
flowchart LR
    subgraph FE["前端 · React 19 + TypeScript"]
        UI["Servers / Explorer / History / Tests / Reports / LoadTest / Settings"]
        STATE["TanStack Query + Zustand"]
        UI <--> STATE
    end

    subgraph BE["后端 · Rust / Tauri 2"]
        CMD["Tauri Commands"]
        MGR["Connection Manager"]
        OAUTH["OAuth 2.1 Service"]
        TEST["Test Runner"]
        LOAD["Load Engine"]
        WIRE["JSON-RPC Wire Log"]
        DB[("SQLite")]
        KEY[("OS Keychain")]
        LOG["Rolling Logs"]
    end

    FE -->|Tauri IPC| CMD
    CMD --> MGR
    CMD --> OAUTH
    CMD --> TEST
    CMD --> LOAD
    MGR --> WIRE
    TEST --> MGR
    LOAD -.->|独立临时会话| SERVER
    OAUTH --> KEY
    CMD --> DB
    CMD --> LOG

    MGR --> STDIO["stdio"]
    MGR --> HTTP["Streamable HTTP"]
    MGR --> SSE["HTTP + SSE"]
    STDIO --> SERVER["MCP Server"]
    HTTP --> SERVER
    SSE --> SERVER
```

| 层 | 选型 |
| --- | --- |
| 桌面框架 | Tauri 2 |
| 前端 | React 19、TypeScript、Vite、Tailwind CSS |
| 路由与状态 | React Router、TanStack Query、Zustand |
| 后端 | Rust 2024、Tokio、rmcp 3.5 |
| 认证 | OAuth 2.1（oauth2 5.0）、reqwest 0.13 |
| 凭据 | keyring-core + 平台原生凭据库（含 OAuth token） |
| 存储 | SQLite（rusqlite，bundled） |
| 日志 | tracing + tracing-appender（按天滚动） |
| 界面语言 | 应用内 i18n（zh-CN / en-US），前端 catalog 与 Rust 侧词条共用 key 结构 |
| JSON 编辑 | CodeMirror 6（语法诊断、Schema 顶层补全、查找替换） |
| 负载测试 | 内置闭环 VU 引擎（Tokio 任务、watch 取消、阶段时间表、滚动窗口分位统计） |
| 测试 | Vitest、Testing Library、cargo test、内置 mock MCP server、OAuth 与压测流程集成测试 |

## 本地开发

### 质量校验

```bash
pnpm lint
pnpm test

cd src-tauri
cargo test --features mock-server
cargo clippy --all-targets
```

### 内置 Mock Server

仓库自带一个确定性的 mock MCP 服务器，覆盖工具调用、资源、资源模板、提示词、列表变更通知、双世代协商与 OAuth 登录。

```bash
cd src-tauri
cargo run --features mock-server --bin mock-mcp-server -- --transport http --port 18080
```

然后在应用中添加服务器，URL 填 `http://127.0.0.1:18080/mcp`。

常用参数：

- `--transport stdio|http|sse`
- `--era both|modern|legacy`
- `--port 18080`
- `--fastmcp-compat --token mock-token`：模拟 FastMCP / Python 服务端的鉴权与会话行为
- `--oauth`：启用 OAuth 2.1 模拟；可配合 `--oauth-no-refresh`、`--oauth-dcr-secret`、`--oauth-token-ttl <秒>`、`--oauth-cimd`、`--oauth-require-authorize-param key=value` 覆盖注册方式、token 有效期与授权参数校验

### Probe CLI

不启动桌面界面时，可以用 `probe` 直接连接并调用。该工具默认不参与 release 构建，需要显式开启 `dev-tools`：

```bash
cd src-tauri
cargo run --features dev-tools --bin probe -- \
  --http http://127.0.0.1:18080/mcp \
  --tool echo \
  --args '{"text":"hello"}'
```

`--stdio` 模式可用于调试本地进程型服务器。

## 项目结构

```text
.
├─ src/                         # React 前端
│  ├─ pages/                    # 服务器 / 接口 / 历史 / 测试 / 报告 / 压测 / 设置
│  ├─ components/               # Schema 表单、CodeMirror JSON 编辑器、结果与报文查看器、OAuth 弹窗、事件面板
│  │  └─ loadtest/              # 压测配置、负载曲线、实时看板与结果视图
│  ├─ api/                      # Tauri IPC 封装
│  ├─ stores/                   # 重放、草稿、语言、接口选择与 Toast 状态
│  └─ i18n/                     # 简体中文 / English 文案
├─ src-tauri/
│  ├─ locales/                  # 后端 zh-CN / en-US 词条
│  ├─ src/i18n.rs               # 后端国际化：错误、报告与提示词
│  ├─ src/mcp/                  # 连接、传输、模型、报文日志
│  │  └─ oauth/                 # OAuth 2.1 登录、注册身份与凭据存储
│  ├─ src/commands/             # Tauri 命令
│  ├─ src/storage/              # SQLite 仓储与迁移
│  ├─ src/testing/              # 测试生成、断言、覆盖率、契约与报告
│  ├─ src/loadtest/             # 压测引擎、会话、指标与校验
│  ├─ src/bootstrap/            # 目录解析、启动配置
│  ├─ src/bin/                  # mock-mcp-server / probe
│  └─ tests/                    # MCP 客户端、OAuth 与压测集成测试
├─ assets/
│  ├─ badges/                   # 本地 SVG 徽章（不请求外部图片）
│  └─ images/                   # README 截图
├─ LICENSE
├─ llms.txt                     # 面向 LLM 的概要与链接
├─ mcptester.config.example.json
├─ package.json
├─ README.md
└─ README.zh-CN.md
```

## 已知限制

- 当前仅配置并发布 Windows MSI；macOS / Linux 的代码路径尚未打包验证。
- 界面语言目前只有简体中文与 English，更多语言尚未提供。
- JSON 模式的补全只覆盖顶层字段与枚举 / 布尔值，嵌套字段需要手工输入。
- 掉线后的自动重连仍在开发中；当前通过页面顶部的「重连」按钮恢复。
- OAuth 仅支持授权码 + PKCE 与 Streamable HTTP，暂不支持设备码、客户端凭据模式，也不适用于遗留 `HTTP + SSE`。
- 超过 1 MB 的调用结果在数据库中只保留前 1 MB，完整内容需从 `results/` 打开。
- 旧版 `HTTP + SSE` 传输仅用于兼容，部分新服务器可能不再支持。
- 压测采用闭环固定 / 阶梯 VU 模型，不包含 open-loop 恒定速率、预热采样与分布式执行；并发上限只是保护性限制，结果不代表服务端容量承诺。
- 压测的调用参数取自用例中的固定参数，运行时不会变异参数或替换随机变量。

## 常见问题

**MCP Tester 能替代 MCP Inspector 吗？**
不能替代，两者定位不同。[MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector) 是官方参考工具，适合快速手测与脚本化 CLI 检查；MCP Tester 是桌面应用，面向更长的测试闭环：持久化的服务器配置与调用历史、带基线与契约漂移报告的回归套件，以及内置负载测试。详见[工具对比](#工具对比)，很多开发者会同时保留两者。

**支持哪些操作系统？**
仅 Windows 10 / 11（x64）。macOS / Linux 的代码路径已存在，但尚未打包验证，见[已知限制](#已知限制)。

**支持哪些 MCP 协议版本和传输方式？**
现代世代 `2026-07-28`（`server/discover`）与旧世代 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`（`initialize` 握手）；传输支持 `stdio`、`Streamable HTTP` 与遗留 `HTTP + SSE`。默认自动协商（先现代世代，失败再回退到最新旧版），也可按服务器固定版本。详见[协议支持](#协议支持)。

**能连接需要 OAuth 的远程服务器吗？**
可以。`Streamable HTTP` 服务器支持 OAuth 2.1 授权码 + PKCE，客户端注册支持 DCR、CIMD 或预注册，也支持 `Authorization` 请求头方式；内置 OAuth 诊断、`403 insufficient_scope` 补充授权与 token 刷新 / 撤销。遗留 `HTTP + SSE` 只支持请求头鉴权。

**我的数据会被上传吗？**
不会。MCP Tester 没有遥测，也不做云同步：服务器配置、调用历史、测试报告与压测记录只保存在本机 SQLite；安装版的敏感值进入系统凭据库。便携版会把 token 等以明文写入可执行文件旁的 `data/mcptester.db`，请勿分发包含真实凭据的便携目录。

**为什么首次运行 Windows 会弹 SmartScreen 提示？**
当前 MSI 未做代码签名，Windows 首次运行可能提示。请只从 [Releases](../../releases) 下载构建产物，并核对发布页附带的 `SHA256SUMS.txt`。

**可以在 CI 里跑回归测试吗？**
目前不能直接跑：测试套件、运行记录与报告都在桌面应用内，`probe` CLI 是开发工具，不包含在正式构建中。报告可导出为 HTML、JSON、JUnit XML 或 Markdown 供 CI 使用；如果现在就需要脚本化的 MCP 检查，官方 MCP Inspector CLI 或 Postman CLI 是很好的补充。

**负载测试会不会误伤生产服务器？**
压测只使用套件中已启用且非破坏性的用例：`write` / `unknown` 用例必须显式授权，`destructive` 用例直接排除，带 `prod` / `production` / `生产` 标签的服务器需要二次确认。并发与时长都有硬上限；错误率、p99、连续传输错误或长时间无进展都会触发自动中止。详见[负载测试](#7-负载测试)。

**界面为什么默认是英文？如何切换中文？**
界面内置简体中文与 English，可在设置页即时切换。全新安装默认英文，已有数据或旧版设置的安装保持中文，详见[界面语言](#界面语言)。

**MCP Tester 是开源的吗？**
是，基于 [MIT License](LICENSE) 开源。欢迎在 GitHub 提交 issue 和 Pull Request。

## Roadmap

- [ ] macOS / Linux 打包与签名
- [ ] 自动重连与连接保活
- [x] 英文界面（v0.8.0）
- [ ] OAuth 设备码与企业 SSO 场景
- [ ] CI 与自动发布

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

Copyright © 2026 alex2026a
