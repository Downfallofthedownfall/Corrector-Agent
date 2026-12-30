# 05 · `dsh` 插件：`@corrector/dsh-plugin`

> 依据：`deepseek-ai/deepseek-harness` 仓库文档（`docs/cordis-tutorial/07-into-the-harness.md`、`docs/cookbook/adding-a-tool.md`、`docs/cookbook/adding-an-llm-adapter.md`、`packages/sdk/client/README.md`），2026-11-29 读取。观察到的版本：`@deepseek-ai/dsh-sdk-client@0.2.3-alpha.3`。**`dsh` 处于 developer preview，实现前请对照锁定版本重新核对每个 API 名称。**

## 插件骨架

```ts
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
// Config 使用 cordis 原生的 schemastery（z），见 dsh LLM adapter cookbook

export const name = '@corrector/dsh-plugin'
export const inject = ['tools']           // 等 tools 服务就绪后才 apply

export interface Config {
  jobsRoot: string
  domainPacksDir?: string
  vision: boolean                          // 模型能否看图；false 时走 OCR
  render: { overviewDpi: number; detailDpi: number; maxPagesPerCall: number }
  compute: { python: string; node: string; timeoutMs: number; maxOutputBytes: number }
  ocr?: { adapter: 'none' | 'command'; command?: string[] }
}

export function apply(ctx: Context, config: Config) {
  registerJobTools(ctx, config)
  registerExtractTools(ctx, config)
  registerFindingTools(ctx, config)
  registerComputeTool(ctx, config)
  registerPolicy(ctx, config)              // 见下文"策略钩子"
}
```

工具注册是 effect-based 的：插件卸载时工具自动注销，支持 HMR。`defineTool` 会根据 `parameters` 生成给模型看的 JSON Schema，在 `execute` 前校验参数，并推导出 `args` 的类型。`execute` 只返回 `output.schema` 声明的规范 JSON 值，给模型看的文本由 `output.render` 生成。预期内的失败要抛带稳定 `code` 的 `HarnessError` 子类；参数语义错误抛 `ToolArgsError`。要遵守 `exec.signal` 取消。

## 工具清单

所有工具名以 `corrector_` 开头，第一个参数都是 `jobId`，工具据此定位 `jobsRoot/<jobId>/`，并验证 Job 存在、状态为 `running`。**插件里没有任何发布或写 GitHub 的工具。**

| 工具 | 阶段 | 参数（要点） | 返回（规范值） | 副作用 |
|---|---|---|---|---|
| `corrector_job_info` | 0 | `jobId` | 输入摘要、语言、`submissionKind` 与读取指引、Domain Pack 检查清单、文件列表、当前完整性矩阵 | 无 |
| `corrector_list_files` | 0 | `jobId, glob?` | 快照 worktree 里的文件列表 | 无 |
| `corrector_extract_text` | 1 | `jobId, role \| path, pages?, lineNumbers?`（页码 `[1,2,3]`、`"1,2,3"`、`"1-6"` 或 `"all"`） | 文本：源码可带行号，notebook 按 cell 返回代码和输出，PDF 带页码标记 | 缓存到 `text/` |
| `corrector_render_pages` | 1 | `jobId, role, pages: number[] \| string, quality: 'overview' \| 'detail'` | 每页图像（或 OCR 文本），附图片路径；**只接受 PDF 和图片**，文本/代码/notebook 返回 `VISION_NOT_NEEDED` | 写 `pages/` |
| `corrector_crop` | 1/4 | `jobId, role, page, bbox, dpi?` | 局部高清图像，附 crop id（仅 PDF） | 写 `crops/` |
| `corrector_set_structure` | 2 | `jobId, structure: Structure` | 校验后的结构和未覆盖的小题 | 写 `structure.json` |
| `corrector_update_completeness` | 2/4 | `jobId, taskId, state, note?` | 更新后的矩阵 | 改写 `structure.json` |
| `corrector_compute` | 5 | `jobId, runtime: 'python' \| 'node', script, claims?: {label, expected, tolerance?}[]` | `Verification` | 写 `verification/` |
| `corrector_add_finding` | 4/5 | `Finding` 去掉 `id/status/origin` 后的字段；编程作业可带 `codeEdits` | `{ id }` 或校验错误 | 追加 `findings.jsonl` |
| `corrector_update_finding` | 4–7 | `jobId, id, patch` | 更新后的 Finding | 改写 `findings.jsonl` |
| `corrector_get_prior_review` | 6 | `jobId` | intake 时抓取的初审原文（正文和评论） | 无（**不联网**，读快照） |
| `corrector_set_prior_comments` | 6 | `jobId, comments: PriorComment[]` | 带 id 的列表 | 写 `prior.json` |
| `corrector_add_assessment` | 6 | `Assessment` 去掉 `id/status` 后的字段 | `{ id }` | 追加 `assessments.jsonl` |
| `corrector_add_verified` | 5 | `jobId, taskId, statement, verificationId?, claims?: string[]` | `{ ok, warnings }`；claims 不成立时报错 | 追加 `verified.jsonl` |
| `corrector_stage` | 全部 | `jobId, stage: StageId, status, note?` | `{ ok }` | 更新 `job.json` 的 `stages` |
| `corrector_finalize_report` | 7 | `jobId, header, summaryMarkdown` | `{ ok: true, reportPath }` 或 `{ ok: false, problems[] }` | 写 `report.json` 和 `report.<lang>.md` |

### `corrector_finalize_report` 的收尾检查

只要有一条不满足，就返回 `ok: false` 和问题列表，让模型继续补：
- 完整性矩阵里没有 `not-checked`
- `formalChecks` 至少覆盖 Domain Pack 声明的全部形式项
- 每条 `error` 都有 `evidence`
- 每条 `PriorComment` 都有对应的 `Assessment`；`asksAgent` 为 true 的必须有 `answer`
- 如果 Domain Pack 开启了 `numeric: true`，每道有数值结果的题至少有一条 `Verification`，或一条 `VerifiedResult`
- 每条 `codeEdits` 仍指向提交文件，行号/cell 在范围内，且同一文件的行区间不重叠
- 报告语言的软检查（只给警告）

### "已核对无误"必须有复核支撑

模型不能凭目测把结果列为"已核对"：`corrector_add_verified` 要求给出 `verificationId` 和该次 `corrector_compute` 里的 claim 标签（数值类 Domain Pack 强制，其余可选）。每条 claim 会按默认标准重新比对：相对误差 ≤ 1e-3，或者提交里的数值恰好是计算值的正确舍入（以最后一位有效数字的半个单位为界，例如 4.47 写成 `4.5` 算对，4.45 写成 `4,50` 算错）。模型自己放宽的容差在这里不算数。不成立时工具报错，提示改记为一条发现。`corrector_finalize_report` 会再检查一遍，没有支撑的条目不进报告，只给出警告。

### 示例：`corrector_compute`

```ts
ctx.tools.register(defineTool({
  name: 'corrector_compute',
  description:
    'Run a short, self-contained numeric/symbolic check in a sandbox (no network, no access ' +
    'outside the job directory). Use it to recompute EVERY numeric result in the submission ' +
    'and your own reference values. Never paste code from the submission here unless the ' +
    'domain pack is "programming".',
  parameters: {
    jobId: { type: 'string', required: true },
    runtime: { type: 'string', required: true, enum: ['python', 'node'] },  // 枚举写法以锁定版本的 ParameterSchemaSpec 为准
    script: { type: 'string', required: true, description: 'Prints results to stdout' },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', required: true },     // 例如 '3d h_max'
          expected: { type: 'string', required: true },  // 提交里的值，如 '98.01'
          tolerance: { type: 'number' },                 // 相对误差，默认 1e-3
        },
      },
    },
  },
  output: {
    schema: VerificationValueSchema,                     // 来自 packages/core，对应 Verification
    render: (_args, v) => [{ type: 'text', text: renderVerificationForModel(v) }],
  },
  async execute(args, exec) {
    // 1. 写 verification/<id>.py|.mjs
    // 2. 通过 dsh 的沙箱化子进程能力执行（参考 packages/shell/tool-bash 的实现方式），
    //    不要直接 child_process.spawn 绕过沙箱；Python 用 -I；超时取 config.compute.timeoutMs
    // 3. 从 stdout 解析 `label = value` 形式的行，与 claims 比对
    // 4. 写 verification/<id>.out，返回 Verification
  },
}))
```

### 代码与 notebook 不走视觉

`corrector_job_info` 返回 `submissionKind`（`notebook`、`code`、`document`、`image`、`mixed`）和对应的读取指引。notebook 由 `corrector_extract_text` 解析成 cell 文本（markdown、代码、输出；图片输出只给 MIME 和字节数），代码文件可带行号读取。对这两类调用 `corrector_render_pages` 会得到 `VISION_NOT_NEEDED`，不会渲染、OCR 或消耗视觉 token。只有 `document` / `image` / `mixed` 里的 PDF 和图片才需要页面图像；PDF 也可以交给 DeepSeek 文件 OCR（`source: "ocr"`），无需本地 Poppler。

### 图像返回方式

`corrector_render_pages` 需要把页面图像交给模型。SDK 的 `run()` 支持图像内容块作为**输入**。工具结果里能否直接带图像块，要对照锁定版本的 `dsh-tools` 内容块类型确认。两种实现路线：
1. **工具结果直接返回 image 块**（优先）
2. 如果不支持：工具只返回路径，BFF 在下一轮把这些图片作为 `SdkPromptContentBlock[]` 的 image 块发给 session（"请查看第 3–4 页"）。这要求阶段 1 由 BFF 和 agent 配合完成，在 `server/src/harness/` 里实现

`config.vision === false` 时，返回 OCR 结果（文本或 LaTeX），并在规范值里标注 `ocr: true`。插件会把这类页面上产生的发现，置信度上限设为 `medium`。

OCR 适配器（`ocr.adapter`）：

| 值 | 做法 |
|---|---|
| `command` | 先用 `pdftoppm` 渲染页面，再对每页图片运行本地 OCR 命令 |
| `deepseek` | 把整份 PDF 发给 DeepSeek OCR API（`POST /v1/tools/ocr`，2026-11-13 发布，[文档](https://api-docs.deepseek.com/guides/ocr/)），不需要 Poppler 渲染。结果按文件缓存在 `jobs/<id>/ocr/`（按成功识别的页计费，不重复调用）。返回的 `<｜ref｜>…<｜box｜>[[x1,y1,x2,y2]]` 版面标记（0–1000）转成归一化 bbox，`corrector_crop` 在无视觉模式下返回框内区域的识别文本 |
| `none` | 无视觉时直接报错 `OCR_UNAVAILABLE` |

`corrector_extract_text` 另有 `source: 'ocr'`：即使模型能看图，也可以取 DeepSeek OCR 的文字和版面框，弥补 PDF 文字层里没有公式（公式是图片）的问题。DeepSeek 文档没有说明公式是否输出为 LaTeX，这一点还需用真实文件验证。

## 策略钩子（必须实现）

`sdk` profile 可能自带 shell、文件写入、联网等通用工具。批改场景下要收紧：

```ts
function registerPolicy(ctx: Context, config: Config) {
  // 1) 可扩展的 allow/deny/ask 策略
  ctx.on('tools/pre-execute', (exec /*, ... */) => {
    // 拒绝：任何可能对外写入的命令
    //   - shell 命令中出现：gh (issue|pr|api -X (POST|PATCH|PUT|DELETE)|release|repo)、git push、curl/wget 写 api.github.com
    //   - 文件写入路径在 jobsRoot/<jobId>/ 之外
    // 询问（交给 GUI 审批）：其他联网操作
    // 允许：corrector_* 工具和只读文件操作
  })
  // 2) 最终的单调拒绝，后续监听器无法撤销
  ctx.tools.guard(/* 同样的写 GitHub 拒绝规则 */)
  // 3) 观察：写 jobs/<id>/logs/tools.jsonl，供 GUI 显示时间线
  ctx.on('tools/result', (exec, result) => { /* append log */ })
}
```

> 钩子的确切签名和返回值约定见 `dsh` 的 `packages/core/tools/README.md#extension-points` 和 `docs/cookbook/extension-cookbook.md` 里的 permission-gate 示例。

审批路径：`tools/pre-execute` 返回"ask"时，`dsh` 通过 SDK 发出 `approval/request`，BFF 的 `client.onRequest` 收到后转给 GUI，用户的选择以 `{ outcome: 'allowed-once' | 'rejected' | 'cancelled' }` 回传。

## 系统提示词

内容见 [prompts/grader-system-prompt](prompts/grader-system-prompt.md)。挂载方式按优先级：
1. 通过 `dsh` 的 system prompt 服务贡献（参考 `dsh` 的 `docs/cookbook/contributing-system-messages.md`）。插件在 `apply` 时注册，卸载时自动移除
2. 做成 `dsh` skill（`packages/skill` 体系），由启动提示显式调用
3. 兜底：BFF 把它作为第一条用户消息的前缀

Domain Pack 的内容由 `corrector_job_info` 按需返回，**不**全部塞进系统提示词，以节省上下文。

## 启动提示（BFF 发送）

```text
Grade job {jobId}.
Follow the Corrector workflow (stages 1–7). Start with corrector_job_info.
Read the submission as corrector_job_info.submissionKind says: code and notebooks are text (corrector_extract_text; never render them); only PDFs and images are pages.
Report language: {reportLang}. Operator summary language: {summaryLang}.
Prior review: {present|absent}. Domain pack: {pack}.
Do not publish anything; finish by calling corrector_finalize_report.
```

## 测试

- 用 `dsh` 教程里的方式在进程内组装（system-prompt、tools、本插件），直接调用 `ctx.tools.execute` 测每个工具的参数校验、副作用和错误码
- `corrector_compute`：超时、非零退出、输出过大、claims 容差
- 策略钩子：枚举"必须拒绝"的命令样例（`gh issue comment …`、`git push …`、`gh api -X POST …`），断言全部被拒绝
