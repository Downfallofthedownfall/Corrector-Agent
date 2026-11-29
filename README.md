# Corrector-Agent

Corrector-Agent 批改仓库里的作业：读一份提交文件（PDF、Markdown、LaTeX、代码……），对照题目逐题检查，再用三种方式之一给出反馈：

| 模式 | 结果 |
|---|---|
| `gui` | 只在桌面/网页 GUI 里显示文字反馈，可复制或导出 Markdown |
| `issue` | 用 `gh` CLI 在 GitHub issue 下发评论，或新建 issue |
| `pr` | 用 `gh` CLI 新建分支，提交批改报告（文本类提交可附修改建议），开 Draft PR |

技术栈计划：
- **Agent 运行时**：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）。批改逻辑写成一个 TypeScript `dsh` 插件。
- **后端**：Node 服务，通过 `@deepseek-ai/dsh-sdk-client` 驱动 `dsh`，并执行 `gh` 命令。
- **前端**：React GUI。

学科不限。物理、数学、编程、写作等学科差异放在可插拔的 **Domain Pack** 里。

> 当前状态：**只有设计文档，还没有代码**。代码 agent 请先读 [`AGENTS.md`](AGENTS.md)。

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
