import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cacheUsage, clearCache } from '../src/cache.ts'
import { loadConfig } from '../src/config.ts'
import { intakeUpload } from '../src/intake.ts'
import { JobStore } from '../src/jobs/store.ts'
import { RepoCache } from '../src/repos/cache.ts'

const bytes = (text: string | Buffer) => (typeof text === 'string' ? new TextEncoder().encode(text) : text)

describe('local cache', () => {
  it('measures and clears derived copies but keeps job results and secrets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corrector-cache-'))
    const home = join(root, 'home')
    const config = await loadConfig(home)
    const store = new JobStore(config.jobsRoot)
    const repos = new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] })
    const job = await intakeUpload(
      { config, store, repos },
      {
        repo: { kind: 'upload' },
        submission: { dir: 'submission' },
        assignment: { path: 'assignment/task.pdf' },
        reportLang: 'de',
        summaryLang: 'de',
        feedback: { mode: 'gui' },
      },
      {
        submission: [{ path: 'answer.pdf', data: bytes('%PDF-1.4 answer') }],
        assignment: { path: 'task.pdf', data: bytes('%PDF-1.4 task') },
      },
    )
    const jobDir = store.dir(job.id)
    mkdirSync(join(jobDir, 'pages'), { recursive: true })
    writeFileSync(join(jobDir, 'pages', 'p-001.png'), Buffer.alloc(2048, 1))
    mkdirSync(join(jobDir, 'text'), { recursive: true })
    writeFileSync(join(jobDir, 'text', 'answer.txt'), 'extracted text')
    mkdirSync(join(jobDir, 'exports'), { recursive: true })
    writeFileSync(join(jobDir, 'exports', 'keep.md'), '# kept report')
    writeFileSync(join(jobDir, 'report.json'), '{"kept":true}')
    writeFileSync(join(home, 'secrets.json'), '{"deepseek":"secret"}')
    // A clone and an orphaned upload live under reposRoot too.
    mkdirSync(join(config.reposRoot, 'course', 'repo', '.git'), { recursive: true })
    writeFileSync(join(config.reposRoot, 'course', 'repo', 'README.md'), 'clone')
    mkdirSync(join(config.reposRoot, '_uploads', 'orphan'), { recursive: true })
    writeFileSync(join(config.reposRoot, '_uploads', 'orphan', 'old.pdf'), Buffer.alloc(100, 2))

    const before = await cacheUsage({ config, store, repos })
    expect(before.bytes).toBeGreaterThan(2048)
    expect(before.files).toBeGreaterThan(0)
    expect(before.activeJobs).toBe(0)
    expect(before.parts.uploads).toBeGreaterThan(0)
    expect(before.parts.repositories).toBeGreaterThan(0)
    expect(before.parts.derived).toBeGreaterThan(0)

    const cleared = await clearCache({ config, store, repos })
    expect(cleared.freedBytes).toBeGreaterThan(0)
    expect(cleared.freedFiles).toBeGreaterThan(0)
    expect(existsSync(job.snapshot.worktreePath)).toBe(false)
    expect(existsSync(join(jobDir, 'pages'))).toBe(false)
    expect(existsSync(join(jobDir, 'text'))).toBe(false)
    expect(existsSync(join(config.reposRoot, 'course'))).toBe(false)
    expect(existsSync(join(config.reposRoot, '_uploads'))).toBe(false)
    // Results, exports, the job record and secrets are not cache.
    expect(readFileSync(join(jobDir, 'report.json'), 'utf8')).toBe('{"kept":true}')
    expect(readFileSync(join(jobDir, 'exports', 'keep.md'), 'utf8')).toBe('# kept report')
    expect(readFileSync(join(home, 'secrets.json'), 'utf8')).toContain('secret')
    expect((await store.get(job.id)).status).toBe('draft')

    await store.update(job.id, (j) => ({ ...j, status: 'running' }))
    await expect(clearCache({ config, store, repos })).rejects.toMatchObject({ code: 'JOBS_RUNNING' })
  })
})
