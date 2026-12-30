# 09 · 里程碑、验收与测试

## 里程碑

### M0：脚手架与核心类型
- pnpm workspace、TypeScript strict、ESLint/oxlint、vitest、CI（GitHub Actions：lint、typecheck、test）
- `packages/core`：[04-data-model](04-data-model.md) 的全部 zod schema，以及 `renderReportMarkdown` 和 `renderSummaryMarkdown`
- `packages/runner`：参数数组、超时、环境变量白名单、日志
- **验收**：用手写的 `report.json` 渲染出 de / zh / en 三种 Markdown，快照测试通过；含 LaTeX、表格、超长拆分的用例

### M1：无界面的端到端批改（命令行）
- `apps/server` 的 intake（仓库缓存、worktree、路径规则）和 harness driver（`DeepSeekHarness`）
- `packages/dsh-plugin`：除初审评估外的全部工具，加策略钩子
- 临时 CLI：`corrector run --repo … --submission … --assignment … --mode gui`，把报告输出到 stdout 和 Job 目录
- **验收**：合成夹具 `synthetic-physics` 上，预埋的 🔴 错误至少找到 80%；收尾检查全部通过；策略钩子把"必须拒绝"命令样例 100% 拒绝

### M2：反馈适配器
- `packages/feedback`：`gui`、`issue`（评论、编辑、新建）、`pr`（新建 PR、评审已有 PR）；计划与执行分离；隐藏标记实现幂等；撤回
- **验收**：
  - 单元测试：给定报告和目标，生成的 `PublishPlan.steps` 与预期的 argv 完全一致（快照）
  - 编程作业：`Finding.codeEdits` 生成独立的代码 commit（普通文件按行、notebook 按 cell），计划里带 diff 预览；`base` 已前进时 `BASE_MOVED`；已有 PR 的行内评审生成 suggestion block
  - 集成测试（需设置 `CORRECTOR_E2E_REPO=<owner>/<sandbox-repo>`，默认跳过）：在沙箱仓库里依次完成发评论、再发布（应为编辑而非新评论）、撤回；PR 新建、追加、关闭

### M3：React GUI
- 页面 1–5（见 [07-gui](07-gui.md)），WebSocket 事件，审批和提问弹窗，报告编辑，发布确认
- **验收**：Playwright 端到端测试（用桩替代 `dsh` 和 `gh`）：新建任务 → 运行 → 出现审批弹窗并允许 → 报告就绪 → 编辑一条发现 → 生成发布计划 → 确认 → 显示结果链接

### M4：初审评估与 Domain Pack
- 阶段 6（初审评估）的工具和提示词
- 内置 packs：`physics`、`math`、`programming`、`writing`（见 [domain-packs](domain-packs.md)）
- OCR 兜底（`vision: false`）
- **验收**：真实夹具上的评估指标达标（见下文）

### M5：打磨
- 桌面打包（已完成：Electron + NSIS 安装包，`pnpm release:desktop`）、Job 删除和清理、性能（页面渲染并行、缓存）
- 提示词迭代：用回归集对比不同提示词或模型的指标

## 回归测试集

### 合成夹具（公开，提交进本仓库 `fixtures/synthetic/`）

自己编造的作业和提交，不含任何真实个人数据。每个夹具包含：
- `assignment.*`、`submission.*`（PDF 由 LaTeX 或 Markdown 源文件生成，源文件一起提交；公式要渲染成图片，模拟真实导出效果）
- `expected.yaml`：预埋的问题清单

`synthetic-physics` 至少预埋以下问题（覆盖 [02](02-grading-workflow.md) 的检查维度）：

| 维度 | 预埋内容 |
|---|---|
| 形式 | 抬头缺一个字段；固定必交项缺失；残留 `???` 占位符 |
| 完整性 | 某小题问"在哪些时刻"，只答了位置 |
| 中间步骤 | 代入时数值错一个数量级，但最终结果正确 |
| 结果 | 一个角度算错（象限错误） |
| 方法 | 用"路程占比"求简谐振动的时间 |
| 记号 | 点积结果写成向量；偏导写成 `d` |
| 单位 | 某常数的量纲错误；eV/Å² 换算漏平方 |
| 语言 | 一句其他语言的句子；两三个拼写错误 |
| 版面 | 一行公式超出页面右边缘被截断（结果其实正确，**不应**报错，应指出"被截断"） |

另外提供一份**故意有错的初审** `prior-review.md`：1 条错误判断（agent 应判 `disagree`），1 条部分正确（`partially`），2 条正确（`agree`），1 条明确向 AI 提问（必须有 `answer`）。

`synthetic-programming`：一个小 Python 项目，含一个边界条件 bug 和一个失败的测试，提交方式为一个 PR。`synthetic-writing`：一篇 500 字的短文，含论证漏洞和语法错误。

### 真实夹具（私有，不进本仓库）

开发者在本地创建 `fixtures.local.yaml`（已在 `.gitignore` 中），指向私有课程仓库：

```yaml
fixtures:
  - id: physics-blatt03
    repo: <owner>/<private-repo>
    ref: <commit-sha>
    submission: <path/to/submission.pdf>
    assignment: <path/to/Blatt03.pdf>
    priorReview: { issue: <n> }
    expected:
      # 期望输出：私有仓库 issue 里人工确认过的"补充批改"评论
      issueComment: { issue: <n>, commentId: <id> }
      mustFind: <path/in/private/repo/expected/blatt03.yaml>
```

已有 3 份真实夹具可用（物理，Blatt 03 / 04 / 05，各 12–15 页；每份都有人工初审，以及人工确认过的补充批改）。对应的 `mustFind` 清单由仓库所有者整理，放在私有仓库中。

### 评估指标

| 指标 | 定义 | M4 目标 |
|---|---|---|
| 🔴 召回率 | 找到的 `mustFind` 中 error 条目占比（由人工或 LLM 判定是否匹配） | ≥ 80% |
| 误报率 | 发布内容中被人工判为"不成立"的 🔴 条目占比 | ≤ 10% |
| 初审评估准确率 | `verdict` 与期望一致的比例；**期望为 `disagree` 的条目必须全部命中** | ≥ 85% |
| 数值复核覆盖率 | 提交里有数值结果的小题中，带 `Verification` 的比例 | ≥ 95% |
| 形式项 | 抬头、必交项、占位符、截断，全部检出 | 100% |
| 成本和时长 | 每份 15 页 PDF 的 token 数和耗时 | 记录即可 |

评估脚本 `pnpm eval [--fixture id] [--model …]` 输出一张 Markdown 对比表，可用于比较不同模型和提示词版本。`--no-vision --ocr deepseek` 只对这次评估生效，用于没有 Poppler 的机器。

### 实测记录

2026-11-29，`deepseek-official/deepseek-flash`，`--no-vision --ocr deepseek`（页面由 DeepSeek OCR 识别，未用看图模式），`dsh` 0.2.2-rc.5：

| 样例 | 🔴 召回 | 形式项 | 初审判断 | `disagree` 全中 | 数值复核 | 不应报告的项 | 耗时 |
|---|---|---|---|---|---|---|---|
| synthetic-physics | 6/6 | 4/4 | 5/5 | ✓ | 8/8 | ✓ | 213 s |
| synthetic-programming | 5/5 | 1/1 | — | — | — | ✓ | 110 s |
| synthetic-writing | 7/7 | 1/1 | — | — | — | ✓ | 159 s |

说明：
- 每个样例只跑了一次；误报率需要人工判定，本次未列出的 🔴 只有一条（写作样例里一个真实存在、但未预埋的逗号拼接句）。
- 第一次运行暴露了样例本身的问题（"被截断"的公式行实际没有超出页面），已修正，`pnpm fixtures:build` 现在会检查截断确实发生。
- 写作样例的预期清单在看到结果后做过调整：补上了真实存在的"字数不足"问题，允许发现记在父题号下、允许语法问题记为 🔴。这些调整有过拟合的风险，后续应以新样例或真实夹具复核。
- DeepSeek OCR 会把公式输出为 LaTeX，但也会顺手纠正拼写错误（如 Beschleunigng → Beschleunigung）；拼写检查不能只依赖 OCR 文本。
- 尚未测：看图模式（需要 Poppler）、真实私有夹具、`deepseek-v4-pro`。
