/**
 * runJob with DeepSeekHarness replaced by a stub: checks the job lifecycle,
 * approval bridging, queued-image turns and failure handling without a model.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initialStages, type Job, JobInputSchema } from '@corrector/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type RunInput = string | { type: string; text?: string; data?: string }[]
const calls: { inputs: RunInput[]; options: Record<string, unknown> | undefined; closed: boolean; approvals: unknown[] } = {
  inputs: [],
  options: undefined,
  closed: false,
  approvals: [],
}
let behaviour: (input: RunInput, turn: number, cwd: string) => Promise<void> = async () => {}

vi.mock('@deepseek-ai/dsh-sdk-client', () => {
  class FakeSession {
    id = 'session-fake'
    cwd = ''
    private readonly opts: Record<string, unknown>
    constructor(opts: Record<string, unknown>) {
      this.opts = opts
    }
    async setWorkingDirectory(path: string) {
      this.cwd = path
      return path
    }
    async run(input: RunInput) {
      calls.inputs.push(input)
      await behaviour(input, calls.inputs.length, this.cwd || String(this.opts.cwd))
      return { sessionId: this.id, finalResponse: `turn ${calls.inputs.length}`, finishReason: 'stop', events: [], notifications: [] }
    }
  }
  class DeepSeekHarness {
    private handler: ((method: string, params: Record<string, unknown>) => Promise<unknown>) | undefined
    readonly client = {
      start: () => undefined,
      onRequest: (h: (method: string, params: Record<string, unknown>) => Promise<unknown>) => {
        this.handler = h
      },
    }
    private readonly opts: Record<string, unknown>
    constructor(opts: Record<string, unknown>) {
      this.opts = opts
      calls.options = opts
    }
    async start() {
      calls.approvals.push(await this.handler?.('approval/request', { sessionId: 's', toolName: 'bash', reason: 'Run bash' }))
    }
    session() {
      return new FakeSession(this.opts)
    }
    async resumeSession() {
      return new FakeSession(this.opts)
    }
    async close() {
      calls.closed = true
    }
  }
  return { DeepSeekHarness }
})

const { runJob, notificationToEvents } = await import('../src/harness/driver.ts')
const { JobStore } = await import('../src/jobs/store.ts')
const { loadConfig } = await import('../src/config.ts')

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'corrector-driver-'))
  const config = await loadConfig(home)
  const store = new JobStore(config.jobsRoot)
  const job: Job = {
    version: 1,
    id: store.newId(),
    createdAt: new Date().toISOString(),
    status: 'draft',
    input: JobInputSchema.parse({
      repo: { kind: 'local', path: home },
      submission: { path: 'a.pdf' },
      assignment: { path: 'b.pdf' },
      reportLang: 'de',
      summaryLang: 'en',
      feedback: { mode: 'gui' },
    }),
    snapshot: { commitSha: 'local', worktreePath: home, files: [] },
    stages: initialStages(),
    publish: [],
  }
  await store.save(job)
  return { config, store, job }
}

beforeEach(() => {
  calls.inputs = []
  calls.options = undefined
  calls.closed = false
  calls.approvals = []
})

describe('runJob', () => {
  it('runs the kickoff, bridges approvals and moves the job to review', async () => {
    const { config, store, job } = await setup()
    behaviour = async (_input, _turn, cwd) => writeFileSync(join(cwd, 'report.json'), '{}')
    const events: string[] = []
    const result = await runJob({ config, store }, job.id, {
      onEvent: (e) => events.push(e.type),
      onApproval: async () => 'allowed-once',
    })
    expect(result).toMatchObject({ finished: true, turns: 1, sessionId: 'session-fake' })
    expect(String(calls.inputs[0])).toContain(`Grade job ${job.id}.`)
    expect(calls.options).toMatchObject({ profile: 'sdk', approvalRequests: true, cwd: store.dir(job.id), model: 'deepseek-flash' })
    expect((calls.options!.patches as string[])[0]).toMatch(/corrector\.cordis\.yml$/)
    expect(calls.approvals).toEqual([{ outcome: 'allowed-once' }])
    expect(calls.closed).toBe(true)
    const saved = await store.get(job.id)
    expect(saved.status).toBe('review')
    expect(saved.dsh).toEqual({ sessionId: 'session-fake', provider: 'deepseek-official', model: 'deepseek-flash' })
    expect(events).toEqual(['job.status', 'job.status', 'report.ready'])
  })

  it('rejects approvals by default (fail closed)', async () => {
    const { config, store, job } = await setup()
    behaviour = async (_i, _t, cwd) => writeFileSync(join(cwd, 'report.json'), '{}')
    await runJob({ config, store }, job.id)
    expect(calls.approvals).toEqual([{ outcome: 'rejected' }])
  })

  it('sends queued page images in the next turn', async () => {
    const { config, store, job } = await setup()
    behaviour = async (_input, turn, cwd) => {
      if (turn === 1) {
        writeFileSync(join(cwd, 'p-001.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
        writeFileSync(join(cwd, 'pending-images.json'), JSON.stringify([{ file: 'p-001.png', label: 'page 1' }]))
      } else writeFileSync(join(cwd, 'report.json'), '{}')
    }
    const result = await runJob({ config, store }, job.id)
    expect(result.turns).toBe(2)
    const second = calls.inputs[1] as { type: string; text?: string; data?: string; mimeType?: string }[]
    expect(second[0]).toMatchObject({ type: 'text' })
    expect(second[1]).toMatchObject({ type: 'image', mimeType: 'image/png', data: 'iVBORw==' })
  })

  it('marks the job failed when the agent never finalizes', async () => {
    const { config, store, job } = await setup()
    behaviour = async () => {}
    const result = await runJob({ config, store }, job.id, {}, { maxExtraTurns: 1 })
    expect(result.finished).toBe(false)
    expect(calls.inputs).toHaveLength(2)
    expect((await store.get(job.id)).error?.code).toBe('NOT_FINALIZED')
  })

  it('records harness errors and closes the runtime', async () => {
    const { config, store, job } = await setup()
    behaviour = async () => {
      throw new Error('transport closed')
    }
    await expect(runJob({ config, store }, job.id)).rejects.toThrow('transport closed')
    const saved = await store.get(job.id)
    expect(saved.status).toBe('failed')
    expect(saved.error).toEqual({ code: 'HARNESS_ERROR', message: 'transport closed' })
    expect(calls.closed).toBe(true)
  })

  it('refuses to start a running job', async () => {
    const { config, store, job } = await setup()
    await store.setStatus(job.id, 'running')
    await expect(runJob({ config, store }, job.id)).rejects.toThrow(/cannot be started/)
  })
})

describe('notificationToEvents', () => {
  const notification = (type: string, data: Record<string, unknown>) =>
    ({ method: 'session.event', params: { event: { type, data } } }) as never

  it('reports each model step, so a long think is visible before any tool call', () => {
    const started = new Map<string, number>()
    expect(notificationToEvents(notification('step/start', { turn: 1, step: 6 }), started)).toEqual([{ type: 'agent.step', step: 6 }])
  })

  it('still maps tool calls and their results', () => {
    const started = new Map<string, number>()
    expect(notificationToEvents(notification('tool/call', { callId: 'c1', name: 'corrector_crop', arguments: '{}' }), started)).toEqual([
      { type: 'tool.call', callId: 'c1', name: 'corrector_crop', argsPreview: '{}' },
    ])
    const result = { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] }
    expect(notificationToEvents(notification('tool/result', { message: result }), started)).toMatchObject([
      { type: 'tool.result', callId: 'c1', ok: true, preview: 'ok' },
    ])
  })
})
