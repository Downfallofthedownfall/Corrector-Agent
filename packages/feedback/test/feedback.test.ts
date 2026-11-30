import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type Finding,
  hiddenMarker,
  initialStages,
  type Job,
  JobInputSchema,
  type JobInputDraft,
  type Report,
  ReportSchema,
  renderReport,
} from '@corrector/core'
import { describe, expect, it } from 'vitest'
import {
  commentableLines,
  executePlan,
  type Exec,
  type ExecResult,
  planPublish,
  planRevert,
  type PublishContext,
} from '../src/index.ts'

const JOB_ID = '01JDEMO000000000000000000A'
const REPORT: Report = ReportSchema.parse(
  JSON.parse(readFileSync(new URL('../../core/test/fixtures/report.de.json', import.meta.url), 'utf8')),
)

function makeJob(input: Partial<JobInputDraft> = {}, publish: Job['publish'] = []): Job {
  return {
    version: 1,
    id: JOB_ID,
    createdAt: '2026-11-29T10:00:00.000Z',
    status: 'review',
    input: JobInputSchema.parse({
      repo: { kind: 'github', owner: 'course', repo: 'physik' },
      submission: { path: 'demo-student/Physik/Physik W45.pdf' },
      assignment: { path: 'Ubungen/Physik/Blatt03.pdf' },
      reportLang: 'de',
      summaryLang: 'zh',
      feedback: { mode: 'gui' },
      ...input,
    }),
    snapshot: {
      commitSha: 'a'.repeat(40),
      worktreePath: '/wt',
      files: [{ role: 'submission', path: 'demo-student/Physik/Physik W45.pdf', sha256: 'b'.repeat(64) }],
    },
    stages: initialStages(),
    publish,
  }
}

interface Call {
  argv: string[]
  files: Record<string, string>
}

type Responder = (argv: string[]) => Partial<ExecResult> | undefined

/** Fake gh/git: answers by argv and captures the temp files passed to it. */
function fakeExec(responders: Responder[]): { exec: Exec; calls: Call[] } {
  const calls: Call[] = []
  const exec: Exec = async (argv) => {
    const files: Record<string, string> = {}
    for (const a of argv) {
      if (/[\\/]corrector-publish-[^\\/]+[\\/]/.test(a) && existsSync(a) && !a.endsWith('pr-worktree')) files[a.replace(/.*corrector-publish-[^\\/]+[\\/]/, '')] = readFileSync(a, 'utf8')
    }
    // git worktree add creates the directory.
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
const authOk: Responder = (a) => (has(a, 'auth', 'status') ? { stdout: 'Logged in' } : undefined)

function issueView(comments: { url: string; body: string }[] = [], state = 'OPEN'): Responder {
  return (a) =>
    has(a, 'issue', 'view')
      ? { stdout: JSON.stringify({ number: 9, title: 'Korrektur W45', state, url: 'https://github.com/course/physik/issues/9', comments }) }
      : undefined
}

function ctxWith(job: Job, responders: Responder[]): { ctx: PublishContext; calls: Call[] } {
  const { exec, calls } = fakeExec(responders)
  return {
    ctx: { job, exec, gh: ['gh'], git: ['git'], repoDir: '/cache/course/physik', now: () => new Date('2026-11-29T12:00:00Z') },
    calls,
  }
}

describe('gui mode', () => {
  it('plans no commands and records an export', async () => {
    const { ctx } = ctxWith(makeJob(), [])
    const plan = await planPublish(REPORT, { mode: 'gui' }, ctx)
    expect(plan.steps).toEqual([])
    expect(plan.bodyMarkdown).not.toContain('corrector-agent job=')
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(records).toMatchObject([{ mode: 'gui', planHash: plan.planHash }])
  })
})

describe('issue comment', () => {
  const target = { mode: 'issue', action: 'comment', issue: 9, editExisting: true } as const

  it('posts a new comment through a body file and records the comment id', async () => {
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      issueView(),
      (a) => (has(a, 'issue', 'comment') ? { stdout: 'https://github.com/course/physik/issues/9#issuecomment-1001\n' } : undefined),
    ])
    const plan = await planPublish(REPORT, target, ctx)
    expect(plan.steps.map((s) => s.argv)).toMatchInlineSnapshot(`
      [
        [
          "gh",
          "issue",
          "comment",
          "9",
          "-R",
          "course/physik",
          "--body-file",
          "<tmp>/body-1.md",
        ],
      ]
    `)
    expect(plan.targetLabel).toBe('course/physik#9')
    expect(plan.warnings).toEqual(['@mentions rewritten as code (no notification): @tutor-bot'])
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(records).toMatchObject([{ mode: 'issue', issueNumber: 9, commentId: '1001', url: 'https://github.com/course/physik/issues/9#issuecomment-1001' }])
    const post = calls.find((c) => has(c.argv, 'issue', 'comment'))!
    expect(post.files['body-1.md']).toContain(`<!-- corrector-agent job=${JOB_ID}`)
    // The body never appears on the command line.
    expect(post.argv.join(' ')).not.toContain('Ergänzende Korrektur')
  })

  it('edits the existing comment when publishing again, and skips unchanged parts', async () => {
    const rendered = renderReport(REPORT, { mode: 'issue', options: makeJob().input.options })
    const oldBody = `old\n${hiddenMarker(JOB_ID, '000000000000')}`
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      issueView([
        { url: 'https://github.com/course/physik/issues/9#issuecomment-555', body: oldBody },
        { url: 'https://github.com/course/physik/issues/9#issuecomment-556', body: 'unrelated' },
      ]),
      (a) => (has(a, 'api', 'PATCH') ? { stdout: JSON.stringify({ id: 555, html_url: 'https://github.com/course/physik/issues/9#issuecomment-555' }) } : undefined),
    ])
    const plan = await planPublish(REPORT, target, ctx)
    expect(plan.steps.map((s) => s.argv)).toEqual([
      ['gh', 'api', '-X', 'PATCH', 'repos/course/physik/issues/comments/555', '--input', '<tmp>/payload-1.json'],
    ])
    expect(plan.targetLabel).toContain('edit existing comment 555')
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(records).toMatchObject([{ commentId: '555', issueNumber: 9 }])
    const payload = JSON.parse(calls.at(-1)!.files['payload-1.json']!) as { body: string }
    expect(payload.body).toBe(rendered.markdown)

    const same = ctxWith(makeJob(), [
      authOk,
      issueView([{ url: 'https://github.com/course/physik/issues/9#issuecomment-555', body: rendered.markdown }]),
    ])
    const again = await planPublish(REPORT, target, same.ctx)
    expect(again.steps).toEqual([])
    expect(again.warnings.some((w) => w.includes('unchanged'))).toBe(true)
  })

  it('splits long reports into numbered comments and warns about closed issues', async () => {
    const long: Report = {
      ...REPORT,
      findings: [
        ...REPORT.findings,
        ...Array.from({ length: 250 }, (_, i): Finding => ({
          ...REPORT.findings[0]!,
          id: `f-${200 + i}`,
          title: `Befund ${i}`,
          detail: 'Lange Begründung mit $x^2$. '.repeat(40),
        })),
      ],
    }
    const { ctx } = ctxWith(makeJob(), [authOk, issueView([], 'CLOSED')])
    const plan = await planPublish(long, target, ctx)
    expect(plan.steps.length).toBeGreaterThan(1)
    expect(plan.steps.map((s) => s.part)).toEqual(plan.steps.map((_, i) => i + 1))
    expect(plan.warnings).toEqual(expect.arrayContaining(['issue #9 is closed', `the report is longer than one comment and will be posted as ${plan.steps.length} comments`]))
    for (const f of plan.tempFiles!) expect(f.content.length).toBeLessThanOrEqual(60_000)
  })

  it('stops when gh is not logged in, and refuses local repositories', async () => {
    const { ctx } = ctxWith(makeJob(), [(a) => (has(a, 'auth', 'status') ? { exitCode: 1, stderr: 'You are not logged into any GitHub hosts' } : undefined)])
    await expect(planPublish(REPORT, target, ctx)).rejects.toMatchObject({ code: 'GH_AUTH' })
    const local = ctxWith(makeJob({ repo: { kind: 'local', path: '/x' } }), [authOk])
    await expect(planPublish(REPORT, target, local.ctx)).rejects.toMatchObject({ code: 'NOT_GITHUB' })
  })
})

describe('issue create', () => {
  it('creates an issue with labels and assignees, then posts further parts on it', async () => {
    const { ctx } = ctxWith(makeJob(), [authOk])
    const plan = await planPublish(REPORT, { mode: 'issue', action: 'create', title: '', labels: ['korrektur'], assignees: ['tutor'] }, ctx)
    expect(plan.steps.map((s) => s.argv)).toMatchInlineSnapshot(`
      [
        [
          "gh",
          "issue",
          "create",
          "-R",
          "course/physik",
          "--title",
          "Korrektur: Physik W45 (Blatt 03)",
          "--body-file",
          "<tmp>/body-1.md",
          "--assignee",
          "tutor",
          "--label",
          "korrektur",
        ],
      ]
    `)
    expect(plan.warnings).toContain('assignees will be notified: tutor')
  })

  it('substitutes the created issue number into later steps', async () => {
    const long: Report = { ...REPORT, findings: [...REPORT.findings, ...Array.from({ length: 250 }, (_, i): Finding => ({ ...REPORT.findings[0]!, id: `f-${300 + i}`, detail: 'Text. '.repeat(200) }))] }
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      (a) => (has(a, 'issue', 'create') ? { stdout: 'https://github.com/course/physik/issues/42\n' } : undefined),
      (a) => (has(a, 'issue', 'comment') ? { stdout: `https://github.com/course/physik/issues/42#issuecomment-${calls.length}\n` } : undefined),
    ])
    const plan = await planPublish(long, { mode: 'issue', action: 'create', title: 'Korrektur' }, ctx)
    expect(plan.steps[1]!.argv).toContain('<created-issue>')
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(calls.find((c) => has(c.argv, 'issue', 'comment'))!.argv).toContain('42')
    expect(records[0]).toMatchObject({ issueNumber: 42, part: { index: 1 } })
    expect(records.length).toBe(plan.steps.length)
  })

  it('edits the earlier issue when publishing again', async () => {
    const job = makeJob({}, [{ at: '2026-11-29T11:00:00Z', mode: 'issue', issueNumber: 42, url: 'https://github.com/course/physik/issues/42', bodySha256: 'x', planHash: 'y' }])
    const { ctx } = ctxWith(job, [authOk])
    const plan = await planPublish(REPORT, { mode: 'issue', action: 'create', title: 'Korrektur' }, ctx)
    expect(plan.steps[0]!.argv.slice(0, 4)).toEqual(['gh', 'issue', 'edit', '42'])
  })
})

describe('pr mode: new review PR', () => {
  const target = { mode: 'pr', draft: true, inlineComments: false } as const
  const repoView: Responder = (a) => (has(a, 'repo', 'view') ? { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' }, visibility: 'PRIVATE', isPrivate: true }) } : undefined)
  const noRemoteBranch: Responder = (a) => (has(a, 'ls-remote') ? { stdout: '' } : undefined)

  it('plans branch, commit, push and a draft PR, never on the default branch', async () => {
    const { ctx } = ctxWith(makeJob(), [authOk, repoView, noRemoteBranch])
    const plan = await planPublish(REPORT, target, ctx)
    expect(plan.steps.map((s) => s.argv)).toMatchInlineSnapshot(`
      [
        [
          "git",
          "-C",
          "/cache/course/physik",
          "fetch",
          "origin",
          "+refs/heads/main:refs/remotes/origin/main",
        ],
        [
          "git",
          "-C",
          "/cache/course/physik",
          "worktree",
          "add",
          "--detach",
          "<tmp>/pr-worktree",
          "origin/main",
        ],
        [
          "git",
          "-C",
          "<tmp>/pr-worktree",
          "add",
          "--",
          "reviews/demo-student/Physik/Physik W45.de.md",
        ],
        [
          "git",
          "-C",
          "<tmp>/pr-worktree",
          "commit",
          "-m",
          "review: Physik W45 (Blatt 03)",
          "-m",
          "Corrector-Agent job 01JDEMO000000000000000000A",
        ],
        [
          "git",
          "-C",
          "<tmp>/pr-worktree",
          "push",
          "-u",
          "origin",
          "HEAD:refs/heads/corrector/physik-w45-20261129-01jdem",
        ],
        [
          "gh",
          "pr",
          "create",
          "-R",
          "course/physik",
          "--base",
          "main",
          "--head",
          "corrector/physik-w45-20261129-01jdem",
          "--title",
          "Review: Physik W45 (Blatt 03)",
          "--body-file",
          "<tmp>/pr-body.md",
          "--draft",
        ],
        [
          "git",
          "-C",
          "/cache/course/physik",
          "worktree",
          "remove",
          "--force",
          "<tmp>/pr-worktree",
        ],
      ]
    `)
    expect(plan.extraFiles?.[0]?.path).toBe('reviews/demo-student/Physik/Physik W45.de.md')
    expect(plan.bodyMarkdown).toContain('🔴 3 inhaltliche Fehler')
    expect(plan.bodyMarkdown).toContain('https://github.com/course/physik/blob/corrector/physik-w45-20261129-01jdem/reviews/demo-student/Physik/Physik%20W45.de.md')
  })

  it('writes the report into the worktree before staging and records the PR', async () => {
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      repoView,
      noRemoteBranch,
      (a) => (has(a, 'pr', 'create') ? { stdout: 'https://github.com/course/physik/pull/7\n' } : undefined),
    ])
    const plan = await planPublish(REPORT, target, ctx)
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(records).toMatchObject([{ mode: 'pr', prNumber: 7, branch: 'corrector/physik-w45-20261129-01jdem' }])
    const staged = calls.find((c) => has(c.argv, 'add', '--'))!
    expect(staged.files['worktree:reviews/demo-student/Physik/Physik W45.de.md']).toContain('## Ergänzende Korrektur')
    expect(has(calls.at(-1)!.argv, 'worktree', 'remove')).toBe(true)
  })

  it('refuses to reuse a branch created by someone else, and warns for public repositories', async () => {
    const { ctx } = ctxWith(makeJob(), [
      authOk,
      (a) => (has(a, 'repo', 'view') ? { stdout: JSON.stringify({ defaultBranchRef: { name: 'main' }, visibility: 'PUBLIC', isPrivate: false }) } : undefined),
      (a) => (has(a, 'ls-remote') ? { stdout: 'abc\trefs/heads/x\n' } : undefined),
      (a) => (has(a, 'pr', 'list') ? { stdout: JSON.stringify([{ number: 3, body: 'someone else', state: 'OPEN' }]) } : undefined),
    ])
    await expect(planPublish(REPORT, target, ctx)).rejects.toMatchObject({ code: 'BRANCH_EXISTS' })
    await expect(planPublish(REPORT, { ...target, branch: 'main' }, ctx)).rejects.toMatchObject({ code: 'UNSAFE_BRANCH' })
  })

  it('resumes a branch this job pushed when opening its PR failed', async () => {
    const branch = 'corrector/physik-w45-20261129-01jdem'
    const sha = 'c'.repeat(40)
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      repoView,
      (a) => (has(a, 'ls-remote') ? { stdout: `${sha}\trefs/heads/${branch}\n` } : undefined),
      (a) => (has(a, 'pr', 'list') ? { stdout: '[]' } : undefined),
      (a) => (has(a, 'log') ? { stdout: `review: Physik W45 (Blatt 03)\n\nCorrector-Agent job ${JOB_ID}\n` } : undefined),
    ])
    const plan = await planPublish(REPORT, target, ctx)
    expect(calls.some((c) => has(c.argv, 'log', sha))).toBe(true)
    expect(plan.steps[0]!.argv).toContain(`+refs/heads/${branch}:refs/remotes/origin/${branch}`)
    expect(plan.steps[1]!.argv).toEqual(['git', '-C', '/cache/course/physik', 'worktree', 'add', '--detach', '<tmp>/pr-worktree', `origin/${branch}`])
    expect(plan.steps.some((s) => has(s.argv, 'pr', 'create'))).toBe(true)
    expect(plan.warnings.some((w) => w.includes('pushed by an earlier attempt'))).toBe(true)
  })

  it('refuses a branch whose tip is not a commit of this job', async () => {
    const branch = 'corrector/physik-w45-20261129-01jdem'
    const { ctx } = ctxWith(makeJob(), [
      authOk,
      repoView,
      (a) => (has(a, 'ls-remote') ? { stdout: `${'d'.repeat(40)}\trefs/heads/${branch}\n` } : undefined),
      (a) => (has(a, 'pr', 'list') ? { stdout: '[]' } : undefined),
      (a) => (has(a, 'log') ? { stdout: 'unrelated work\n\nCorrector-Agent job 01JOTHER00000000000000000A\n' } : undefined),
    ])
    await expect(planPublish(REPORT, target, ctx)).rejects.toMatchObject({ code: 'BRANCH_EXISTS' })
  })

  it('creates no local branch, so a failed attempt can be retried with the same plan', async () => {
    const { ctx } = ctxWith(makeJob(), [authOk, repoView, noRemoteBranch])
    const plan = await planPublish(REPORT, target, ctx)
    expect(plan.steps.some((s) => s.argv.includes('-b') || s.argv.includes('-B'))).toBe(false)
    expect(plan.steps.some((s) => s.argv.some((a) => a.startsWith('--depth')))).toBe(false)
  })

  it('adds a commit to the same branch when publishing again', async () => {
    const job = makeJob({}, [{ at: 'x', mode: 'pr', prNumber: 7, branch: 'corrector/old', bodySha256: 'a', planHash: 'b' }])
    const { ctx } = ctxWith(job, [authOk, repoView])
    const plan = await planPublish(REPORT, target, ctx)
    const verbs = plan.steps.map((s) => s.argv.filter((a) => !a.startsWith('-') && !a.includes('/')).slice(1, 3).join(' '))
    expect(verbs).toEqual(['fetch origin', 'worktree add', 'add', 'commit review: Physik W45 (Blatt 03)', 'push origin', 'pr edit', 'worktree remove'])
    expect(plan.steps[1]!.argv).toContain('origin/corrector/old')
    expect(plan.steps[5]!.argv.slice(0, 4)).toEqual(['gh', 'pr', 'edit', '7'])
    expect(plan.warnings).toContain('PR #7 already exists for this job: a new commit is added and its description updated')
  })

  it('removes the worktree even when a step fails, and reports partial progress', async () => {
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      repoView,
      noRemoteBranch,
      (a) => (has(a, 'push') ? { exitCode: 1, stderr: 'remote: Permission to course/physik.git denied (HTTP 403)' } : undefined),
    ])
    const plan = await planPublish(REPORT, target, ctx)
    await expect(executePlan(plan, plan.planHash, ctx)).rejects.toMatchObject({ code: 'FORBIDDEN', records: [] })
    expect(calls.some((c) => has(c.argv, 'pr', 'create'))).toBe(false)
    expect(has(calls.at(-1)!.argv, 'worktree', 'remove')).toBe(true)
  })
})

describe('pr mode: inline review of an existing PR', () => {
  it('maps findings with lines in the diff to COMMENT review comments', async () => {
    const report: Report = {
      ...REPORT,
      findings: [
        { ...REPORT.findings[0]!, id: 'f-901', locations: [{ file: 'src/solver.py', line: 12 }], title: 'Randfall n = 0 fehlt' },
        { ...REPORT.findings[0]!, id: 'f-902', locations: [{ file: 'src/solver.py', line: 99 }], title: 'Nicht im Diff' },
      ],
      formal: [],
    }
    const { ctx, calls } = ctxWith(makeJob(), [
      authOk,
      (a) => (has(a, 'pr', 'view') ? { stdout: JSON.stringify({ number: 5, state: 'OPEN', url: 'u', headRefName: 'hw' }) } : undefined),
      (a) =>
        a.some((x) => x.endsWith('/pulls/5/files'))
          ? { stdout: JSON.stringify([[{ filename: 'src/solver.py', patch: '@@ -10,2 +10,4 @@\n ctx\n+def f(n):\n+    return 1\n ctx' }]]) }
          : undefined,
      (a) => (has(a, 'POST') ? { stdout: JSON.stringify({ id: 77, html_url: 'https://github.com/course/physik/pull/5#pullrequestreview-77' }) } : undefined),
    ])
    const plan = await planPublish(report, { mode: 'pr', draft: false, inlineComments: true, prNumber: 5 }, ctx)
    const review = JSON.parse(plan.tempFiles![0]!.content) as { event: string; comments: { path: string; line: number }[]; body: string }
    expect(review.event).toBe('COMMENT')
    expect(review.comments).toEqual([expect.objectContaining({ path: 'src/solver.py', line: 12, side: 'RIGHT' })])
    const unmappedSection = review.body.slice(review.body.indexOf('### Befunde ohne Zeilenbezug'))
    expect(unmappedSection).toContain('Nicht im Diff')
    expect(unmappedSection).not.toContain('Randfall n = 0 fehlt')
    const records = await executePlan(plan, plan.planHash, ctx)
    expect(records).toMatchObject([{ mode: 'pr', prNumber: 5, reviewId: '77' }])
    expect(calls.at(-1)!.argv).toEqual(['gh', 'api', '-X', 'POST', 'repos/course/physik/pulls/5/reviews', '--input', expect.stringMatching(/review\.json$/)])
  })
})

describe('plan integrity', () => {
  it('refuses a stale or tampered plan', async () => {
    const { ctx, calls } = ctxWith(makeJob(), [authOk, issueView()])
    const plan = await planPublish(REPORT, { mode: 'issue', action: 'comment', issue: 9, editExisting: true }, ctx)
    await expect(executePlan(plan, 'deadbeef', ctx)).rejects.toMatchObject({ code: 'PLAN_MISMATCH' })
    const tampered = { ...plan, steps: [{ ...plan.steps[0]!, argv: ['gh', 'pr', 'merge', '1'] }] }
    await expect(executePlan(tampered, plan.planHash, ctx)).rejects.toMatchObject({ code: 'PLAN_MISMATCH' })
    expect(calls.some((c) => has(c.argv, 'merge'))).toBe(false)
  })

  it('is deterministic for the same input', async () => {
    const a = await planPublish(REPORT, { mode: 'gui' }, ctxWith(makeJob(), []).ctx)
    const b = await planPublish(REPORT, { mode: 'gui' }, ctxWith(makeJob(), []).ctx)
    expect(a.planHash).toBe(b.planHash)
  })
})

describe('revert', () => {
  it('plans the matching withdrawal for every record type', async () => {
    const { ctx } = ctxWith(makeJob(), [(a) => (a.some((x) => x.endsWith('/reviews/77/comments')) ? { stdout: JSON.stringify([{ id: 1 }, { id: 2 }]) } : undefined)])
    const base = { at: 'x', bodySha256: 'a', planHash: 'b' }
    const argvs = async (r: Parameters<typeof planRevert>[0]) => (await planRevert(r, ctx)).steps.map((s) => s.argv.join(' '))
    expect(await argvs({ ...base, mode: 'issue', issueNumber: 9, commentId: '555' })).toEqual(['gh api -X DELETE repos/course/physik/issues/comments/555'])
    expect(await argvs({ ...base, mode: 'issue', issueNumber: 42 })).toEqual(['gh issue close 42 -R course/physik --reason not planned'])
    expect(await argvs({ ...base, mode: 'pr', prNumber: 7, branch: 'b' })).toEqual(['gh pr close 7 -R course/physik --delete-branch'])
    expect(await argvs({ ...base, mode: 'pr', prNumber: 5, reviewId: '77' })).toEqual([
      'gh api -X DELETE repos/course/physik/pulls/comments/1',
      'gh api -X DELETE repos/course/physik/pulls/comments/2',
      'gh api -X PUT repos/course/physik/pulls/5/reviews/77 --input <tmp>/withdrawn.json',
    ])
    await expect(planRevert({ ...base, mode: 'issue', revertedAt: 'x', commentId: '1' }, ctx)).rejects.toMatchObject({ code: 'NOTHING_TO_REVERT' })
  })
})

describe('commentableLines', () => {
  it('collects right-side lines of every hunk', () => {
    const patch = '@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e\n@@ -20 +21,2 @@\n+x\n y'
    expect([...commentableLines(patch)]).toEqual([1, 2, 3, 4, 21, 22])
    expect(commentableLines(undefined).size).toBe(0)
  })
})
