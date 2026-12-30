# 07 · GUI（React）与后端 API

## 技术选型（建议）

- Vite + React + TypeScript；状态用 TanStack Query（服务端数据）加 Zustand（本地 UI 状态）
- Markdown 渲染：`react-markdown` + `remark-math` + `rehype-katex`
- PDF 页面直接显示后端渲染好的 PNG，前端不需要 pdf.js；发现的位置用 bbox 叠加层标出
- i18n：`de` / `zh` / `en`，UI 语言与 `summaryLang` 默认一致
- 运行形态：本地 Web 应用（后端监听 `127.0.0.1`），另有 Electron 桌面版（`apps/desktop`）：同一个可执行文件以 Node 模式启动后端作为子进程（随机端口、会话 token 不变），窗口开启 `contextIsolation` + `sandbox`，不加载 preload，外部链接交给系统浏览器。dsh 的原生模块只支持特定 Electron 版本，升级 Electron 前先核对（目前锁定 44.11.5）

## 页面

### 1. 任务列表
- 列出最近的 Job：状态、仓库、提交文件、作业单、模式、发布链接
- "新建任务"按钮

### 2. 新建任务（向导）
1. **来源**：输入 `owner/repo`、选择本地路径，或选择"上传文件"。上传时不需要仓库，文件只保存在本机；后端写入只读快照并记录 SHA-256。换来源会清空已选文件；改了地址但没重新获取时不能进入下一步
2. **文件**：仓库来源浏览仓库树，选提交文件（PDF、目录等）；上传来源从本机选提交文件/文件夹和作业单文件。同一个文件不能既是提交又是作业单。选了课程配置后，仓库来源的作业单按路径规则自动推荐（只有一个候选时直接选上），用户确认或改选。有多个候选时必须让用户选
3. **初审**（可选）：输入 issue 编号，显示正文预览；或粘贴文本
4. **学科与语言**：Domain Pack（自动识别加手动选）、报告语言、摘要语言
5. **反馈模式**：`gui` / `issue`（评论到 #N 或新建）/ `pr`（新建或评审已有 PR）及其选项。上传来源只有 `gui`（保存到本机）。`mentionUsers` 默认关。初审来自 issue 时，"在 issue 下评论"默认用同一个编号；新建 issue 必须填标题
6. **高级**：模型、推理强度、`maxTokens`、`minConfidenceToPublish`、是否包含拼写错误

选过文件之后离开向导会先确认。

### 3. 运行视图
- 左侧：阶段进度条（intake → compose），各阶段状态和耗时
- 中间：agent 的流式输出（可折叠），工具调用时间线（显示工具名、参数摘要、结果摘要和耗时）
- 右侧：页面缩略图，已产生发现的位置用红点或黄点标出；点击可放大，叠加 bbox
- 弹窗：
  - **审批**：来自 `approval/request`，显示工具名、参数、原因，按钮为"允许一次"和"拒绝"
  - **提问**：来自 `ask_user_question`，按问题渲染选项和自由输入
- 操作：暂停或取消（取消会中止 `dsh` 当前轮次）；已有报告时"重新运行"先确认（新报告会取代编辑过的报告）
- 等待审批或提问时，窗口标题以"● 等待输入"开头，窗口在后台也能看到

### 4. 报告审阅
- 顶部：摘要（`summaryLang`）
- 主体按报告结构分节：形式问题、A 节（初审评估）、B 节（🔴 / 🟡 / 拼写）、✅ 已核对
- 每条发现或评估可以：接受、拒绝、编辑（Markdown 编辑器加实时预览）、改严重程度或置信度、查看证据和复核脚本（`Verification` 的脚本和输出）、跳转到对应页面
- 可以手动新增发现（`origin: 'user'`）
- 右侧：最终 Markdown 的实时预览（与发布内容逐字节一致；渲染视图和 GitHub 一样不显示 HTML 注释）
- 编辑只在保存后生效：`Ctrl+S` 保存；有未保存的修改时，"前往发布"变为"保存并前往发布"，离开页面（切换标签、刷新、关闭窗口）会先确认。桌面版由主进程弹出确认框（`will-prevent-unload`），并且只在所有窗口关闭后才停止后端

### 5. 发布
- 选择或确认模式，后端生成 `PublishPlan`
- 显示：目标（仓库、issue 或 PR）、**将执行的确切命令**、正文预览、警告（已关闭的 issue、超长拆分、提及改写、公开仓库附图等）；PR 模式下每个 `codeEdits` 文件的统一 diff（`extraFiles[].preview`）也在确认前展开
- 报告页的每条发现下显示 `codeEdits` 的文件/行号（或 cell）和替换内容，审阅者可以在发布前拒绝该条发现，从而不把它带进 PR
- "确认发布"按钮要求二次确认，并带上 `planHash`
- 发布后显示链接，并提供"撤回"按钮

### 6. 设置
- API key、模型/OCR、工具检查
- 本地缓存：显示缓存占用，一键清理上传输入、仓库检出/工作树、页面/文本派生缓存。清理前确认；保留任务记录、报告、导出、设置和密钥，但受影响的任务需要重新提供输入后才能再次运行。有运行中的任务时按钮禁用

## 后端 API（`apps/server`）

只监听 `127.0.0.1`，启动时生成一个随机会话令牌，前端通过 `Authorization: Bearer` 携带，防止本机其他网页跨站调用。

### REST

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health` | `gh`、`git`、`pdftoppm`、`pdftotext`、`python3`、`dsh` 是否可用，以及版本 |
| `GET` | `/api/config` / `PUT` `/api/config` | 读写 `~/.corrector/config.yaml`（不含密钥） |
| `GET` | `/api/repos/:owner/:repo/tree?ref=&path=` | 浏览仓库树（需要时先 fetch） |
| `GET` | `/api/repos/:owner/:repo/issues/:n` | 初审预览（只读） |
| `POST` | `/api/resolve-assignment` | 输入提交文件路径，返回作业单候选列表（附匹配理由） |
| `GET` | `/api/domain-packs` | 列出可用的 Domain Pack |
| `POST` | `/api/jobs` | 创建 Job（body 为 `JobInput`），执行 intake |
| `POST` | `/api/jobs/upload` | multipart 创建上传任务：`input`（JobInput JSON）+ `assignment` + 多个 `submission` + 对应路径的 `submissionPaths` JSON；总大小上限 200 MB |
| `GET` | `/api/cache` | 本地缓存占用：上传输入、仓库检出/工作树、页面/文本派生缓存，以及运行中的任务数 |
| `POST` | `/api/cache/clear` | 清理上述缓存；保留任务记录、报告、导出、设置与密钥；有运行中的任务时返回 409 |
| `GET` | `/api/jobs` / `GET` `/api/jobs/:id` | 列表、详情 |
| `POST` | `/api/jobs/:id/run` | 启动或继续 |
| `POST` | `/api/jobs/:id/cancel` | 取消当前运行 |
| `GET` | `/api/jobs/:id/pages/:role/:page.png` | 页面图像 |
| `GET` | `/api/jobs/:id/report` | `report.json`（如有编辑，则为编辑后的版本） |
| `PATCH` | `/api/jobs/:id/report` | 保存 GUI 里的编辑，写入 `report.edited.json`（JSON Patch 或整体替换） |
| `POST` | `/api/jobs/:id/approvals/:requestId` | `{ outcome: 'allowed-once' \| 'rejected' \| 'cancelled' }` |
| `POST` | `/api/jobs/:id/questions/:requestId` | `{ answers: [{ id, selected, custom? }] }` 或 `{ cancelled: true }` |
| `POST` | `/api/jobs/:id/publish/plan` | body 为 `FeedbackTarget`，返回 `PublishPlan` |
| `POST` | `/api/jobs/:id/publish` | `{ planHash }`，返回 `PublishRecord[]` |
| `POST` | `/api/jobs/:id/publish/:recordIndex/revert` | 撤回 |
| `GET` | `/api/jobs/:id/exports/:exportId` | gui 模式保存在本机的报告副本，返回 `{ exportId, markdown }` |
| `DELETE` | `/api/jobs/:id/exports/:exportId` | 删除该副本，对应记录标为已撤回，返回 `PublishRecord` |

### WebSocket：`/api/jobs/:id/events`

服务端推送的事件（JSON，每条都带 `type`、`at`，以及按 Job 单调递增的 `seq`）。重连时带上 `?since=<seq>`，补发漏掉的事件：

```ts
type ServerEvent =
  | { type: 'job.status'; status: JobStatus }
  | { type: 'stage'; stage: StageState }
  | { type: 'agent.text.delta'; text: string }            // 助手流式文本
  | { type: 'agent.step'; step: number }                  // 模型开始生成第 N 步（长时间思考时也有动静）
  | { type: 'agent.turn.done'; finishReason: string }
  | { type: 'tool.call'; callId: string; name: string; argsPreview: string }
  | { type: 'tool.result'; callId: string; name: string; ok: boolean; preview: string; durationMs: number }
  | { type: 'page.rendered'; role: string; page: number; url: string }
  | { type: 'finding.added' | 'finding.updated'; finding: Finding }
  | { type: 'assessment.added'; assessment: Assessment }
  | { type: 'structure.updated'; structure: Structure }
  | { type: 'approval.request'; requestId: string; tool: string; params: unknown; reason?: string }
  | { type: 'question.request'; requestId: string; questions: unknown[] }
  | { type: 'report.ready'; reportPath: string }
  | { type: 'publish.progress'; step: number; total: number; description: string }
  | { type: 'publish.done'; records: PublishRecord[] }
  | { type: 'error'; code: string; message: string }
```

**事件来源**：`agent.*` 和 `tool.*` 来自 `DeepSeekHarness` 的 `onNotification`（session 事件，含 `tool/call` 和 `tool/result`；确切的通知名以锁定版本的 `@deepseek-ai/dsh-sdk-protocol` 为准）。`finding.*`、`structure.*` 等由后端监视 Job 目录的文件变化产生（以文件为唯一事实来源），不解析模型输出。

## 状态机

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> queued: run
  queued --> running
  running --> awaiting_input: approval/question
  awaiting_input --> running: answered
  running --> review: report.ready
  running --> failed
  running --> cancelled: cancel
  review --> running: 重新运行某阶段
  review --> publishing: publish
  publishing --> published: 有 issue/pr 记录
  publishing --> saved: 只保存在本机（gui）
  publishing --> review: 失败且没有有效记录（可重试）
  published --> publishing: 再次发布（编辑）
  saved --> publishing: 再保存一份或发到 GitHub
  saved --> review: 删除全部本地副本
  saved --> running: 重新运行（已保存的副本保留）
  published --> review: 全部撤回
```

失败或撤回后，状态按仍有效的发布记录决定（见 04 `JobStatus`），不会把已经发出去的任务显示成"待审阅"。
