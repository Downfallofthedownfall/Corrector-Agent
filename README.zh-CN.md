# Corrector-Agent

[English](README.md) · **简体中文** · [Deutsch](README.de.md)

Corrector-Agent 批改仓库里的作业：读一份提交文件（PDF、Markdown、LaTeX、Jupyter notebook、代码……），对照题目逐题检查，再用三种方式之一给出反馈：

| 模式 | 结果 |
|---|---|
| `gui` | 只在桌面/网页 GUI 里显示文字反馈，可复制或导出 Markdown |
| `issue` | 用 `gh` CLI 在 GitHub issue 下发评论，或新建 issue |
| `pr` | 用 `gh` CLI 新建分支，提交批改报告；编程作业还可以把精确的代码修改作为独立的 commit 放进同一个 PR（人工确认 diff 后才推送） |

除 GitHub 仓库和本地目录外，新建任务向导还可以从本机上传提交文件和题目。这类任务在私有本地快照中批改，反馈只保存在本地 GUI。

代码和 notebook 按文本直接读：notebook 的 cell、代码和输出由 `corrector_extract_text` 转成文本，不渲染页面、不做 OCR；只有 PDF 和图片才走视觉路径。

技术栈计划：
- **Agent 运行时**：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）。批改逻辑写成一个 TypeScript `dsh` 插件。
- **后端**：Node 服务，通过 `@deepseek-ai/dsh-sdk-client` 驱动 `dsh`，并执行 `gh` 命令。
- **前端**：React GUI。

学科不限。物理、数学、编程、写作等学科差异放在可插拔的 **Domain Pack** 里。

> 当前状态：M0–M3 的代码和验收测试已完成：核心类型与报告渲染、命令执行封装、Domain Pack、`dsh` 插件、反馈适配器、HTTP/WebSocket 后端、React GUI（Playwright 端到端测试通过）。已用 `deepseek-flash` 跑过真实模型评估：3 个合成样例（OCR 模式，结果见 [docs/09](docs/09-roadmap-testing.md)）和 1 份真实物理作业（看图模式，夹具不入库）。尚未测试：真实数据上的初审评估、向 GitHub 真实发布（需要沙箱仓库）。代码 agent 请先读 [`AGENTS.md`](AGENTS.md)。

## 使用

需要 Node 24+、pnpm 12、git、GitHub CLI（`gh auth login`），以及下面二选一：

- **看图批改（推荐）**：Poppler（`pdftoppm` / `pdftotext`）+ 支持图像的模型 `deepseek-flash`。Git for Windows 自带的 xpdf 版 `pdftotext` 不够用。
- **纯文本模型 / 没有 Poppler**：`model.vision: false` + `ocr.adapter: deepseek`，用 [DeepSeek OCR API](https://api-docs.deepseek.com/guides/ocr/) 直接识别 PDF（按页计费，约 $0.225 / 1000 页）。

```sh
pnpm install
pnpm build
pnpm corrector doctor          # 检查外部工具、模型、OCR 配置和学科包所需的 Python 包（⚠ 只影响对应学科包）
pnpm corrector serve           # GUI：http://127.0.0.1:4317/
pnpm corrector run --repo <owner/repo|path> --submission <path> --assignment <path> --report-lang de --summary-lang zh
```

模型 API key 可以在 GUI 的设置页填写（只保存在 Corrector home 的 `secrets.json`，权限 600，API 不会返回它；优先于环境变量），也可以用环境变量 `DEEPSEEK_API_KEY` 或 `dsh` 的凭据服务提供，都不写进仓库或 `config.yaml`。本地配置在 `~/.corrector/config.yaml`（可用 `CORRECTOR_HOME` 改位置），例如：

```yaml
model: { provider: deepseek-official, id: deepseek-flash, vision: true, reasoningEffort: high }   # high 是质量与速度的均衡
defaults: { reportLang: de, summaryLang: zh }
# 纯文本模型时：
# model: { id: deepseek-v4-pro, vision: false }
# ocr: { adapter: deepseek }        # purpose: rich_layout_recognition（默认）| text_recognition
concurrency: 4                      # 并行渲染页数
```

设置页会显示本地缓存占用，并可清理上传的输入、仓库检出和渲染缓存；任务记录、报告、导出和设置会保留，但受影响的任务需要重新提供输入后才能再次运行。

## 桌面版（Windows）

`Corrector-Setup-<版本>.exe` 是 Electron 桌面应用的安装程序（按用户安装，可选目录，建开始菜单和桌面快捷方式）。应用窗口里就是完整 GUI：后台服务由同一个 `Corrector.exe` 以 Node 模式启动，只监听 `127.0.0.1` 的随机端口，关窗即停止；渲染进程没有 Node 权限，外部链接（issue、PR）在默认浏览器打开。服务日志在 `%APPDATA%\Corrector\logs\server.log`（菜单「Help → Open server log」）。安装目录请用较短的路径（默认的 `%LOCALAPPDATA%\Programs\Corrector` 或 `D:\Corrector` 这类即可）：dsh 依赖里最深的文件路径有约 190 个字符，整条路径不能超过 Windows 的 260 字符上限。

首次使用：在「设置」里填 DeepSeek API key；没有 Poppler 时关闭「模型直接看页面图像」并选 DeepSeek OCR；要发到 issue / PR 还需要装 GitHub CLI 并 `gh auth login`。

```sh
pnpm desktop                   # 开发：构建主进程并启动 Electron（先 pnpm build）
pnpm release:desktop [--dir]   # 安装程序 → release/desktop/；--dir 只生成 win-unpacked
```

## Windows 便携版

[Releases](https://github.com/Downfallofthedownfall/Corrector-Agent/releases) 里的 `Corrector-<版本>-win-x64.zip` 解压即用，自带 Node.js 运行时，不需要另装 Node 或 pnpm：双击 `Corrector.exe`，浏览器会打开 GUI；保持控制台窗口开着，关掉即停止。`Corrector.exe doctor`、`Corrector.exe run …` 等命令行用法同上。

自己构建（需在 Windows 上）：`pnpm release:win`，输出到 `release/`。两种构建都由 `scripts/deploy-server.mjs` 部署服务端依赖：去掉 dsh 自带的 LibreOffice 组件（批改用不到；`--keep-office` 可保留）、类型声明和 source map，约 2 万个文件。

## 开发

```sh
pnpm lint && pnpm typecheck && pnpm test     # 单元与集成测试
PW_CHANNEL=msedge pnpm e2e                   # GUI 端到端（Playwright；CI 用 chromium）
pnpm --filter @corrector/desktop e2e         # 桌面版冒烟测试；CORRECTOR_DESKTOP_EXE=<Corrector.exe> 测打包结果
pnpm dev:web                                 # Vite 开发服务器，配合 `pnpm corrector serve --fake-harness`
pnpm fixtures:build                          # 由源文件重新生成合成样例 PDF
pnpm eval [--fixture id] [--model id]        # 用真实模型跑回归评估，输出 Markdown 对比表
CORRECTOR_E2E_REPO=<owner>/<sandbox> pnpm vitest run packages/feedback   # 真实 GitHub 集成测试
```

`corrector serve --fake-harness` 用脚本化的假运行时代替模型，可以不花钱试用完整 GUI 流程。

| 包 | 内容 |
|---|---|
| `packages/core` | zod schema、i18n、报告与摘要渲染（过滤、@ 改写、隐藏标记、超长拆分）、校验、路径规则 |
| `packages/runner` | 外部命令：参数数组、超时（杀进程树）、环境变量白名单、输出上限、日志 |
| `packages/domain-packs` | Domain Pack / Course Profile 加载器，内置 physics / math / programming / writing |
| `packages/dsh-plugin` | `corrector_*` 工具、系统提示词、策略钩子（拒绝一切 GitHub 写操作）、DeepSeek OCR 适配 |
| `packages/feedback` | gui / issue / pr 三种反馈：先生成计划再执行、`planHash` 校验、幂等、拆分、撤回 |
| `apps/server` | 配置、Job Store、仓库缓存与 worktree、intake、harness driver、REST + WebSocket API、CLI、评估 |
| `apps/web` | React GUI：任务列表、新建向导、运行视图、报告审阅、发布确认；浅色/深色主题 |
| `apps/desktop` | Electron 外壳：启动本地服务、单实例窗口、electron-builder 安装包 |
| `fixtures/synthetic` | 合成样例（无个人数据）：源文件、生成的 PDF、预埋问题清单 |

## 文档索引

| 文档 | 内容 |
|---|---|
| [01-overview](docs/01-overview.md) | 目标、非目标、用户故事、术语 |
| [02-grading-workflow](docs/02-grading-workflow.md) | **核心：批改流程**、各阶段检查清单、实战经验 |
| [03-architecture](docs/03-architecture.md) | 组件划分、DeepSeek Harness 集成方式、目录结构、时序图 |
| [04-data-model](docs/04-data-model.md) | Job / Finding / Report 等类型定义 |
| [05-dsh-plugin](docs/05-dsh-plugin.md) | `dsh` 插件：工具清单、参数、钩子、配置 |
| [06-feedback-modes](docs/06-feedback-modes.md) | 三种反馈模式的具体 `gh` 命令、幂等与回滚 |
| [07-gui](docs/07-gui.md) | React 界面、后端 API / WebSocket 协议 |
| [08-security-privacy](docs/08-security-privacy.md) | 提示注入、权限审批、凭据、隐私 |
| [09-roadmap-testing](docs/09-roadmap-testing.md) | 里程碑、验收标准、回归测试集 |
| [prompts/grader-system-prompt](docs/prompts/grader-system-prompt.md) | 批改 agent 的系统提示词草稿 |
| [templates/report](docs/templates/report.md) | 报告模板（de / zh / en） |
| [domain-packs](docs/domain-packs.md) | Domain Pack 格式和示例（physics / math / programming / writing） |

## 许可

[MIT](LICENSE)
