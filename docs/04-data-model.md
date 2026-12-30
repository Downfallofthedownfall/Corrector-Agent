# 04 · 数据模型

下面所有类型都放在 `packages/core`，用 zod 定义 schema，并由 schema 推导出 TS 类型。插件、后端、前端共用同一份。
持久化格式是 JSON 或 JSONL；每个顶层对象都带 `version` 字段，便于以后迁移。

## 基础类型

```ts
type Lang = 'de' | 'zh' | 'en'
type FeedbackMode = 'gui' | 'issue' | 'pr'
type Confidence = 'high' | 'medium' | 'low'

type RepoRef =
  | { kind: 'github'; owner: string; repo: string; ref?: string }   // ref 默认取远端默认分支
  | { kind: 'local'; path: string; ref?: string }                 // ref 默认 HEAD（必须是 git 仓库）
  | { kind: 'upload' }                                            // GUI 上传的本地文件，没有仓库

interface FileRef {
  path: string            // 相对仓库根目录（上传时为上传快照根目录）
  sha?: string            // 解析后的 blob/commit SHA，用于可复现
  mediaType?: string      // 'application/pdf' | 'text/markdown' | 'text/x-tex' | ...
}

/** 位置。bbox 是相对页面尺寸的归一化坐标 [x, y, w, h]，取值 0..1 */
interface Location {
  file: 'submission' | 'assignment' | string
  page?: number           // 从 1 开始（PDF/图片）
  bbox?: [number, number, number, number]
  line?: number           // 文本/代码文件，从 1 开始
  cell?: number           // Jupyter notebook 的 cell，从 1 开始
  quote?: string          // 原文摘录（公式可写成 LaTeX）
}
```

## Job

```ts
interface JobInput {
  repo: RepoRef
  submission: FileRef | { dir: string }
  assignment?: FileRef                // 可由路径规则推断，推断结果要用户确认
  priorReview?:
    | { kind: 'issue'; number: number }
    | { kind: 'text'; body: string }
  references?: FileRef[]
  domainPack?: string                 // 'physics' | 'math' | 'programming' | 'writing' | 自定义
  course?: string                     // Course Profile id（抬头字段、必交项、路径规则），见 domain-packs.md
  reportLang: Lang
  summaryLang: Lang
  feedback: FeedbackTarget
  options: {
    mentionUsers: boolean              // 默认 false
    footer: boolean | string           // 默认 true，使用模板页脚
    minConfidenceToPublish: Confidence // 默认 'medium'
    includeTypos: boolean              // 默认 true
  }
}

type FeedbackTarget =
  | { mode: 'gui' }
  | { mode: 'issue'; action: 'comment'; issue: number; editExisting: boolean }
  | { mode: 'issue'; action: 'create'; title: string; assignees?: string[]; labels?: string[] }
  | { mode: 'pr'; base?: string; branch?: string; draft: boolean;
      reportPath?: string;             // 默认 reviews/<submission-stem>.<lang>.md
      inlineComments: boolean }        // 仅对文本类提交有效

type JobStatus =
  | 'draft' | 'queued' | 'running' | 'awaiting-input'
  | 'review' | 'publishing' | 'saved' | 'published' | 'failed' | 'cancelled'
// 发布或撤回后，状态由仍有效（未撤回）的 PublishRecord 决定：
// 有任何 issue/pr 记录 → published；只有 gui（保存在本机）记录 → saved；都没有 → review
// 没有 exportId 的 gui 记录（旧版本，未保存副本）不算有效记录
// 可以开始运行的状态：draft、queued、review、saved、failed、cancelled

type StageId =
  | 'intake' | 'extract' | 'structure' | 'solve'
  | 'review' | 'verify' | 'prior-review' | 'compose'

interface StageState {
  id: StageId
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'
  startedAt?: string
  endedAt?: string
  note?: string
}

interface Job {
  version: 1
  id: string                          // ULID
  createdAt: string
  status: JobStatus
  input: JobInput
  snapshot: {                         // intake 结束时固定下来
    commitSha: string
    worktreePath: string
    files: { role: 'submission' | 'assignment' | 'reference'; path: string; sha256: string }[]
    priorReview?: { fetchedAt: string; body: string; comments: { id: string; author: string; body: string }[] }
  }
  dsh?: { sessionId: string; provider: string; model: string }
  stages: StageState[]
  publish: PublishRecord[]
  error?: { code: string; message: string }
}
```

`snapshot.commitSha` 是 git 提交 SHA；非 git 来源用 `local`（原地批改的本地目录）或 `upload`（上传快照）。上传来源的 `snapshot.worktreePath` 指向 `repos/_uploads/<jobId>/`，与仓库 worktree 一样位于 Job 目录之外，模型只能通过 `corrector_*` 工具读取。

## 结构（阶段 2 的产物）

```ts
interface TaskNode {
  id: string                 // '2', '2a', '3c(ii)'，按作业单原样编号
  title?: string
  points?: number
  kind: 'task' | 'formal' | 'bonus' | 'ungraded'   // 例如"公式表"是 formal，思考题是 ungraded
  required: boolean
  children?: TaskNode[]
}

interface Structure {
  version: 1
  assignment: { label: string; title?: string; dueAt?: string; tasks: TaskNode[] }
  locations: Record<string, Location[]>   // taskId → 提交里的位置
  completeness: Record<string, 'answered' | 'partial' | 'missing' | 'not-checked'>
  formalChecks: {
    id: string               // 'header' | 'required-item:formelsammlung' | 'placeholders' | ...
    passed: boolean
    note?: string
    locations?: Location[]
  }[]
}
```

## Finding

```ts
type Severity = 'error' | 'notation' | 'typo' | 'formal'
type Category =
  | 'completeness' | 'result' | 'derivation' | 'method' | 'reasoning'
  | 'notation' | 'units' | 'approximation' | 'language' | 'formal'

interface Finding {
  version: 1
  id: string                 // 'f-001'
  taskId: string | null      // null 表示全局，例如抬头缺失
  severity: Severity
  category: Category
  confidence: Confidence
  locations: Location[]
  title: string              // 一句话结论，≤ 80 字符，用报告语言
  detail: string             // Markdown，报告语言：哪里错、为什么错
  evidence?: string          // Markdown：推导或理由
  fix?: string               // Markdown：正确写法或结果
  /** 编程作业：可直接应用的精确修改（发布 PR 时作为独立 commit；人工确认后才推送） */
  codeEdits?: {
    file: string             // 提交文件路径；只有一个提交文件时可用 'submission'
    startLine?: number       // 普通文件：要替换的第一行（1-based，含）
    endLine?: number         // 普通文件：要替换的最后一行（1-based，含）
    cell?: number            // notebook：要替换的 cell（1-based）
    replacement: string      // 新的行内容，或整个 cell 源码；空串表示删除
  }[]
  verificationIds?: string[]
  relatesToPrior?: string    // 与某条初审意见重叠时，填该条 PriorComment 的 id
  status: 'proposed' | 'accepted' | 'rejected' | 'edited'   // GUI 审阅状态
  origin: 'agent' | 'user'
}

interface Verification {
  version: 1
  id: string                 // 'v-001'
  kind: 'numeric' | 'symbolic' | 'test' | 'units'
  runtime: 'python' | 'node' | 'shell'
  script: string
  stdout: string
  stderr: string
  exitCode: number
  durationMs: number
  claims?: { label: string; expected: string; actual: string; ok: boolean }[]
}
```

**校验规则**（由 `corrector_add_finding` 强制执行）
- `severity: 'error'` 必须有 `evidence`，并且要么有 `fix`，要么说明为什么给不出 `fix`
- `confidence: 'high'` 必须至少关联一个 `Verification`，或者 `category` 属于 `completeness`、`formal`、`language`
- `taskId` 必须存在于 `Structure.assignment.tasks` 里（`null` 除外）
- `codeEdits` 只允许在 `allowSubmissionCode` 的 Domain Pack（如 programming）里使用；文件必须是提交文件，行号/cell 必须在文件范围内，同一文件的行区间不能重叠
- `title` 和 `detail` 必须使用 `reportLang`。用简单的语言检测做软校验，不通过时只警告

## 对人工初审的评估

```ts
interface PriorComment {
  id: string                 // 'p-01'
  taskId?: string
  quote: string              // 初审原文（一条意见）
  imageUrls?: string[]       // 初审里的截图链接（只记录，不下载到报告里）
  asksAgent?: boolean        // 是否明确向 AI 提问
}

interface Assessment {
  version: 1
  id: string                 // 'a-01'
  priorCommentId: string
  verdict: 'agree' | 'disagree' | 'partially'
  reason: string             // Markdown，报告语言。disagree 和 partially 必填
  answer?: string            // asksAgent 为 true 时必填：对提问的直接回答
  confidence: Confidence
  verificationIds?: string[]
  status: 'proposed' | 'accepted' | 'rejected' | 'edited'
}
```

## Report

```ts
interface VerifiedResult {
  taskId: string
  statement: string          // 例如 '2a: $4\\,\\mathrm{m}$'
  verificationId?: string
  claims?: string[]          // verificationId 中确认该结果的 claim 标签；数值类 pack 必填，且须按默认标准成立
}

interface Report {
  version: 1
  jobId: string
  lang: Lang
  header: {
    title: string            // 例如 'Ergänzende Korrektur zu `<file>` (Blatt 05)'
    submissionPath: string
    assignmentLabel: string
    dueAt?: string
  }
  formal: Finding[]          // severity === 'formal'
  priorComments: PriorComment[]
  assessments: Assessment[]
  findings: Finding[]        // error、notation、typo，按 taskId 和严重程度排序
  verified: VerifiedResult[]
  summary: { lang: Lang; markdown: string }   // 只显示在 GUI，不发布
  footer?: string
}
```

`packages/core/render` 提供：
- `renderReportMarkdown(report, { mode, options }): string`：按 [templates/report](templates/report.md) 渲染，按 `minConfidenceToPublish`、`status` 和 `includeTypos` 过滤
- `renderSummaryMarkdown(report): string`

## 发布

```ts
interface PlannedCommand {
  argv: string[]             // 例如 ['gh', 'issue', 'comment', '9', '-R', 'o/r', '--body-file', '<tmp>']
  cwd?: string
  description: string        // 给人看的说明
  mutates: boolean           // 是否对外写入
}

interface PublishPlan {
  mode: FeedbackMode
  targetLabel: string        // 'o/r#9（编辑已有评论 123456）'
  bodyMarkdown: string
  extraFiles?: {
    path: string
    content: string
    kind?: 'markdown' | 'code' | 'diff'   // GUI 预览方式
    preview?: string                      // 代码修改的统一 diff
  }[]                                     // PR 模式要提交的文件（报告 + 建议修改）
  steps: PlannedCommand[]
  warnings: string[]         // 例如"将 @ 提及 2 人"、"目标 issue 已关闭"
  planHash: string           // 对计划内容做 sha256，确认发布时必须带回，防止计划被篡改或已过期
}

interface PublishRecord {
  at: string
  mode: FeedbackMode
  url?: string
  issueNumber?: number
  commentId?: string
  prNumber?: number
  branch?: string
  exportId?: string          // gui 模式：保存在 Job 目录 exports/<exportId>.md 的渲染副本（ULID）
  bodySha256: string
  planHash: string
  revertedAt?: string        // 已撤回；gui 模式表示副本已删除
}
```
