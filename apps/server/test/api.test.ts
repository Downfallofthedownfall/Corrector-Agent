/**
 * HTTP + WebSocket API against a real server on 127.0.0.1 with the scripted
 * harness and a stubbed gh: create → run → approval → report → edit →
 * publish plan → confirm → withdraw → delete.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Report, ServerEvent } from '@corrector/core'
import type { Exec } from '@corrector/feedback'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '../src/api/server.ts'
import { loadConfig } from '../src/config.ts'

let server: RunningServer
let testConfig: Awaited<ReturnType<typeof loadConfig>>
const fakeDeepseek = (async (_url: string | URL | Request, init?: RequestInit) => {
  const auth = new Headers(init?.headers).get('authorization')
  return auth === 'Bearer sk-rejected-key-000'
    ? new Response('{"error":{"message":"invalid"}}', { status: 401 })
    : new Response(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }), { status: 200 })
}) as typeof fetch
let repo: string
const ghCalls: string[][] = []

const fakeGh: Exec = async (argv) => {
  ghCalls.push([...argv])
  const a = argv.join(' ')
  if (a.includes('auth status')) return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false }
  if (a.includes('issue view')) {
    return { exitCode: 0, stdout: JSON.stringify({ number: 9, title: 'W45', state: 'OPEN', url: 'https://github.com/o/r/issues/9', comments: [] }), stderr: '', timedOut: false }
  }
  if (a.includes('issue comment')) return { exitCode: 0, stdout: 'https://github.com/o/r/issues/9#issuecomment-4242\n', stderr: '', timedOut: false }
  if (a.includes('-X DELETE')) return { exitCode: 0, stdout: '', stderr: '', timedOut: false }
  return { exitCode: 1, stdout: '', stderr: `unexpected ${a}`, timedOut: false }
}

async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T }
}

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), 'corrector-api-'))
  repo = join(root, 'repo')
  mkdirSync(join(repo, 'demo'), { recursive: true })
  writeFileSync(join(repo, 'demo', 'Physik W45.pdf'), '%PDF-1.4 s')
  writeFileSync(join(repo, 'Blatt03.pdf'), '%PDF-1.4 a')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo })
  git('init', '-q')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  const config = await loadConfig(join(root, 'home'))
  testConfig = config
  server = await startServer({ config, port: 0, harness: 'fake', token: 'test-token', publishExec: fakeGh, httpFetch: fakeDeepseek })
})

afterAll(async () => {
  await server?.close()
})

describe('security', () => {
  it('rejects missing tokens, foreign origins and foreign hosts', async () => {
    expect((await fetch(`${server.url}/api/jobs`)).status).toBe(401)
    expect((await api('GET', '/api/jobs', undefined, { Origin: 'https://evil.example' })).status).toBe(403)
    // A DNS-rebinding page would send its own Host header (fetch cannot forge Host, node:http can).
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${server.url}/api/jobs`, { headers: { Authorization: 'Bearer test-token', Host: 'evil.example:80' } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(403)
    expect((await api('GET', '/api/jobs')).status).toBe(200)
  })

  it('refuses WebSocket connections without the token', async () => {
    const status = await new Promise<string>((resolve) => {
      const ws = new WebSocket(`${server.url.replace('http', 'ws')}/api/jobs/01J00000000000000000000000/events`)
      ws.addEventListener('open', () => resolve('open'))
      ws.addEventListener('error', () => resolve('error'))
    })
    expect(status).toBe('error')
  })
})

describe('local file uploads over HTTP', () => {
  it('creates a job from uploaded files and removes the snapshot when the job is deleted', async () => {
    const input = {
      reportLang: 'de',
      summaryLang: 'de',
      feedback: { mode: 'gui' },
    }
    const form = new FormData()
    form.append('input', JSON.stringify(input))
    form.append('submissionPaths', JSON.stringify(['answers/Physik W45.pdf', 'notes.txt']))
    form.append('assignment', new File(['%PDF-1.4 assignment'], 'Blatt 04.pdf', { type: 'application/pdf' }))
    form.append('submission', new File(['%PDF-1.4 submission'], 'submission.pdf', { type: 'application/pdf' }))
    form.append('submission', new File(['notes'], 'notes.txt', { type: 'text/plain' }))
    const res = await fetch(`${server.url}/api/jobs/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.token}` },
      body: form,
    })
    const text = await res.text()
    expect(res.status, text).toBe(201)
    const job = JSON.parse(text) as {
      id: string
      input: { repo: unknown; assignment: unknown; submission: unknown }
      snapshot: { worktreePath: string; files: { role: string; path: string; sha256: string }[] }
    }
    expect(job.input.repo).toEqual({ kind: 'upload' })
    expect(job.input.submission).toEqual({ dir: 'submission' })
    expect(job.input.assignment).toEqual({ path: 'assignment/Blatt 04.pdf' })
    expect(job.snapshot.files.map((file) => [file.role, file.path])).toEqual([
      ['submission', 'submission/answers/Physik W45.pdf'],
      ['submission', 'submission/notes.txt'],
      ['assignment', 'assignment/Blatt 04.pdf'],
    ])
    expect(job.snapshot.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true)
    expect(existsSync(join(job.snapshot.worktreePath, 'submission', 'answers', 'Physik W45.pdf'))).toBe(true)

    const badForm = new FormData()
    badForm.append('input', JSON.stringify(input))
    badForm.append('submissionPaths', JSON.stringify(['../outside.pdf']))
    badForm.append('assignment', new File(['task'], 'task.pdf'))
    badForm.append('submission', new File(['submission'], 'submission.pdf'))
    const bad = await fetch(`${server.url}/api/jobs/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.token}` },
      body: badForm,
    })
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('UPLOAD_INVALID')

    const snapshot = job.snapshot.worktreePath
    const deleted = await fetch(`${server.url}/api/jobs/${job.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${server.token}` },
    })
    expect(deleted.status).toBe(200)
    expect(existsSync(snapshot)).toBe(false)
  })

  it('reports and clears the local cache while keeping job results', async () => {
    const form = new FormData()
    form.append(
      'input',
      JSON.stringify({
        reportLang: 'en',
        summaryLang: 'en',
        feedback: { mode: 'gui' },
      }),
    )
    form.append('submissionPaths', JSON.stringify(['answer.pdf']))
    form.append('assignment', new File(['task'], 'task.pdf'))
    form.append('submission', new File(['answer'], 'answer.pdf'))
    const created = await fetch(`${server.url}/api/jobs/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.token}` },
      body: form,
    })
    expect(created.status).toBe(201)
    const job = (await created.json()) as { id: string; snapshot: { worktreePath: string } }
    const jobDir = join(testConfig.jobsRoot, job.id)
    mkdirSync(join(jobDir, 'pages'), { recursive: true })
    writeFileSync(join(jobDir, 'pages', 'p-001.png'), Buffer.alloc(1024, 1))
    writeFileSync(join(jobDir, 'report.json'), '{"kept":true}')

    const usage = await api<{ bytes: number; files: number; activeJobs: number }>('GET', '/api/cache')
    expect(usage.status).toBe(200)
    expect(usage.data.bytes).toBeGreaterThan(1024)
    expect(usage.data.activeJobs).toBe(0)

    const cleared = await api<{ freedBytes: number; freedFiles: number }>('POST', '/api/cache/clear')
    expect(cleared.status).toBe(200)
    expect(cleared.data.freedBytes).toBeGreaterThan(1024)
    expect(existsSync(job.snapshot.worktreePath)).toBe(false)
    expect(existsSync(join(jobDir, 'pages'))).toBe(false)
    expect(existsSync(join(jobDir, 'report.json'))).toBe(true)
    expect((await api<{ bytes: number }>('GET', '/api/cache')).data.bytes).toBe(0)

    expect((await api('DELETE', `/api/jobs/${job.id}`)).status).toBe(200)
  })
})

describe('job lifecycle over HTTP and WebSocket', () => {
  it('runs a job, bridges the approval, publishes and withdraws', async () => {
    const created = await api<{ id: string; status: string }>('POST', '/api/jobs', {
      repo: { kind: 'local', path: repo },
      submission: { path: 'demo/Physik W45.pdf' },
      assignment: { path: 'Blatt03.pdf' },
      reportLang: 'de',
      summaryLang: 'zh',
      feedback: { mode: 'gui' },
    })
    expect(created.status).toBe(201)
    const id = created.data.id

    const events: ServerEvent[] = []
    const ws = new WebSocket(`${server.url.replace('http', 'ws')}/api/jobs/${id}/events?token=test-token`)
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve())
      ws.addEventListener('error', () => reject(new Error('ws failed')))
    })
    const waitFor = (type: ServerEvent['type'], timeoutMs = 10_000) =>
      new Promise<ServerEvent>((resolve, reject) => {
        const found = events.find((e) => e.type === type)
        if (found) return resolve(found)
        const timer = setTimeout(() => reject(new Error(`no ${type} event`)), timeoutMs)
        ws.addEventListener('message', function onMessage() {
          const hit = events.find((e) => e.type === type)
          if (hit) {
            clearTimeout(timer)
            ws.removeEventListener('message', onMessage)
            resolve(hit)
          }
        })
      })
    ws.addEventListener('message', (m) => events.push(JSON.parse(String(m.data)) as ServerEvent))

    expect((await api('POST', `/api/jobs/${id}/run`)).status).toBe(202)
    const approval = await waitFor('approval.request')
    if (approval.type !== 'approval.request') throw new Error('unreachable')
    expect(approval.tool).toBe('bash')
    expect((await api<{ job: { status: string } }>('GET', `/api/jobs/${id}`)).data.job.status).toBe('awaiting-input')
    expect((await api('POST', `/api/jobs/${id}/approvals/${approval.requestId}`, { outcome: 'allowed-once' })).status).toBe(200)
    await waitFor('report.ready')
    await waitFor('finding.added')
    expect(events.some((e) => e.type === 'request.resolved')).toBe(true)
    const seqs = events.map((e) => e.seq)
    expect(seqs).toEqual(seqs.toSorted((a, b) => a - b))
    ws.close()

    // Reconnect with ?since replays only newer events.
    const lastSeq = events.at(-1)!.seq
    const replay: ServerEvent[] = []
    const ws2 = new WebSocket(`${server.url.replace('http', 'ws')}/api/jobs/${id}/events?token=test-token&since=${lastSeq - 2}`)
    ws2.addEventListener('message', (m) => replay.push(JSON.parse(String(m.data)) as ServerEvent))
    await new Promise((r) => setTimeout(r, 300))
    ws2.close()
    // The run may still be finishing, so events after lastSeq can follow; none before since+1.
    const replayed = replay.map((e) => e.seq)
    expect(replayed.slice(0, 2)).toEqual([lastSeq - 1, lastSeq])
    expect(replayed).toEqual(replayed.toSorted((a, b) => a - b))
    expect(new Set(replayed).size).toBe(replayed.length)

    const { data } = await api<{ report: Report; edited: boolean }>('GET', `/api/jobs/${id}/report`)
    expect(data.edited).toBe(false)
    const edited: Report = { ...data.report, findings: data.report.findings.map((f, i) => (i === 0 ? { ...f, title: 'Bearbeiteter Titel', status: 'edited' as const } : f)) }
    expect((await api('PATCH', `/api/jobs/${id}/report`, edited)).status).toBe(200)
    expect((await api<{ report: Report; edited: boolean }>('GET', `/api/jobs/${id}/report`)).data.edited).toBe(true)

    // Local repositories cannot be published to GitHub.
    expect((await api<{ error: { code: string } }>('POST', `/api/jobs/${id}/publish/plan`, { mode: 'issue', action: 'comment', issue: 9, editExisting: true })).data.error.code).toBe('NOT_GITHUB')

    const plan = await api<{ planHash: string; steps: unknown[]; bodyMarkdown: string }>('POST', `/api/jobs/${id}/publish/plan`, { mode: 'gui' })
    expect(plan.status).toBe(200)
    expect(plan.data.bodyMarkdown).toContain('Bearbeiteter Titel')
    expect((await api('POST', `/api/jobs/${id}/publish`, { planHash: 'wrong' })).status).toBe(409)
    const published = await api<{ mode: string; exportId?: string }[]>('POST', `/api/jobs/${id}/publish`, { planHash: plan.data.planHash })
    expect(published.status).toBe(200)
    expect(published.data[0]!.mode).toBe('gui')
    const afterSave = (await api<{ job: { status: string; publish: unknown[] } }>('GET', `/api/jobs/${id}`)).data.job
    expect(afterSave.publish).toHaveLength(1)
    // Only kept on this computer: 'saved', not 'published'.
    expect(afterSave.status).toBe('saved')

    // GUI mode keeps the rendered report in the job directory, readable through the API.
    const firstExport = published.data[0]!.exportId!
    expect(firstExport).toMatch(/^[0-9A-Z]{26}$/)
    const saved = await api<{ exportId: string; markdown: string }>('GET', `/api/jobs/${id}/exports/${firstExport}`)
    expect(saved.status).toBe(200)
    expect(saved.data.markdown).toBe(plan.data.bodyMarkdown)
    expect(existsSync(join(testConfig.jobsRoot, id, 'exports', `${firstExport}.md`))).toBe(true)
    expect((await api('GET', `/api/jobs/${id}/exports/not-an-id`)).status).toBe(400)
    expect((await api('GET', `/api/jobs/${id}/exports/${'0'.repeat(26)}`)).status).toBe(404)

    // Withdrawing a GUI record deletes its saved copy.
    const revertPlan = await api<{ planHash: string; steps: unknown[] }>('POST', `/api/jobs/${id}/publish/0/revert`, {})
    expect(revertPlan.data.steps).toEqual([])
    const reverted = await api<{ revertedAt?: string }>('POST', `/api/jobs/${id}/publish/0/revert`, { planHash: revertPlan.data.planHash })
    expect(reverted.data.revertedAt).toBeTruthy()
    expect((await api('GET', `/api/jobs/${id}/exports/${firstExport}`)).status).toBe(404)

    // Saved copies are deleted from the GUI: the record stays, marked withdrawn, and the job is back in review.
    const plan2 = await api<{ planHash: string }>('POST', `/api/jobs/${id}/publish/plan`, { mode: 'gui' })
    const second = (await api<{ exportId?: string }[]>('POST', `/api/jobs/${id}/publish`, { planHash: plan2.data.planHash })).data[0]!.exportId!
    expect(second).not.toBe(firstExport)
    expect((await api<{ job: { status: string } }>('GET', `/api/jobs/${id}`)).data.job.status).toBe('saved')

    // A saved job can be graded again (nothing left this computer): the new report waits
    // in review, and the saved copy stays.
    const rerunEvents: ServerEvent[] = []
    const ws3 = new WebSocket(`${server.url.replace('http', 'ws')}/api/jobs/${id}/events?token=test-token`)
    ws3.addEventListener('message', (m) => rerunEvents.push(JSON.parse(String(m.data)) as ServerEvent))
    await new Promise<void>((resolve, reject) => {
      ws3.addEventListener('open', () => resolve())
      ws3.addEventListener('error', () => reject(new Error('ws failed')))
    })
    expect((await api('POST', `/api/jobs/${id}/run`)).status).toBe(202)
    let again: ServerEvent | undefined
    for (let i = 0; i < 100 && !again; i++) {
      await new Promise((r) => setTimeout(r, 100))
      again = rerunEvents.find((e) => e.type === 'approval.request' && e.requestId !== approval.requestId)
    }
    if (again?.type !== 'approval.request') throw new Error('the re-run asked for no approval')
    expect((await api('POST', `/api/jobs/${id}/approvals/${again.requestId}`, { outcome: 'allowed-once' })).status).toBe(200)
    let rerun = { status: '', running: true }
    for (let i = 0; i < 100 && rerun.running; i++) {
      await new Promise((r) => setTimeout(r, 100))
      const { data: d } = await api<{ job: { status: string }; running: boolean }>('GET', `/api/jobs/${id}`)
      rerun = { status: d.job.status, running: d.running }
    }
    ws3.close()
    expect(rerun).toEqual({ status: 'review', running: false })
    expect((await api('GET', `/api/jobs/${id}/exports/${second}`)).status).toBe(200)

    const deleted =await api<{ exportId: string; revertedAt?: string }>('DELETE', `/api/jobs/${id}/exports/${second}`)
    expect(deleted.status).toBe(200)
    expect(deleted.data).toMatchObject({ exportId: second, revertedAt: expect.any(String) })
    expect((await api('GET', `/api/jobs/${id}/exports/${second}`)).status).toBe(404)
    const afterDelete = (await api<{ job: { status: string; publish: { revertedAt?: string }[] } }>('GET', `/api/jobs/${id}`)).data.job
    expect(afterDelete.status).toBe('review')
    expect(afterDelete.publish).toHaveLength(2)
    expect(afterDelete.publish.every((r) => r.revertedAt)).toBe(true)
    // Deleting again changes nothing; an unknown export is not found.
    expect((await api('DELETE', `/api/jobs/${id}/exports/${second}`)).status).toBe(200)
    expect((await api<{ error: { code: string } }>('DELETE', `/api/jobs/${id}/exports/${'0'.repeat(26)}`)).data.error.code).toBe('NOT_FOUND')

    const removed = await api<{ removed: string[] }>('DELETE', `/api/jobs/${id}`)
    expect(removed.status).toBe(200)
    expect((await api('GET', `/api/jobs/${id}`)).status).toBe(404)
    for (const path of removed.data.removed) expect(existsSync(path)).toBe(false)
  })

  it('cancels a running job', async () => {
    const { data: job } = await api<{ id: string }>('POST', '/api/jobs', {
      repo: { kind: 'local', path: repo },
      submission: { path: 'demo/Physik W45.pdf' },
      assignment: { path: 'Blatt03.pdf' },
      reportLang: 'en',
      summaryLang: 'en',
      feedback: { mode: 'gui' },
    })
    await api('POST', `/api/jobs/${job.id}/run`)
    await new Promise((r) => setTimeout(r, 50))
    expect((await api<{ ok: boolean }>('POST', `/api/jobs/${job.id}/cancel`)).data.ok).toBe(true)
    let status = ''
    for (let i = 0; i < 50 && status !== 'cancelled'; i++) {
      await new Promise((r) => setTimeout(r, 100))
      status = (await api<{ job: { status: string } }>('GET', `/api/jobs/${job.id}`)).data.job.status
    }
    expect(status).toBe('cancelled')
  })

  it('lists domain packs and browses a local repository', async () => {
    const packs = await api<{ id: string }[]>('GET', '/api/domain-packs')
    expect(packs.data.map((p) => p.id)).toEqual(['math', 'physics', 'programming', 'writing'])
    const tree = await api<{ entries: { name: string; type: string }[] }>('POST', '/api/local-tree', { path: repo, dir: '' })
    expect(tree.data.entries).toEqual([
      { name: 'demo', path: 'demo', type: 'dir' },
      { name: 'Blatt03.pdf', path: 'Blatt03.pdf', type: 'file' },
    ])
  })
})

describe('API key settings', () => {
  it('verifies and stores the key without ever returning it', async () => {
    const key = 'sk-test-0123456789abcd'
    expect((await api<{ deepseek: { set: boolean } }>('GET', '/api/secrets')).data.deepseek.set).toBe(Boolean(process.env.DEEPSEEK_API_KEY))

    const rejected = await api<{ error: { code: string } }>('PUT', '/api/secrets/deepseek', { apiKey: 'sk-rejected-key-000' })
    expect(rejected.status).toBe(400)
    expect(rejected.data.error.code).toBe('KEY_REJECTED')

    const saved = await fetch(`${server.url}/api/secrets/deepseek`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: key }),
    })
    const text = await saved.text()
    expect(saved.status).toBe(200)
    expect(text).not.toContain(key)
    expect(JSON.parse(text)).toMatchObject({ deepseek: { set: true, source: 'gui', last4: 'abcd' }, verification: { ok: true, models: ['deepseek-flash', 'deepseek-v4-pro'] } })
    expect(JSON.stringify((await api('GET', '/api/secrets')).data)).not.toContain(key)
    expect(JSON.stringify((await api('GET', '/api/config')).data)).not.toContain(key)
    expect(readFileSync(testConfig.secretsFile, 'utf8')).toContain(key)

    const { keyEnv } = await import('../src/harness/driver.ts')
    expect(await keyEnv(testConfig)).toEqual({ DEEPSEEK_API_KEY: key })

    expect((await api('PUT', '/api/secrets/deepseek', { apiKey: 'has space in it' })).status).toBe(400)
    const removed = await api<{ deepseek: { source: string | null } }>('DELETE', '/api/secrets/deepseek')
    expect(removed.data.deepseek.source).not.toBe('gui')
    expect(await keyEnv(testConfig)).toEqual({})
  })
})
