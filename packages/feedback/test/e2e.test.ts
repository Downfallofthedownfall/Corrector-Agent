/**
 * Integration test against a real sandbox repository (docs/09 M2). Skipped
 * unless CORRECTOR_E2E_REPO=<owner>/<sandbox-repo> is set and gh is logged in.
 * It creates and then withdraws an issue, comments and a pull request.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initialStages, type Job, JobInputSchema, type Report, ReportSchema } from '@corrector/core'
import { describe, expect, it } from 'vitest'
import { defaultExec, executePlan, planPublish, planRevert, type PublishContext } from '../src/index.ts'

const SANDBOX = process.env.CORRECTOR_E2E_REPO
const [owner, repo] = (SANDBOX ?? '/').split('/') as [string, string]

const report: Report = ReportSchema.parse(JSON.parse(readFileSync(new URL('../../core/test/fixtures/report.en.json', import.meta.url), 'utf8')))

function job(publish: Job['publish'] = []): Job {
  return {
    version: 1,
    id: `01JE2E${Date.now().toString(36).toUpperCase().padEnd(20, '0')}`.slice(0, 26),
    createdAt: new Date().toISOString(),
    status: 'review',
    input: JobInputSchema.parse({
      repo: { kind: 'github', owner, repo },
      submission: { path: 'demo-student/Physics/Physics W45.pdf' },
      reportLang: 'en',
      summaryLang: 'en',
      feedback: { mode: 'gui' },
    }),
    snapshot: { commitSha: '', worktreePath: '', files: [] },
    stages: initialStages(),
    publish,
  }
}

describe.skipIf(!SANDBOX)(`GitHub sandbox ${SANDBOX ?? '(set CORRECTOR_E2E_REPO)'}`, () => {
  const exec = defaultExec()

  it('comments, re-publishes as an edit, and withdraws', async () => {
    let j = job()
    const base: Omit<PublishContext, 'job'> = { exec, gh: ['gh'], git: ['git'] }
    const issueUrl = execFileSync('gh', ['issue', 'create', '-R', SANDBOX!, '--title', 'corrector e2e', '--body', 'sandbox'], { encoding: 'utf8' }).trim()
    const issue = Number(/\/issues\/(\d+)/.exec(issueUrl)![1])
    try {
      const target = { mode: 'issue', action: 'comment', issue, editExisting: true } as const
      const first = await planPublish(report, target, { ...base, job: j })
      const r1 = await executePlan(first, first.planHash, { ...base, job: j })
      expect(r1[0]?.commentId).toBeTruthy()
      j = { ...j, publish: r1 }

      const changed: Report = { ...report, summary: report.summary, verified: [...report.verified, { taskId: '1a', statement: '1a: extra ✓' }] }
      const second = await planPublish(changed, target, { ...base, job: j })
      expect(second.steps[0]?.argv).toContain('PATCH')
      const r2 = await executePlan(second, second.planHash, { ...base, job: j })
      expect(r2[0]?.commentId).toBe(r1[0]?.commentId)

      const revert = await planRevert(r2[0]!, { ...base, job: j })
      await executePlan(revert, revert.planHash, { ...base, job: j })
    } finally {
      execFileSync('gh', ['issue', 'close', String(issue), '-R', SANDBOX!])
    }
  })

  it('opens a review PR, appends a commit, and closes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'corrector-e2e-'))
    const repoDir = join(dir, 'clone')
    execFileSync('gh', ['repo', 'clone', SANDBOX!, repoDir, '--', '--filter=blob:none', '--no-checkout'])
    let j = job()
    const ctx = (): PublishContext => ({ job: j, exec, gh: ['gh'], git: ['git'], repoDir })
    const target = { mode: 'pr', draft: true, inlineComments: false } as const
    const p1 = await planPublish(report, target, ctx())
    const r1 = await executePlan(p1, p1.planHash, ctx())
    expect(r1[0]?.prNumber).toBeTruthy()
    j = { ...j, publish: r1 }
    const p2 = await planPublish({ ...report, verified: [] }, target, ctx())
    const r2 = await executePlan(p2, p2.planHash, ctx())
    expect(r2[0]?.prNumber).toBe(r1[0]?.prNumber)
    const revert = await planRevert(r1[0]!, ctx())
    await executePlan(revert, revert.planHash, ctx())
  })
})
