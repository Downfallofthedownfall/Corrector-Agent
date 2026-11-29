/**
 * Step 2 of publishing: run a confirmed plan. Refuses when the echoed
 * planHash does not match the plan (tampered or stale). Bodies always travel
 * through temporary files (--body-file / --input), never on the command line.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { type PlannedCommand, type PublishPlan, type PublishRecord, sha256Hex } from '@corrector/core'
import { failure, PublishError, type PublishContext } from './context.ts'
import { computePlanHash } from './plan-util.ts'
import { commentIdFromUrl } from './plan.ts'

export interface ExecuteOptions {
  /** Parent directory for the temporary working directory. */
  tmpRoot?: string
  onProgress?: (step: number, total: number, description: string) => void
}

function substitute(text: string, vars: Record<string, string>): string {
  return text.replace(/<tmp>|<created-issue>/g, (m) => {
    const v = vars[m]
    if (v === undefined) throw new PublishError(`placeholder ${m} is not available yet`, 'STEP_FAILED')
    return v
  })
}

async function writeExtraFiles(dir: string, files: NonNullable<PublishPlan['extraFiles']>): Promise<void> {
  const root = resolve(dir)
  for (const f of files) {
    if (isAbsolute(f.path) || normalize(f.path).split(sep).includes('..')) {
      throw new PublishError(`unsafe file path '${f.path}'`, 'STEP_FAILED')
    }
    const target = resolve(root, f.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, f.content, 'utf8')
  }
}

function partBody(plan: PublishPlan, s: PlannedCommand): string {
  const name = s.argv.find((a) => a.startsWith('<tmp>/'))?.slice('<tmp>/'.length)
  const file = plan.tempFiles?.find((f) => f.name === name)
  if (!file) return plan.bodyMarkdown
  if (file.name.endsWith('.json')) {
    try {
      const parsed = JSON.parse(file.content) as { body?: unknown }
      if (typeof parsed.body === 'string') return parsed.body
    } catch {
      // fall through
    }
  }
  return file.content
}

function recordFor(plan: PublishPlan, s: PlannedCommand, stdout: string, ctx: PublishContext): PublishRecord | null {
  const base = {
    at: (ctx.now?.() ?? new Date()).toISOString(),
    mode: plan.mode,
    bodySha256: sha256Hex(partBody(plan, s)),
    planHash: plan.planHash,
  }
  const total = Math.max(1, ...plan.steps.map((x) => x.part ?? 1))
  const part = s.part && total > 1 ? { part: { index: s.part, total } } : {}
  const url = /https:\/\/\S+/.exec(stdout)?.[0]
  const json = () => {
    try {
      return JSON.parse(stdout) as { id?: number | string; html_url?: string; number?: number }
    } catch {
      throw new PublishError(`unexpected output from ${s.argv.slice(0, 3).join(' ')}`, 'INVALID_OUTPUT')
    }
  }
  const issueFromArgv = () => {
    const i = s.argv.findIndex((a) => a === 'comment' || a === 'edit')
    const n = Number(s.argv[i + 1])
    return Number.isFinite(n) ? n : undefined
  }
  switch (s.capture) {
    case 'issue-comment-url': {
      const commentId = commentIdFromUrl(url)
      if (!url || !commentId) throw new PublishError('gh did not print the comment URL', 'INVALID_OUTPUT')
      const issueNumber = Number(/\/issues\/(\d+)/.exec(url)?.[1])
      return { ...base, ...part, url, issueNumber, commentId }
    }
    case 'issue-comment-json': {
      const j = json()
      const issueNumber = Number(/\/issues\/(\d+)/.exec(j.html_url ?? '')?.[1])
      return { ...base, ...part, ...(j.html_url ? { url: j.html_url } : {}), ...(issueNumber ? { issueNumber } : {}), commentId: String(j.id) }
    }
    case 'issue-url': {
      const issueNumber = Number(/\/issues\/(\d+)/.exec(url ?? '')?.[1])
      if (!url || !issueNumber) throw new PublishError('gh did not print the issue URL', 'INVALID_OUTPUT')
      return { ...base, ...part, url, issueNumber }
    }
    case 'issue-edit': {
      const issueNumber = issueFromArgv()
      return { ...base, ...part, ...(url ? { url } : {}), ...(issueNumber ? { issueNumber } : {}) }
    }
    case 'pr-url': {
      const prNumber = Number(/\/pull\/(\d+)/.exec(url ?? '')?.[1])
      if (!url || !prNumber) throw new PublishError('gh did not print the PR URL', 'INVALID_OUTPUT')
      const branch = s.argv[s.argv.indexOf('--head') + 1]
      return { ...base, url, prNumber, ...(branch ? { branch } : {}) }
    }
    case 'pr-edit': {
      const prNumber = Number(s.argv[s.argv.indexOf('edit') + 1])
      const branch = /branch (\S+)\)/.exec(plan.targetLabel)?.[1]
      return { ...base, ...(url ? { url } : {}), prNumber, ...(branch ? { branch } : {}) }
    }
    case 'review-json': {
      const j = json()
      const prNumber = Number(/\/pulls\/(\d+)\/reviews/.exec(s.argv.join(' '))?.[1])
      return { ...base, ...(j.html_url ? { url: j.html_url } : {}), prNumber, reviewId: String(j.id) }
    }
    default:
      return null
  }
}

export async function executePlan(plan: PublishPlan, planHash: string, ctx: PublishContext, opts: ExecuteOptions = {}): Promise<PublishRecord[]> {
  const actual = computePlanHash(plan)
  if (planHash !== plan.planHash || planHash !== actual) {
    throw new PublishError('the plan changed since it was confirmed; review the new plan and confirm again', 'PLAN_MISMATCH')
  }
  if (plan.mode === 'gui' && plan.steps.length === 0) {
    return [{ at: (ctx.now?.() ?? new Date()).toISOString(), mode: 'gui', bodySha256: sha256Hex(plan.bodyMarkdown), planHash }]
  }

  const tmp = await mkdtemp(join(opts.tmpRoot ?? tmpdir(), 'corrector-publish-'))
  const vars: Record<string, string> = { '<tmp>': tmp.split(sep).join('/') }
  const records: PublishRecord[] = []
  let failed: PublishError | undefined
  try {
    for (const f of plan.tempFiles ?? []) await writeFile(join(tmp, f.name), f.content, 'utf8')
    for (const [i, s] of plan.steps.entries()) {
      if (failed && !s.always) continue
      opts.onProgress?.(i + 1, plan.steps.length, s.description)
      try {
        if (s.writeFilesTo) await writeExtraFiles(substitute(s.writeFilesTo, vars), plan.extraFiles ?? [])
        const argv = s.argv.map((a) => substitute(a, vars))
        const r = await ctx.exec(argv, s.cwd ? { cwd: substitute(s.cwd, vars) } : undefined)
        if (r.exitCode !== 0 || r.timedOut) throw failure(argv, r, records)
        const record = recordFor(plan, s, r.stdout, ctx)
        if (record) {
          records.push(record)
          if (s.capture === 'issue-url' && record.issueNumber) vars['<created-issue>'] = String(record.issueNumber)
        }
      } catch (error) {
        if (s.always) continue
        failed = error instanceof PublishError ? error : new PublishError((error as Error).message, 'STEP_FAILED', records, { cause: error })
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
  if (failed) throw new PublishError(failed.message, failed.code, records, { cause: failed })
  return records
}
