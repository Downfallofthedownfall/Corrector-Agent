/**
 * Regressions: report precedence after a re-run, jobs left active by a dead server,
 * concurrent job.json updates, torn event logs, the subscribe window, queued image
 * paths, worktree cleanup, concurrent clones, settings save, publish during a run and
 * the job status after publishing (saved locally vs published).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initialStages, type Job, JobInputSchema, ReportSchema, type ServerEvent, statusFromRecords } from '@corrector/core'
import type { Exec } from '@corrector/feedback'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { EventHub } from '../src/api/events.ts'
import { PublishService } from '../src/api/publish.ts'
import type { RunManager } from '../src/api/runs.ts'
import { loadConfig } from '../src/config.ts'
import { takeQueuedImages } from '../src/harness/driver.ts'
import { intake } from '../src/intake.ts'
import { JobStore } from '../src/jobs/store.ts'
import { RepoCache } from '../src/repos/cache.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

/** Export id of a GUI copy kept on this computer (any ULID). */
const EXPORT = '01JDZ8Q0000000000000000000'

const REPORT = ReportSchema.parse(JSON.parse(readFileSync(new URL('../../../packages/core/test/fixtures/report.de.json', import.meta.url), 'utf8')))

async function storeWithJob(status: Job['status'] = 'review') {
  const root = mkdtempSync(join(tmpdir(), 'corrector-fixes-'))
  const store = new JobStore(join(root, 'jobs'))
  const id = store.newId()
  const job: Job = {
    version: 1,
    id,
    createdAt: new Date().toISOString(),
    status,
    input: JobInputSchema.parse({
      repo: { kind: 'local', path: root },
      submission: { path: 's.pdf' },
      assignment: { path: 'a.pdf' },
      reportLang: 'de',
      summaryLang: 'de',
      feedback: { mode: 'gui' },
    }),
    snapshot: { commitSha: 'local', worktreePath: root, files: [] },
    stages: initialStages(),
    publish: [],
  }
  await store.save(job)
  return { root, store, id, job }
}

const writeReport = (dir: string, name: string, label: string, mtime: Date) => {
  const file = join(dir, name)
  writeFileSync(file, JSON.stringify({ ...REPORT, header: { ...REPORT.header, assignmentLabel: label } }))
  utimesSync(file, mtime, mtime)
}

describe('report precedence', () => {
  it('prefers GUI edits, but a report.json written by a later run supersedes them', async () => {
    const { store, id } = await storeWithJob()
    const dir = store.dir(id)
    writeReport(dir, 'report.json', 'first run', new Date('2026-11-29T10:00:00Z'))
    writeReport(dir, 'report.edited.json', 'edited', new Date('2026-11-29T10:05:00Z'))
    expect((await store.report(id))?.header.assignmentLabel).toBe('edited')
    expect((await store.reportFile(id))?.edited).toBe(true)

    writeReport(dir, 'report.json', 'second run', new Date('2026-11-29T11:00:00Z'))
    expect((await store.report(id))?.header.assignmentLabel).toBe('second run')
    expect((await store.reportFile(id))?.edited).toBe(false)
  })
})

describe('interrupted jobs', () => {
  it('fails runs and reopens publishes whose owning process is gone, and leaves live ones alone', async () => {
    const { store, id: running } = await storeWithJob('running')
    await store.update(running, (j) => ({ ...j, stages: j.stages.map((s) => (s.id === 'extract' ? { ...s, status: 'running' as const } : s)) }))
    // The process that owned the run is gone.
    writeFileSync(join(store.dir(running), 'owner.pid'), '0\n')

    const publishing = store.newId()
    await store.save({ ...(await store.get(running)), id: publishing, status: 'publishing' })
    writeFileSync(join(store.dir(publishing), 'owner.pid'), '0\n')

    // Owned by a live process (this one): another server or a CLI run is still working on it.
    const live = store.newId()
    await store.save({ ...(await store.get(running)), id: live, status: 'awaiting-input' })

    expect((await store.recoverInterrupted()).sort()).toEqual([publishing, running].sort())
    const failed = await store.get(running)
    expect(failed.status).toBe('failed')
    expect(failed.error?.code).toBe('INTERRUPTED')
    expect(failed.stages.find((s) => s.id === 'extract')).toMatchObject({ status: 'failed', note: 'interrupted' })
    expect((await store.get(publishing)).status).toBe('review')
    expect((await store.get(live)).status).toBe('awaiting-input')

    // An interrupted publish of a job that already kept a local copy goes back to 'saved'.
    const savedBefore = store.newId()
    const gui = { at: 'x', mode: 'gui' as const, exportId: EXPORT, bodySha256: 'b', planHash: 'p' }
    await store.save({ ...(await store.get(running)), id: savedBefore, status: 'publishing', publish: [gui] })
    writeFileSync(join(store.dir(savedBefore), 'owner.pid'), '0\n')
    expect(await store.recoverInterrupted()).toEqual([savedBefore])
    expect((await store.get(savedBefore)).status).toBe('saved')
    expect(existsSync(join(store.dir(running), 'owner.pid'))).toBe(false)
  })
})

describe('concurrent job.json updates', () => {
  it('loses no update and never collides on the temp file', async () => {
    const { store, id } = await storeWithJob()
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        store.update(id, (j) => ({ ...j, publish: [...j.publish, { at: String(i), mode: 'gui', bodySha256: 'x', planHash: String(i) }] })),
      ),
    )
    expect((await store.get(id)).publish.map((r) => Number(r.planHash)).sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i))
    expect(readdirSync(store.dir(id)).filter((n) => n.endsWith('.tmp') || n.endsWith('.lock'))).toEqual([])
  })
})

describe('event hub', () => {
  it('survives a torn last line and keeps numbering after the last good event', async () => {
    const { store, id } = await storeWithJob()
    const file = join(store.dir(id), 'events.jsonl')
    writeFileSync(file, `${JSON.stringify({ type: 'job.status', status: 'running', at: 'x', seq: 1 })}\n${JSON.stringify({ type: 'job.status', status: 'review', at: 'x', seq: 2 })}\n{"type":"job.st`)
    const hub = new EventHub(store)
    const event = await hub.emit(id, { type: 'job.status', status: 'review' })
    expect(event.seq).toBe(3)
    const seen: number[] = []
    const unsubscribe = await hub.subscribe(id, 0, (e) => seen.push(e.seq))
    unsubscribe()
    expect(seen).toEqual([1, 2, 3])
    // The new event starts on a line of its own after the torn one.
    expect(readFileSync(file, 'utf8').split('\n').at(-2)).toBe(JSON.stringify(event))
  })

  it('delivers an event emitted while a subscriber joins', async () => {
    const { store, id } = await storeWithJob()
    const hub = new EventHub(store)
    await hub.emit(id, { type: 'job.status', status: 'running' })
    const seen: number[] = []
    // Same tick: the emit runs between the subscriber's wait for pending appends and its
    // file read, before its own append has landed.
    const subscribed = hub.subscribe(id, 0, (e: ServerEvent) => seen.push(e.seq))
    const emitted = hub.emit(id, { type: 'job.status', status: 'review' })
    const [unsubscribe] = await Promise.all([subscribed, emitted])
    await new Promise((r) => setTimeout(r, 20))
    unsubscribe()
    expect(seen).toEqual([1, 2])
  })

  it('delivers every event emitted around a joining subscriber once and in order', async () => {
    for (let round = 0; round < 10; round++) {
      const { store, id } = await storeWithJob()
      const hub = new EventHub(store)
      await hub.emit(id, { type: 'job.status', status: 'running' })
      const seen: number[] = []
      const before = Array.from({ length: 10 }, () => hub.emit(id, { type: 'agent.text.delta', text: 'x' }))
      const subscribed = hub.subscribe(id, 0, (e: ServerEvent) => seen.push(e.seq))
      const after = Array.from({ length: 10 }, () => hub.emit(id, { type: 'agent.text.delta', text: 'y' }))
      await Promise.all([...before, ...after])
      ;(await subscribed)()
      expect(seen).toEqual(Array.from({ length: 21 }, (_, i) => i + 1))
    }
  })
})

describe('queued images', () => {
  it('only sends images inside the job directory, with their media type', async () => {
    const { store, id, root } = await storeWithJob()
    const dir = store.dir(id)
    mkdirSync(join(dir, 'images'))
    writeFileSync(join(dir, 'images', 'scan.jpg'), 'jpeg-bytes')
    writeFileSync(join(root, 'secrets.json'), '{"deepseekApiKey":"sk-secret"}')
    writeFileSync(
      join(dir, 'pending-images.json'),
      JSON.stringify([
        { file: 'images/scan.jpg', label: 'scan' },
        { file: '../../secrets.json', label: 'secret' },
        { file: join(root, 'secrets.json'), label: 'absolute' },
        { file: 'job.json', label: 'not an image' },
      ]),
    )
    const blocks = await takeQueuedImages(dir)
    const images = (blocks ?? []).filter((b) => b.type === 'image') as { mimeType: string; name: string; data: string }[]
    expect(images.map((b) => [b.name, b.mimeType])).toEqual([['scan', 'image/jpeg']])
    expect(Buffer.from(images[0]!.data, 'base64').toString()).toBe('jpeg-bytes')
    expect(existsSync(join(dir, 'pending-images.json'))).toBe(false)
  })
})

function localRepo() {
  const root = mkdtempSync(join(tmpdir(), 'corrector-fixes-repo-'))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'anna'), { recursive: true })
  writeFileSync(join(repo, 'anna', 'W45.pdf'), '%PDF-1.4 s')
  writeFileSync(join(repo, 'Blatt03.pdf'), '%PDF-1.4 a')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  return { root, repo }
}

describe('intake cleanup', () => {
  it('removes the worktree of a failed intake', async () => {
    const { root, repo } = localRepo()
    const config = await loadConfig(join(root, 'home'))
    const deps = { config, store: new JobStore(config.jobsRoot), repos: new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] }) }
    const draft = { repo: { kind: 'local' as const, path: repo }, assignment: { path: 'Blatt03.pdf' }, reportLang: 'de' as const, summaryLang: 'de' as const, feedback: { mode: 'gui' as const } }
    await expect(intake(deps, { ...draft, submission: { path: 'anna/missing.pdf' } })).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' })
    const worktrees = join(config.reposRoot, '_local-worktrees')
    expect(existsSync(worktrees) ? readdirSync(worktrees) : []).toEqual([])
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1)

    const job = await intake(deps, { ...draft, submission: { path: 'anna/W45.pdf' } })
    expect(existsSync(job.snapshot.worktreePath)).toBe(true)
  })
})

describe('repository cache', () => {
  it('shares one clone between concurrent requests for the same repository', async () => {
    const { root, repo } = localRepo()
    const bare = join(root, 'remote.git')
    git(root, 'clone', '-q', '--bare', repo, bare)
    const fakeGh = join(root, 'fake-gh.cjs')
    writeFileSync(fakeGh, 'process.exit(4)\n')
    const repos = new RepoCache({ reposRoot: join(root, 'cache'), git: ['git'], gh: [process.execPath, fakeGh], cloneUrl: () => bare })
    const ref = { kind: 'github' as const, owner: 'course', repo: 'physik' }
    const results = await Promise.all([repos.resolve(ref), repos.resolve(ref), repos.snapshot(ref, 'job1'), repos.resolve(ref)])
    const sha = git(bare, 'rev-parse', 'main')
    expect(results.map((r) => r.commitSha)).toEqual([sha, sha, sha, sha])
    expect(new Set(results.map((r) => r.gitDir)).size).toBe(1)
  })
})

async function appWith(opts: { running?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'corrector-fixes-app-'))
  const config = await loadConfig(join(root, 'home'))
  const store = new JobStore(config.jobsRoot)
  const published: string[] = []
  const app = createApp({
    config,
    store,
    repos: new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] }),
    hub: new EventHub(store),
    runs: { isRunning: () => opts.running ?? false } as unknown as RunManager,
    publisher: {
      plan: async (id: string) => {
        published.push(`plan ${id}`)
        return {}
      },
      publish: async (id: string) => {
        published.push(`publish ${id}`)
        return []
      },
    } as unknown as PublishService,
    token: 't',
    allowedHosts: new Set(['127.0.0.1:1']),
    allowedOrigins: new Set(),
  })
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`http://127.0.0.1:1${path}`, {
        method,
        headers: { host: '127.0.0.1:1', authorization: 'Bearer t', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  return { config, call, published }
}

describe('settings', () => {
  it('saves the model without pinning the resolved data directories in config.yaml', async () => {
    const { config, call } = await appWith()
    writeFileSync(join(config.home, 'config.yaml'), 'reposRoot: ~/corrector-repos\n')
    const view = (await (await call('GET', '/api/config')).json()) as Record<string, unknown> & { model: Record<string, unknown> }
    expect(view.jobsRoot).toBe(config.jobsRoot)
    const res = await call('PUT', '/api/config', { ...view, model: { ...view.model, id: 'deepseek-v4-pro', vision: false } })
    expect(res.status).toBe(200)
    const saved = readFileSync(join(config.home, 'config.yaml'), 'utf8')
    expect(saved).toContain('deepseek-v4-pro')
    expect(saved).not.toContain(config.home)
    expect(saved).toContain('reposRoot: ~/corrector-repos')
    expect(saved).not.toMatch(/jobsRoot|dshHome|coursesDir|domainPacksDir|secretsFile/)
  })

  it('keeps a data directory the user really changed', async () => {
    const { config, call } = await appWith()
    const view = (await (await call('GET', '/api/config')).json()) as Record<string, unknown>
    const elsewhere = join(config.home, '..', 'elsewhere-jobs')
    await call('PUT', '/api/config', { ...view, jobsRoot: elsewhere })
    expect(readFileSync(join(config.home, 'config.yaml'), 'utf8')).toContain('elsewhere-jobs')
  })
})

describe('publishing during a run', () => {
  it('is refused while the job is running', async () => {
    const id = new JobStore('/x').newId()
    const busy = await appWith({ running: true })
    for (const [path, body] of [
      [`/api/jobs/${id}/publish/plan`, { mode: 'gui' }],
      [`/api/jobs/${id}/publish`, { planHash: 'h' }],
      [`/api/jobs/${id}/publish/0/revert`, {}],
    ] as const) {
      const res = await busy.call('POST', path, body)
      expect(res.status).toBe(409)
    }
    expect(busy.published).toEqual([])

    const idle = await appWith({ running: false })
    expect((await idle.call('POST', `/api/jobs/${id}/publish`, { planHash: 'h' })).status).toBe(200)
    expect(idle.published).toEqual([`publish ${id}`])
  })
})

describe('job status after publishing', () => {
  it('derives saved, published or review from the live records', () => {
    const rec = (mode: 'gui' | 'issue' | 'pr', revertedAt?: string) => ({
      at: 'x',
      mode,
      bodySha256: 'b',
      planHash: 'p',
      ...(mode === 'gui' ? { exportId: EXPORT } : {}),
      ...(revertedAt ? { revertedAt } : {}),
    })
    expect(statusFromRecords([])).toBe('review')
    expect(statusFromRecords([rec('gui')])).toBe('saved')
    expect(statusFromRecords([rec('gui'), rec('issue')])).toBe('published')
    expect(statusFromRecords([rec('gui'), rec('pr', 'y')])).toBe('saved')
    expect(statusFromRecords([rec('gui', 'y'), rec('issue', 'y')])).toBe('review')
    // A GUI export from an earlier version kept no copy: it counts for nothing.
    const { exportId: _e, ...legacy } = rec('gui')
    expect(statusFromRecords([legacy])).toBe('review')
    expect(statusFromRecords([legacy, rec('issue', 'y')])).toBe('review')
    expect(statusFromRecords([legacy, rec('issue')])).toBe('published')
  })

  it('settles saved and published jobs that earlier versions left behind, and leaves review alone', async () => {
    const { store, job } = await storeWithJob()
    const legacy = { at: 'x', mode: 'gui' as const, bodySha256: 'b', planHash: 'p' }
    const copy = { ...legacy, exportId: EXPORT }
    const issue = { at: 'x', mode: 'issue' as const, bodySha256: 'b', planHash: 'p', commentId: '1' }
    const make = async (status: Job['status'], publish: Job['publish']) => {
      const id = store.newId()
      await store.save({ ...job, id, status, publish })
      return id
    }
    // An earlier version marked a GUI export (no copy kept) as published.
    const exportedOnly = await make('published', [legacy])
    const withComment = await make('published', [legacy, issue])
    const withdrawn = await make('published', [legacy, { ...issue, revertedAt: 'y' }])
    const savedCopy = await make('saved', [copy])
    // A re-run of a saved job waits in review for the new report.
    const rerun = await make('review', [copy])

    expect((await store.settleStatuses()).sort()).toEqual([exportedOnly, withdrawn].sort())
    expect((await store.get(exportedOnly)).status).toBe('review')
    expect((await store.get(withdrawn)).status).toBe('review')
    expect((await store.get(withComment)).status).toBe('published')
    expect((await store.get(savedCopy)).status).toBe('saved')
    expect((await store.get(rerun)).status).toBe('review')
  })

  it('is saved for local copies only and published once something left this computer, also after failures and withdrawals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corrector-status-'))
    const config = await loadConfig(join(root, 'home'))
    const store = new JobStore(config.jobsRoot)
    const id = store.newId()
    await store.save({
      version: 1,
      id,
      createdAt: new Date().toISOString(),
      status: 'review',
      input: JobInputSchema.parse({
        repo: { kind: 'github', owner: 'course', repo: 'physik' },
        submission: { path: 's.pdf' },
        assignment: { path: 'a.pdf' },
        reportLang: 'de',
        summaryLang: 'de',
        feedback: { mode: 'gui' },
      }),
      snapshot: { commitSha: 'abc', worktreePath: root, files: [] },
      stages: initialStages(),
      publish: [],
    })
    writeFileSync(join(store.dir(id), 'report.json'), JSON.stringify({ ...REPORT, jobId: id }))
    let commentFails = false
    const exec: Exec = async (argv) => {
      const a = argv.join(' ')
      const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false })
      if (a.includes('auth status')) return ok('ok')
      if (a.includes('issue view')) return ok(JSON.stringify({ number: 9, title: 'W45', state: 'OPEN', url: 'https://github.com/course/physik/issues/9', comments: [] }))
      if (a.includes('issue comment') && !commentFails) return ok('https://github.com/course/physik/issues/9#issuecomment-4242\n')
      if (a.includes('-X DELETE')) return ok('')
      return { exitCode: 1, stdout: '', stderr: `refused: ${a}`, timedOut: false }
    }
    const publisher = new PublishService({ config, store, repos: new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] }), hub: new EventHub(store), exec })
    const publishTo = async (target: unknown) => publisher.publish(id, (await publisher.plan(id, target)).planHash)
    const status = async () => (await store.get(id)).status
    const issue = { mode: 'issue', action: 'comment', issue: 9, editExisting: false }

    const [local] = await publishTo({ mode: 'gui' })
    expect(await status()).toBe('saved')

    // A failed comment leaves the local copy live: still 'saved', not 'review'.
    commentFails = true
    await expect(publishTo(issue)).rejects.toMatchObject({ code: 'STEP_FAILED' })
    expect(await status()).toBe('saved')

    commentFails = false
    await publishTo(issue)
    expect(await status()).toBe('published')

    // Withdrawing the comment leaves only the local copy.
    const index = (await store.get(id)).publish.findIndex((r) => r.mode === 'issue')
    await publisher.revert(id, index, (await publisher.revertPlan(id, index)).planHash)
    expect(await status()).toBe('saved')

    await publisher.deleteExport(id, local!.exportId!)
    expect(await status()).toBe('review')
  })
})
