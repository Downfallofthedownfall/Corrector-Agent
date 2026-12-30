# Corrector-Agent

**English** · [简体中文](README.zh-CN.md) · [Deutsch](README.de.md)

Corrector-Agent grades coursework in a repository: it reads a submission (PDF, Markdown, LaTeX, Jupyter notebook, code, …), checks it problem by problem against the assignment, and gives feedback in one of three ways:

| Mode | Result |
|---|---|
| `gui` | Shows text feedback only in the desktop/web GUI; can be copied or exported as Markdown |
| `issue` | Posts a comment on a GitHub issue, or opens a new issue, via the `gh` CLI |
| `pr` | Creates a branch and commits the grading report via the `gh` CLI; for programming assignments, precise code changes can also be added as separate commits to the same PR (pushed only after a human confirms the diff) |

Besides GitHub repositories and local folders, the new-job wizard can upload submission and assignment files from this computer. Those jobs are graded from a private local snapshot, and their feedback stays in the local GUI.

Code and notebooks are read directly as text: notebook cells, code, and outputs are converted to text by `corrector_extract_text`, without rendering pages or running OCR; only PDFs and images use the vision path.

Planned tech stack:
- **Agent runtime**: [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). Grading logic is a TypeScript `dsh` plugin.
- **Backend**: Node service that drives `dsh` through `@deepseek-ai/dsh-sdk-client` and runs `gh` commands.
- **Frontend**: React GUI.

Any subject. Differences between physics, math, programming, writing, etc. live in pluggable **Domain Packs**.

> Current status: code and acceptance tests for M0–M3 are complete: core types and report rendering, the command execution wrapper, Domain Packs, the `dsh` plugin, feedback adapters, the HTTP/WebSocket backend, and the React GUI (Playwright end-to-end tests pass). Real-model evaluation has been run with `deepseek-flash`: 3 synthetic samples (OCR mode, results in [docs/09](docs/09-roadmap-testing.md)) and 1 real physics assignment (vision mode, fixture not checked in). Not yet tested: initial grading evaluation on real data, real publishing to GitHub (needs a sandbox repository). Code agents should read [`AGENTS.md`](AGENTS.md) first.

## Usage

Requires Node 24+, pnpm 12, git, and the GitHub CLI (`gh auth login`), plus one of:

- **Vision grading (recommended)**: Poppler (`pdftoppm` / `pdftotext`) + an image-capable `deepseek-flash` model. The xpdf build of `pdftotext` bundled with Git for Windows is not sufficient.
- **Text-only model / no Poppler**: `model.vision: false` + `ocr.adapter: deepseek` to recognize PDFs directly with the [DeepSeek OCR API](https://api-docs.deepseek.com/guides/ocr/) (billed per page, about $0.225 / 1000 pages).

```sh
pnpm install
pnpm build
pnpm corrector doctor          # checks external tools, model, OCR config, and Python packages required by domain packs (⚠ only affects the respective domain pack)
pnpm corrector serve           # GUI: http://127.0.0.1:4317/
pnpm corrector run --repo <owner/repo|path> --submission <path> --assignment <path> --report-lang de --summary-lang zh
```

You can enter the model API key on the GUI's Settings page (stored only in `secrets.json` in the Corrector home, permissions 600, never returned by the API; takes precedence over environment variables), or provide it via `DEEPSEEK_API_KEY` or `dsh`'s credential service. It is never written to the repository or `config.yaml`. Local config lives in `~/.corrector/config.yaml` (change the location with `CORRECTOR_HOME`), for example:

```yaml
model: { provider: deepseek-official, id: deepseek-flash, vision: true, reasoningEffort: high }   # high balances quality and speed
defaults: { reportLang: de, summaryLang: zh }
# text-only model:
# model: { id: deepseek-v4-pro, vision: false }
# ocr: { adapter: deepseek }        # purpose: rich_layout_recognition (default) | text_recognition
concurrency: 4                      # pages rendered in parallel
```

Settings shows how much space the local cache uses and can clear uploaded inputs, repository checkouts and rendered caches. Job records, reports, exports and settings are kept, but affected jobs need their inputs supplied again before they can be re-run.

## Desktop (Windows)

`Corrector-Setup-<version>.exe` is the installer for the Electron desktop app (per-user install, selectable directory, creates Start-menu and desktop shortcuts). The app window contains the full GUI: the backend service is started by the same `Corrector.exe` in Node mode, listens only on a random `127.0.0.1` port, and stops when the window closes; the renderer has no Node privileges, and external links (issues, PRs) open in the default browser. Server logs are at `%APPDATA%\Corrector\logs\server.log` (menu "Help → Open server log"). Keep the installation directory short (the default `%LOCALAPPDATA%\Programs\Corrector` or something like `D:\Corrector` is fine): the deepest file path in the `dsh` dependencies is about 190 characters, and the full path must stay within Windows' 260-character limit.

First run: enter your DeepSeek API key in Settings; without Poppler, turn off "The model reads page images" and select DeepSeek OCR; to publish to issues / PRs you also need the GitHub CLI installed and `gh auth login` run.

```sh
pnpm desktop                   # development: build main process and start Electron (run pnpm build first)
pnpm release:desktop [--dir]   # installer → release/desktop/; --dir only builds win-unpacked
```

## Windows portable version

The `Corrector-<version>-win-x64.zip` from [Releases](https://github.com/Downfallofthedownfall/Corrector-Agent/releases) is extract-and-run and bundles the Node.js runtime, so no separate Node or pnpm installation is needed: double-click `Corrector.exe` and the browser opens the GUI; keep the console window open, closing it stops the app. CLI usage such as `Corrector.exe doctor` and `Corrector.exe run …` is the same as above.

To build it yourself (on Windows): `pnpm release:win`, output goes to `release/`. Both builds use `scripts/deploy-server.mjs` to deploy server dependencies: it strips the LibreOffice components bundled with `dsh` (not needed for grading; `--keep-office` keeps them), type declarations, and source maps, leaving about 20,000 files.

## Development

```sh
pnpm lint && pnpm typecheck && pnpm test     # unit and integration tests
PW_CHANNEL=msedge pnpm e2e                   # GUI end-to-end (Playwright; CI uses chromium)
pnpm --filter @corrector/desktop e2e         # desktop smoke test; CORRECTOR_DESKTOP_EXE=<Corrector.exe> tests the packaged build
pnpm dev:web                                 # Vite dev server, used with `pnpm corrector serve --fake-harness`
pnpm fixtures:build                          # regenerate synthetic sample PDFs from their sources
pnpm eval [--fixture id] [--model id]        # real-model regression evaluation, outputs a Markdown comparison table
CORRECTOR_E2E_REPO=<owner>/<sandbox> pnpm vitest run packages/feedback   # real GitHub integration tests
```

`corrector serve --fake-harness` substitutes a scripted fake runtime for the model so you can try the full GUI flow at no cost.

| Package | Contents |
|---|---|
| `packages/core` | zod schemas, i18n, report and summary rendering (filtering, @ rewriting, hidden markers, splitting of overlong content), validation, path rules |
| `packages/runner` | external commands: argument arrays, timeouts (kill process tree), environment-variable allowlist, output caps, logging |
| `packages/domain-packs` | Domain Pack / Course Profile loader; built-in physics / math / programming / writing |
| `packages/dsh-plugin` | `corrector_*` tools, system prompt, policy hooks (deny all GitHub writes), DeepSeek OCR adapter |
| `packages/feedback` | The gui / issue / pr feedback modes: plan first, then execute; `planHash` checks, idempotency, splitting, withdrawal |
| `apps/server` | config, job store, repository cache and worktrees, intake, harness driver, REST + WebSocket API, CLI, evaluation |
| `apps/web` | React GUI: job list, new-job wizard, run view, report review, publish confirmation; light/dark theme |
| `apps/desktop` | Electron shell: starts the local service, single-instance window, electron-builder installer |
| `fixtures/synthetic` | Synthetic samples (no personal data): source files, generated PDFs, planted-issue lists |

## Documentation index

| Document | Contents |
|---|---|
| [01-overview](docs/01-overview.md) | Goals, non-goals, user stories, glossary |
| [02-grading-workflow](docs/02-grading-workflow.md) | **Core: grading workflow**, phase checklists, practical experience |
| [03-architecture](docs/03-architecture.md) | Component breakdown, DeepSeek Harness integration, directory structure, sequence diagrams |
| [04-data-model](docs/04-data-model.md) | Type definitions for Job / Finding / Report etc. |
| [05-dsh-plugin](docs/05-dsh-plugin.md) | `dsh` plugin: tool list, parameters, hooks, configuration |
| [06-feedback-modes](docs/06-feedback-modes.md) | Concrete `gh` commands for the three feedback modes, idempotency and rollback |
| [07-gui](docs/07-gui.md) | React UI, backend API / WebSocket protocol |
| [08-security-privacy](docs/08-security-privacy.md) | Prompt injection, permission approvals, credentials, privacy |
| [09-roadmap-testing](docs/09-roadmap-testing.md) | Milestones, acceptance criteria, regression test set |
| [prompts/grader-system-prompt](docs/prompts/grader-system-prompt.md) | Grading agent system prompt draft |
| [templates/report](docs/templates/report.md) | Report templates (de / zh / en) |
| [domain-packs](docs/domain-packs.md) | Domain Pack format and examples (physics / math / programming / writing) |

## License

[MIT](LICENSE)
