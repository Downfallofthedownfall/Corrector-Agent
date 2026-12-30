# 03 · 架构

## 组件

```mermaid
flowchart TB
  subgraph Browser["浏览器 / apps/desktop（Electron 窗口）"]
    WEB[apps/web<br/>React GUI]
  end
  subgraph Node["apps/server（BFF）"]
    API[HTTP + WebSocket API]
    JOBS[Job Store<br/>~/.corrector/jobs]
    REPO[Repo Cache<br/>git fetch / worktree]
    HARN[Harness Driver<br/>@deepseek-ai/dsh-sdk-client]
    PUB[Publisher<br/>packages/feedback]
  end
  subgraph DSH["dsh 子进程（profile: sdk + corrector 补丁）"]
    LOOP[Agent Loop]
    LLM[LLM Adapter<br/>DeepSeek / 其他]
    PLUG[packages/dsh-plugin<br/>corrector_* tools]
    SANDBOX[OS Sandbox<br/>Landlock / Seatbelt]
  end
  GH[(GitHub via gh CLI)]

  WEB <-->|REST / WS| API
  API --> JOBS
  API --> REPO
  API --> HARN
  API --> PUB
  HARN <-->|stdio JSON-RPC| LOOP
  LOOP --> LLM
  LOOP --> PLUG
  PLUG --> SANDBOX
  PLUG -->|读写| JOBS
  REPO --> GH
  PUB --> GH
```

| 组件 | 职责 | 不做什么 |
|---|---|---|
| `apps/web` | 建任务、实时进度、页面查看、报告编辑、发布确认 | 不直接调 GitHub，不接触 token |
| `apps/desktop` | Electron 外壳：以 Node 模式（`ELECTRON_RUN_AS_NODE`）启动 `apps/server`，窗口加载它提供的 GUI；打包安装程序 | 渲染进程无 Node 权限，不经 preload 暴露任何 API；不直接碰 `dsh` |
| `apps/server` | 任务生命周期、仓库缓存、驱动 `dsh`、转发审批和提问、执行发布 | 不做批改判断（那是模型的事） |
| `packages/dsh-plugin` | 批改阶段 1–7 用到的 `corrector_*` 工具和系统提示词 | **不含任何发布工具** |
| `packages/core` | 类型和 zod schema、报告渲染（Markdown，i18n）、校验、路径规则 | 不依赖 `dsh`，不依赖 Node 专有 API（Web 也要用） |
| `packages/feedback` | 三种反馈模式：先生成发布计划，再执行 | 不做 UI |
| `packages/runner` | 安全执行外部命令（参数数组、超时、日志、环境变量白名单） | — |
| `packages/domain-packs` | Domain Pack 加载器和内置学科包 | — |
| `profiles/corrector.cordis.yml` | `dsh` 补丁：在 `sdk` profile 上挂载 corrector 插件 | — |

依赖方向（只允许箭头方向）：
`web → core`；`server → core, feedback, runner, domain-packs, dsh-sdk-client`；`dsh-plugin → core, runner, domain-packs, @deepseek-ai/*`；`feedback → core, runner`。
只有 `dsh-plugin` 和 `server/src/harness/` 可以 import `@deepseek-ai/*`。

## 与 DeepSeek Harness 的集成

### 选型：方案 A（推荐）—— 独立前端 + BFF + SDK 驱动 `dsh`

- 后端用 `@deepseek-ai/dsh-sdk-client` 的 `DeepSeekHarness` 启动 `dsh` 子进程，通过 stdio JSON-RPC 交互：
  ```ts
  await using harness = new DeepSeekHarness({
    profile: 'sdk',
    dshHome: cfg.dshHome,                 // 独立的 dsh home，例如 ~/.corrector/dsh-home
    patches: [cfg.correctorPatchPath],    // profiles/corrector.cordis.yml
    provider: cfg.model.provider,         // 如 'deepseek-official'
    model: cfg.model.id,
    approvalRequests: true,               // 工具审批交给我们的 GUI
    onUserQuestion: bridgeQuestionToGui,  // ask_user_question 转给 GUI
  })
  harness.client.start()
  harness.client.onRequest(bridgeApprovalToGui) // 'approval/request'
  const session = harness.session()
  await session.setWorkingDirectory(jobDir)
  const result = await session.run(kickoffPrompt(job), { onNotification: forwardToWs })
  ```
- 好处：前端和 `dsh` 自带的 Web UI 解耦。`dsh` 还是 developer preview，接口可能不兼容地变动，改动只会影响 `server/src/harness/` 和插件这两处。
- 每个 Job 对应一个 `dsh` session，保存 `sessionId`，可以用 `resumeSession` 恢复。

### 备选：方案 B —— 做成 `dsh` Web UI 里的客户端插件

通过 `@Remote` 服务加客户端插件，把界面嵌进 `dsh web`。好处是复用 `dsh` 的会话 UI；坏处是与 `dsh` 前端的耦合强，而且它也在快速变化。**第一版不做**，但插件的工具设计要保证将来可以迁移过去：工具只读写 Job 目录，不依赖 BFF。

### 插件挂载

`profiles/corrector.cordis.yml`（补丁文件，叠加在 `sdk` profile 上，格式以锁定版本的 `dsh` 文档为准）：
```yaml
- name: '@corrector/dsh-plugin'
  config:
    jobsRoot: ~/.corrector/jobs
    domainPacksDir: ~/.corrector/domain-packs
    render:
      overviewDpi: 110
      detailDpi: 220
    compute:
      python: python3
      timeoutMs: 20000
```
模型的 API key 不写进仓库。用 `dsh` 原生的配置方式（cordis 配置里写 `!!js process.env.DEEPSEEK_API_KEY`）或 `dsh` 的凭据服务。

### 模型

- 默认用 DeepSeek（`provider` 和 `model` 写在配置里，不写死在代码里）
- **需要图像输入能力**：配置项 `model.vision: boolean`。为 `false` 时，`corrector_render_pages` 改走 OCR 适配器，返回文本或 LaTeX，并把发现的置信度上限设为 `medium`
- 推理强度（`reasoningEffort`）和 `maxTokens` 可在 GUI 的高级设置里调

## 一次批改的时序

```mermaid
sequenceDiagram
  actor U as 用户
  participant W as Web
  participant S as Server
  participant R as Repo Cache
  participant H as dsh (SDK)
  participant P as corrector plugin
  participant G as GitHub

  U->>W: 新建任务（GitHub/本地仓库，或上传提交与作业单；初审、模式）
  W->>S: POST /api/jobs
  S->>R: git fetch，解析 ref，建只读 worktree
  S->>G: gh issue view N --json body,comments（若有初审）
  S-->>W: job created（含输入快照的 SHA）
  U->>W: 开始
  W->>S: POST /api/jobs/:id/run
  S->>H: session.run(kickoff prompt)
  loop 阶段 1–7
    H->>P: corrector_* 工具调用
    P->>P: 渲染/抽取/计算，写 jobs/:id/*
    H-->>S: 通知（工具事件、助手文本）
    S-->>W: WS 事件（进度、新发现）
    opt 需要审批或提问
      H->>S: approval/request 或 user question
      S-->>W: 弹窗
      W->>S: 用户答复
      S->>H: 结果
    end
  end
  P->>P: corrector_finalize_report → report.json
  S-->>W: report ready
  U->>W: 编辑报告，选择发布模式
  W->>S: POST /publish/preview
  S-->>W: 发布计划（确切命令、目标、渲染后的正文）
  U->>W: 确认
  W->>S: POST /publish
  S->>G: gh issue comment / gh pr create …
  S-->>W: 结果 URL
```

## 目录结构（建议）

```
corrector-agent/
├─ AGENTS.md
├─ docs/
├─ apps/
│  ├─ server/
│  │  └─ src/
│  │     ├─ api/            # REST + WS 路由
│  │     ├─ jobs/           # Job Store（文件系统 + 索引，SQLite 可选）
│  │     ├─ repos/          # git 缓存、worktree、上传快照、路径规则
│  │     ├─ harness/        # 唯一 import @deepseek-ai/dsh-sdk-client 的地方
│  │     └─ publish/        # 调用 packages/feedback
│  └─ web/
│     └─ src/{pages,components,state,api}
├─ packages/
│  ├─ core/                 # 类型、zod schema、报告渲染、i18n 字典
│  ├─ dsh-plugin/           # corrector_* 工具 + 系统提示词
│  ├─ feedback/             # gui / issue / pr 适配器
│  ├─ runner/               # 外部命令封装
│  └─ domain-packs/         # 加载器 + 内置 packs（physics, math, programming, writing）
├─ profiles/
│  └─ corrector.cordis.yml
└─ fixtures/
   ├─ README.md             # 说明如何配置 fixtures.local.yaml
   └─ synthetic/           # 自造的、无个人数据的小样例
```

## 本地数据目录

```
~/.corrector/
├─ config.yaml              # 模型、路径规则、默认语言、页脚等
├─ dsh-home/                # 独立的 dshHome（会话日志在这里）
├─ repos/<owner>/<repo>/    # 部分克隆（--filter=blob:none）
│  └─ worktrees/<jobId>/    # 每个 Job 一个检出（固定到 SHA），放在 Job 目录之外
├─ repos/_uploads/<jobId>/  # 上传的提交与作业单快照（只读，Job 目录之外；删除 Job 时删除）
└─ jobs/<jobId>/
   ├─ job.json              # 输入、SHA、状态、sessionId、worktree 路径
   ├─ text/                 # 抽取的文本
   ├─ pages/{submission,assignment}/p-001.png
   ├─ crops/<findingId>.png
   ├─ structure.json        # 题目树、完整性矩阵
   ├─ findings.jsonl        # 追加写入
   ├─ assessments.jsonl
   ├─ verification/<id>.{py,out}
   ├─ report.json           # 最终报告（GUI 编辑后另存为 report.edited.json）
   ├─ report.<lang>.md
   ├─ summary.<lang>.md
   ├─ exports/<exportId>.md # gui 模式"保存到本地"的渲染副本，可在 GUI 里查看、删除
   └─ publish.json          # 发布记录（URL、评论 id、分支、时间）
```

`dsh` session 的工作目录设为 `jobs/<jobId>/`，这样 `dsh` 的 `workspace-write` 边界正好是 Job 目录。输入文件所在的 worktree 在 Job 目录之外，agent 只能通过 `corrector_*` 工具按 Job 里登记的路径读取，不能写入。PR 模式需要写的分支由 Publisher 另建 worktree，与此无关（见 06）。

这些本地副本都可重建或不必永久保留：设置页的"清理缓存"(`POST /api/cache/clear`) 会删除上传快照、仓库 clone/worktree、`jobs/*/{text,pages,crops,ocr}`，但保留 `job.json`、报告、导出、`verification/`、设置与密钥；有运行中的任务时拒绝清理。受影响的任务在重新提供输入前不能再运行。
