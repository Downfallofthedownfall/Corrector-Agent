#!/usr/bin/env node
/**
 * Corrector CLI:
 *   corrector serve                      — local web GUI + API on 127.0.0.1
 *   corrector run --repo … --submission … --assignment …   — headless run (M1)
 * `run` prints the report Markdown to stdout and leaves everything in the job directory.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../api/server.ts'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { type JobInputDraft, LangSchema, type RepoRef, renderSummaryMarkdown, type ServerEventBody } from '@corrector/core'
import { loadConfig } from '../config.ts'
import { checkHealth } from '../health.ts'
import { intake, IntakeError, resolveAssignment } from '../intake.ts'
import { JobStore } from '../jobs/store.ts'
import { RepoCache } from '../repos/cache.ts'
import { runJob, type ApprovalOutcome } from '../harness/driver.ts'

const USAGE = `Usage:
  corrector serve [--port 4317] [--dev-origin http://127.0.0.1:5173] [--fake-harness]
  corrector doctor
  corrector resolve-assignment --repo <owner/repo|path> --submission <path> --course <id>
  corrector run --repo <owner/repo|path> --submission <path> --assignment <path> [options]

Run options:
  --ref <ref>                 branch, tag or commit (default: remote default branch; HEAD for a local path)
  --prior-issue <n>           prior review from issue #n
  --prior-file <file>         prior review from a local text file
  --domain-pack <id>          physics | math | programming | writing | custom
  --course <id>               course profile (~/.corrector/courses/<id>.yaml)
  --report-lang <de|zh|en>    report language (default from config, else de)
  --summary-lang <de|zh|en>   operator summary language (default from config, else en)
  --mode gui                  feedback mode (only gui until milestone M2)
  --approve <ask|deny>        tool approvals: ask on the terminal or deny (default ask when interactive)
  --min-confidence <level>    minConfidenceToPublish (default medium)
`

function parseRepo(value: string, ref?: string): RepoRef {
  const gh = /^([A-Za-z0-9_.][A-Za-z0-9_.-]*)\/([A-Za-z0-9_.][A-Za-z0-9_.-]*)$/.exec(value)
  if (gh && !value.startsWith('.')) return { kind: 'github', owner: gh[1]!, repo: gh[2]!, ...(ref ? { ref } : {}) }
  return { kind: 'local', path: value, ...(ref ? { ref } : {}) }
}

function printEvent(e: ServerEventBody): void {
  switch (e.type) {
    case 'tool.call':
      process.stderr.write(`→ ${e.name} ${e.argsPreview.slice(0, 120)}\n`)
      break
    case 'tool.result':
      if (!e.ok) process.stderr.write(`  ✗ ${e.preview.slice(0, 200)}\n`)
      break
    case 'job.status':
      process.stderr.write(`[job] ${e.status}\n`)
      break
    case 'error':
      process.stderr.write(`[error] ${e.code}: ${e.message}\n`)
      break
    default:
      break
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  const { values } = parseArgs({
    args: rest,
    options: {
      repo: { type: 'string' },
      ref: { type: 'string' },
      submission: { type: 'string' },
      assignment: { type: 'string' },
      'prior-issue': { type: 'string' },
      'prior-file': { type: 'string' },
      'domain-pack': { type: 'string' },
      course: { type: 'string' },
      'report-lang': { type: 'string' },
      'summary-lang': { type: 'string' },
      mode: { type: 'string', default: 'gui' },
      approve: { type: 'string' },
      'min-confidence': { type: 'string' },
      port: { type: 'string' },
      'dev-origin': { type: 'string', multiple: true },
      'fake-harness': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  })
  if (!command || values.help) {
    process.stdout.write(USAGE)
    return command ? 0 : 1
  }

  const config = await loadConfig()
  const store = new JobStore(config.jobsRoot)
  const logger = process.env.CORRECTOR_DEBUG ? (e: unknown) => process.stderr.write(`[run] ${JSON.stringify(e)}\n`) : undefined
  const repos = new RepoCache({ reposRoot: config.reposRoot, git: config.binaries.git, gh: config.binaries.gh, ...(logger ? { logger } : {}) })
  const deps = { config, store, repos }

  if (command === 'serve') {
    const webDist = fileURLToPath(new URL('../../../web/dist/', import.meta.url))
    const server = await startServer({
      config,
      port: values.port ? Number(values.port) : 4317,
      webDist,
      devOrigins: values['dev-origin'] ?? [],
      harness: values['fake-harness'] || process.env.CORRECTOR_FAKE_HARNESS === '1' ? 'fake' : 'dsh',
    })
    process.stderr.write(
      `Corrector GUI: ${server.url}/\n` +
        `Dev GUI (Vite): http://127.0.0.1:5173/#token=${server.token}&api=${encodeURIComponent(server.url)}\n` +
        'Press Ctrl+C to stop.\n',
    )
    await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()))
    await server.close()
    return 0
  }

  if (command === 'doctor') {
    const health = await checkHealth(config)
    for (const h of health) {
      const mark = h.ok ? '✓' : h.optional ? '⚠' : '✗'
      process.stdout.write(`${mark} ${h.name.padEnd(10)} ${h.version ?? ''}${h.hint ? `  — ${h.hint}` : ''}\n`)
    }
    process.stdout.write(`model: ${config.model.provider}/${config.model.id} (vision: ${config.model.vision})\nhome: ${config.home}\n`)
    return health.every((h) => h.ok || h.optional) ? 0 : 1
  }

  if (!values.repo || !values.submission) throw new IntakeError('--repo and --submission are required', 'USAGE')
  const repo = parseRepo(values.repo, values.ref)

  if (command === 'resolve-assignment') {
    if (!values.course) throw new IntakeError('--course is required', 'USAGE')
    // Resolve only: a worktree (repos.snapshot) would be left behind by every call.
    const resolved = await repos.resolve(repo)
    const r = await resolveAssignment(deps, { ...resolved, submissionPath: values.submission, course: values.course })
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`)
    return r.needsConfirmation ? 2 : 0
  }

  if (command !== 'run') {
    process.stderr.write(`unknown command '${command}'\n${USAGE}`)
    return 1
  }
  if (values.mode !== 'gui') throw new IntakeError('only --mode gui is available before milestone M2', 'USAGE')
  if (!values.assignment) throw new IntakeError('--assignment is required (use resolve-assignment to find candidates)', 'USAGE')

  const draft: JobInputDraft = {
    repo,
    submission: { path: values.submission },
    assignment: { path: values.assignment },
    reportLang: LangSchema.parse(values['report-lang'] ?? config.defaults.reportLang ?? 'de'),
    summaryLang: LangSchema.parse(values['summary-lang'] ?? config.defaults.summaryLang ?? 'en'),
    feedback: { mode: 'gui' },
    options: values['min-confidence'] ? { minConfidenceToPublish: values['min-confidence'] as 'high' | 'medium' | 'low' } : {},
    ...(values['domain-pack'] ? { domainPack: values['domain-pack'] } : {}),
    ...(values.course ? { course: values.course } : {}),
    ...(values['prior-issue'] ? { priorReview: { kind: 'issue' as const, number: Number(values['prior-issue']) } } : {}),
    ...(values['prior-file'] ? { priorReview: { kind: 'text' as const, body: await readFile(values['prior-file'], 'utf8') } } : {}),
  }

  const job = await intake(deps, draft)
  process.stderr.write(`[job] ${job.id} at ${job.snapshot.commitSha.slice(0, 7)} — ${store.dir(job.id)}\n`)

  const interactive = process.stdin.isTTY && values.approve !== 'deny'
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stderr }) : null
  try {
    const result = await runJob(deps, job.id, {
      onEvent: printEvent,
      onApproval: async (req): Promise<ApprovalOutcome> => {
        if (!rl) return 'rejected'
        const answer = await rl.question(`Allow ${req.toolName} once? ${req.reason ?? ''} [y/N] `)
        return answer.trim().toLowerCase() === 'y' ? 'allowed-once' : 'rejected'
      },
    })
    if (!result.finished) {
      process.stderr.write(`The agent did not finish the report.\n${result.finalResponse}\n`)
      return 3
    }
  } finally {
    rl?.close()
  }

  const report = await store.report(job.id)
  if (!report) return 3
  process.stdout.write(await readFile(join(store.dir(job.id), `report.${report.lang}.md`), 'utf8'))
  process.stderr.write(`\n${renderSummaryMarkdown(report, { options: job.input.options })}`)
  return 0
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  },
)
