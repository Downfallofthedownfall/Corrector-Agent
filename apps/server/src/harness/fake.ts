/**
 * Scripted stand-in for the dsh runtime, used by the GUI end-to-end tests and
 * for trying the GUI without a model (CORRECTOR_FAKE_HARNESS=1). It writes the
 * same job files the real plugin writes and asks for one tool approval.
 */
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type Finding,
  type Job,
  type Report,
  ReportSchema,
  renderReportMarkdown,
  renderSummaryMarkdown,
  type ServerEventBody,
  type Structure,
} from '@corrector/core'
import type { ServerConfig } from '../config.ts'
import type { JobStore } from '../jobs/store.ts'
import type { DriverHooks, RunJobOptions, RunJobResult } from './driver.ts'

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(new Error('cancelled'))
    }, { once: true })
  })

function finding(job: Job, n: number, patch: Partial<Finding>): Finding {
  return {
    version: 1,
    id: `f-${String(n).padStart(3, '0')}`,
    taskId: '1a',
    severity: 'error',
    category: 'result',
    confidence: 'high',
    locations: [{ file: 'submission', page: 1, bbox: [0.1, 0.3, 0.6, 0.08] }],
    title: job.input.reportLang === 'de' ? 'Ergebnis falsch' : job.input.reportLang === 'zh' ? '结果错误' : 'Wrong result',
    detail: 'Demo: $F = 4{,}2\\,\\mathrm{N}$ statt $0{,}42\\,\\mathrm{N}$.',
    evidence: '$$F = m a = 0{,}6 \\cdot 7 = 4{,}2$$',
    fix: '$F = 4{,}2\\,\\mathrm{N}$',
    verificationIds: [],
    status: 'proposed',
    origin: 'agent',
    ...patch,
  }
}

export async function runFakeJob(
  deps: { config: ServerConfig; store: JobStore },
  jobId: string,
  hooks: DriverHooks = {},
  opts: RunJobOptions = {},
): Promise<RunJobResult> {
  const { store } = deps
  const emit = (e: ServerEventBody) => hooks.onEvent?.(e)
  const dir = store.dir(jobId)
  let job = await store.setStatus(jobId, 'running')
  emit({ type: 'job.status', status: 'running' })
  const stage = async (id: Job['stages'][number]['id'], status: 'running' | 'done') =>
    store.update(jobId, (j) => ({
      ...j,
      stages: j.stages.map((s) => (s.id === id ? { ...s, status, ...(status === 'running' ? { startedAt: new Date().toISOString() } : { endedAt: new Date().toISOString() }) } : s)),
    }))
  try {
    emit({ type: 'tool.call', callId: 'c1', name: 'corrector_job_info', argsPreview: `{"jobId":"${jobId}"}` })
    emit({ type: 'agent.text.delta', text: 'Reading the submission…' })
    await stage('extract', 'running')
    await pause(150, opts.signal)
    emit({ type: 'tool.result', callId: 'c1', name: 'corrector_job_info', ok: true, preview: 'ok', durationMs: 150 })
    await stage('extract', 'done')

    await stage('structure', 'running')
    const structure: Structure = {
      version: 1,
      assignment: {
        label: 'Blatt 03',
        dueAt: '2026-11-14T10:00',
        tasks: [
          { id: '1', kind: 'task', required: true, children: [{ id: '1a', kind: 'task', required: true, numeric: true }, { id: '1b', kind: 'task', required: true }] },
          { id: '2', kind: 'task', required: true },
        ],
      },
      locations: { '1a': [{ file: 'submission', page: 1 }] },
      completeness: { '1a': 'answered', '1b': 'answered', '2': 'partial' },
      formalChecks: [{ id: 'placeholders', passed: true }],
    }
    await writeFile(join(dir, 'structure.json'), JSON.stringify(structure, null, 2))
    await stage('structure', 'done')

    const outcome = hooks.onApproval
      ? await hooks.onApproval({ sessionId: 'fake-session', toolName: 'bash', callId: 'c2', reason: 'Run python3 -I verification/v-001.py' })
      : 'rejected'
    emit({ type: 'agent.text.delta', text: ` Approval: ${outcome}.` })

    await stage('review', 'running')
    const findings = [
      finding(job, 1, {}),
      finding(job, 2, {
        taskId: '2',
        severity: 'notation',
        category: 'notation',
        confidence: 'medium',
        title: job.input.reportLang === 'de' ? 'Skalarprodukt als Vektor' : 'Dot product written as a vector',
        detail: '$\\vec F \\cdot \\vec s$',
        evidence: undefined,
        fix: undefined,
        locations: [{ file: 'submission', page: 2 }],
      }),
    ]
    for (const f of findings) {
      await appendFile(join(dir, 'findings.jsonl'), `${JSON.stringify(f)}\n`)
      await pause(100, opts.signal)
    }
    await stage('review', 'done')

    await stage('compose', 'running')
    job = await store.get(jobId)
    const report: Report = ReportSchema.parse({
      version: 1,
      jobId,
      lang: job.input.reportLang,
      header: { submissionPath: job.snapshot.files.find((f) => f.role === 'submission')?.path ?? 'submission.pdf', assignmentLabel: 'Blatt 03', dueAt: '2026-11-14T10:00' },
      formal: [],
      priorComments: [],
      assessments: [],
      findings,
      verified: [{ taskId: '1b', statement: '1b: $v = 3\\,\\mathrm{m/s}$' }],
      summary: { lang: job.input.summaryLang, markdown: 'Demo run without a model: one content error in 1a, one notation issue in 2.' },
      taskOrder: ['1', '1a', '1b', '2'],
    })
    await writeFile(join(dir, 'report.json'), JSON.stringify(report, null, 2))
    await writeFile(join(dir, `report.${report.lang}.md`), renderReportMarkdown(report, { mode: job.input.feedback.mode, options: job.input.options }))
    await writeFile(join(dir, `summary.${report.summary.lang}.md`), renderSummaryMarkdown(report))
    await stage('compose', 'done')
    await store.setStatus(jobId, 'review')
    emit({ type: 'agent.turn.done', finishReason: 'stop' })
    emit({ type: 'job.status', status: 'review' })
    emit({ type: 'report.ready', reportPath: 'report.json' })
    return { finished: true, sessionId: 'fake-session', turns: 1, finalResponse: 'done' }
  } catch (error) {
    if (opts.signal?.aborted) {
      await store.setStatus(jobId, 'cancelled')
      emit({ type: 'job.status', status: 'cancelled' })
      return { finished: false, sessionId: 'fake-session', turns: 0, finalResponse: '' }
    }
    await store.setStatus(jobId, 'failed', { code: 'HARNESS_ERROR', message: (error as Error).message })
    emit({ type: 'job.status', status: 'failed' })
    throw error
  }
}
