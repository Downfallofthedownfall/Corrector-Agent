import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Finding, initialStages, type Job, JobInputSchema, type Report, ReportSchema } from '@corrector/core'
import { describe, expect, it } from 'vitest'
import { planCodeFixes } from '../src/code-edits.ts'
import { type Exec, type ExecResult, executePlan, planPublish, type PublishContext } from '../src/index.ts'

const JOB_ID = '01JCODE000000000000000000A'
const BLANK_SHA = 'a'.repeat(40)
const FIXTURE: Report = ReportSchema.parse(JSON.parse(readFileSync(new URL('../../core/test/fixtures/report.de.json', import.meta.url), 'utf8')))

function makeJob(submission: { path: string; content: string }[]): { job: Job; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'corrector-code-'))
  const worktree = join(dir, 'worktree')
  mkdirSync(worktree, { recursive: true })
  for (const file of submission) {
    const absolute = join(worktree, file.path)
    mkdirSync(join(absolute, '..'), { recursive: true })
    writeFileSync(absolute, file.content)
  }
  const job: Job = {
    version: 1,
    id: JOB_ID,
    createdAt: '2026-11-29T10:00:00.000Z',
    status: 'review',
    input: JobInputSchema.parse({
      repo: { kind: 'github', owner: 'course', repo: 'prog' },
      submission: { dir: 'submission' },
      assignment: { path: 'Ubungen/Blatt03.md' },
      domainPack: 'programming',
      reportLang: 'de',
      summaryLang: 'zh',
      feedback: { mode: 'gui' },
    }),
    snapshot: {
      commitSha: BLANK_SHA,
      worktreePath: worktree,
      files: submission.map((file) => ({ role: 'submission' as const, path: file.path, sha256: 'b'.repeat(64) })),
    },
    stages: initialStages(),
    publish: [],
  }
  return { job, dir }
}

function codeReport(edits: NonNullable<Finding['codeEdits']>, location: Finding['locations'][number]): Report {
  const finding: Finding = {
    ...FIXTURE.findings[0]!,
    id: 'f-901',
    taskId: '1b',
    severity: 'error',
    category: 'result',
    confidence: 'medium',
    title: 'Median bei gerader Anzahl falsch',
    detail: 'Bei gerader Länge wird nur das obere mittlere Element zurückgegeben.',
    evidence: 'median([4, 1, 3, 2]) liefert 3 statt 2,5.',
    fix: 'Die beiden mittleren Werte mitteln.',
    locations: [location],
    codeEdits: edits,
  }
  return { ...FIXTURE, formal: [], priorComments: [], assessments: [], findings: [finding] }
}

interface Call {
  argv: string[]
  files: Record<string, string>
}

function fakeExec(responders: ((argv: string[]) => Partial<ExecResult> | undefined)[]): { exec: Exec; calls: Call[] } {
  const calls: Call[] = []
  const exec: Exec = async (argv) => {
    const files: Record<string, string> = {}
    for (const a of argv) {
      if (/[\\/]corrector-publish-[^\\/]+[\\/]/.test(a) && existsSync(a) && !a.endsWith('pr-worktree')) {
        files[a.replace(/.*corrector-publish-[^\\/]+[\\/]/, '')] = readFileSync(a, 'utf8')
      }
    }
    const wt = argv.indexOf('worktree')
    if (wt >= 0 && argv[wt + 1] === 'add') mkdirSync(argv.find((a) => a.endsWith('pr-worktree'))!, { recursive: true })
    if (argv.includes('add') && argv.includes('--')) {
      const dir = argv[argv.indexOf('-C') + 1]!
      const path = argv[argv.length - 1]!
      files[`worktree:${path}`] = readFileSync(join(dir, path), 'utf8')
    }
    calls.push({ argv: [...argv], files })
    for (const r of responders) {
      const out = r([...argv])
      if (out) return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...out }
    }
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false }
  }
  return { exec, calls }
}

const has = (argv: string[], ...words: string[]) => words.every((w) => argv.includes(w))
const authOk = (a: string[]) => (has(a, 'auth', 'status') ? { stdout: 'Logged in' } : undefined)
const repoView = (a: string[]) => (has(a, 'repo', 'view') ? { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' }, visibility: 'PRIVATE', isPrivate: true }) } : undefined)
const baseAt = (a: string[]) => (has(a, 'ls-remote') && a.some((x) => x.endsWith('refs/heads/main')) ? { stdout: `${BLANK_SHA}\trefs/heads/main\n` } : undefined)
const noBranch = (a: string[]) => (has(a, 'ls-remote', '--heads') ? { stdout: '' } : undefined)

function ctxWith(job: Job, responders: ((argv: string[]) => Partial<ExecResult> | undefined)[]): { ctx: PublishContext; calls: Call[] } {
  const { exec, calls } = fakeExec(responders)
  return { ctx: { job, exec, gh: ['gh'], git: ['git'], repoDir: '/cache/course/prog', now: () => new Date('2026-11-29T12:00:00Z') }, calls }
}

const PYTHON = 'def median(values):\n    values.sort()\n    return values[len(values) // 2]\n'

describe('code fixes in a review PR', () => {
  const target = { mode: 'pr', draft: true, inlineComments: false } as const
  const edits = [{ file: 'submission/stats.py', startLine: 2, endLine: 3, replacement: '    ordered = sorted(values)\n    mid = len(ordered) // 2\n    return ordered[mid] if len(ordered) % 2 else (ordered[mid - 1] + ordered[mid]) / 2' }]

  it('adds the patched submission file as a separate commit and previews the diff', async () => {
    const { job } = makeJob([{ path: 'submission/stats.py', content: PYTHON }])
    const report = codeReport(edits, { file: 'submission/stats.py', line: 2 })
    const { ctx } = ctxWith(job, [authOk, repoView, baseAt, noBranch])
    const plan = await planPublish(report, target, ctx)
    const code = plan.extraFiles?.find((f) => f.path === 'submission/stats.py')
    expect(code?.kind).toBe('code')
    expect(code?.content).toContain('ordered = sorted(values)')
    expect(code?.content).toContain('if len(ordered) % 2')
    expect(code?.preview).toContain('@@ -2,2 +2,3 @@')
    expect(code?.preview).toContain('-    return values[len(values) // 2]')
    const adds = plan.steps.filter((s) => s.argv.includes('add') && s.argv.includes('--'))
    expect(adds[0]!.argv).toContain('submission/stats.py')
    expect(plan.steps.some((s) => s.argv.includes('fix: Physik W45 (Blatt 03)'))).toBe(true)
    expect(plan.bodyMarkdown).toContain('Vorgeschlagene Codeänderungen')
    expect(plan.bodyMarkdown).toContain('`submission/stats.py`')
    expect(plan.warnings.some((w) => w.includes('code fixes'))).toBe(true)
  })

  it('writes the patched code into the worktree and commits it before the report', async () => {
    const { job } = makeJob([{ path: 'submission/stats.py', content: PYTHON }])
    const report = codeReport(edits, { file: 'submission/stats.py', line: 2 })
    const { ctx, calls } = ctxWith(job, [
      authOk,
      repoView,
      baseAt,
      noBranch,
      (a) => (has(a, 'pr', 'create') ? { stdout: 'https://github.com/course/prog/pull/8\n' } : undefined),
    ])
    const plan = await planPublish(report, target, ctx)
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(records).toMatchObject([{ mode: 'pr', prNumber: 8 }])
    const codeAdd = calls.find((c) => c.argv.includes('add') && c.argv.includes('submission/stats.py'))!
    expect(codeAdd.files['worktree:submission/stats.py']).toContain('ordered = sorted(values)')
    const verbs = plan.steps.map((s) => s.argv.slice(3, 5).join(' '))
    expect(verbs.indexOf('commit -m')).toBeLessThan(verbs.lastIndexOf('commit -m'))
  })

  it('refuses to apply code edits when the base branch moved since intake', async () => {
    const { job } = makeJob([{ path: 'submission/stats.py', content: PYTHON }])
    const report = codeReport(edits, { file: 'submission/stats.py', line: 2 })
    const moved = (a: string[]) => (has(a, 'ls-remote') && a.some((x) => x.endsWith('refs/heads/main')) ? { stdout: `${'c'.repeat(40)}\trefs/heads/main\n` } : undefined)
    const { ctx } = ctxWith(job, [authOk, repoView, moved, noBranch])
    await expect(planPublish(report, target, ctx)).rejects.toMatchObject({ code: 'BASE_MOVED' })
  })

  it('applies a notebook cell edit while keeping the rest of the notebook', async () => {
    const notebook = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        { cell_type: 'markdown', metadata: {}, source: ['# Aufgabe\n'] },
        { cell_type: 'code', metadata: {}, execution_count: 1, source: ['values.sort()\n', 'return values[len(values) // 2]\n'], outputs: [] },
      ],
    }
    const { job } = makeJob([{ path: 'submission/nb.ipynb', content: `${JSON.stringify(notebook, null, 1)}\n` }])
    const report = codeReport([{ file: 'submission/nb.ipynb', cell: 2, replacement: 'ordered = sorted(values)\nreturn ordered[len(ordered) // 2]' }], {
      file: 'submission/nb.ipynb',
      cell: 2,
    })
    const fixes = await planCodeFixes(job, report, job.input.options)
    expect(fixes).toHaveLength(1)
    const parsed = JSON.parse(fixes[0]!.content) as { cells: { source: string[] | string }[] }
    expect(parsed.cells[0]!.source).toEqual(['# Aufgabe\n'])
    expect(parsed.cells[1]!.source).toEqual(['ordered = sorted(values)\n', 'return ordered[len(ordered) // 2]'])
    expect(fixes[0]!.preview).toContain('cell 2')
  })
})

describe('code suggestions in an inline PR review', () => {
  it('turns a line code edit into a GitHub suggestion block', async () => {
    const { job } = makeJob([{ path: 'src/solver.py', content: 'def f(n):\n    return 1\n' }])
    const report = codeReport([{ file: 'src/solver.py', startLine: 12, endLine: 12, replacement: '    return 2' }], { file: 'src/solver.py', line: 12 })
    const { ctx } = ctxWith(job, [
      authOk,
      (a) => (has(a, 'pr', 'view') ? { stdout: JSON.stringify({ number: 5, state: 'OPEN', url: 'u', headRefName: 'hw' }) } : undefined),
      (a) =>
        a.some((x) => x.endsWith('/pulls/5/files'))
          ? { stdout: JSON.stringify([[{ filename: 'src/solver.py', patch: '@@ -10,2 +10,4 @@\n ctx\n+def f(n):\n+    return 1\n ctx' }]]) }
          : undefined,
    ])
    const plan = await planPublish(report, { mode: 'pr', draft: false, inlineComments: true, prNumber: 5 }, ctx)
    const review = JSON.parse(plan.tempFiles![0]!.content) as { comments: { line: number; body: string }[] }
    expect(review.comments[0]).toMatchObject({ line: 12 })
    expect(review.comments[0]!.body).toContain('```suggestion')
    expect(review.comments[0]!.body).toContain('    return 2')
  })
})
