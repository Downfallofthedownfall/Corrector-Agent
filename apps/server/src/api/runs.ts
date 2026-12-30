/**
 * Background job runs: starts the harness driver, bridges approval and
 * question requests to the GUI, and cancels runs. One run per job.
 */
import { randomUUID } from 'node:crypto'
import type { ServerEventBody } from '@corrector/core'
import type { ServerConfig } from '../config.ts'
import type { ApprovalOutcome, DriverHooks, RunJobOptions, RunJobResult } from '../harness/driver.ts'
import type { JobStore } from '../jobs/store.ts'
import type { EventHub } from './events.ts'
import { JobWatcher } from './watcher.ts'

export type JobRunner = (
  deps: { config: ServerConfig; store: JobStore },
  jobId: string,
  hooks: DriverHooks,
  opts: RunJobOptions,
) => Promise<RunJobResult>

export interface QuestionAnswer {
  answers?: { id: string; selected: string[]; custom?: string }[]
  cancelled?: true
}

interface Pending {
  kind: 'approval' | 'question'
  event: ServerEventBody
  resolve: (value: unknown) => void
}

interface ActiveRun {
  controller: AbortController
  pending: Map<string, Pending>
  done: Promise<void>
}

export class RunManager {
  private readonly runs = new Map<string, ActiveRun>()
  private readonly deps: { config: ServerConfig; store: JobStore; hub: EventHub; runner: JobRunner }

  constructor(deps: { config: ServerConfig; store: JobStore; hub: EventHub; runner: JobRunner }) {
    this.deps = deps
  }

  isRunning(jobId: string): boolean {
    return this.runs.has(jobId)
  }

  hasActive(): boolean {
    return this.runs.size > 0
  }

  /** Open approval/question requests (sent again to a reconnecting GUI). */
  pending(jobId: string): ServerEventBody[] {
    return [...(this.runs.get(jobId)?.pending.values() ?? [])].map((p) => p.event)
  }

  start(jobId: string): void {
    if (this.runs.has(jobId)) throw new Error('the job is already running')
    const { store, hub, runner, config } = this.deps
    const controller = new AbortController()
    const pending = new Map<string, Pending>()
    const emit = (e: ServerEventBody) => void hub.emit(jobId, e).catch(() => undefined)

    const ask = async <T>(kind: Pending['kind'], build: (requestId: string) => ServerEventBody, fallback: T, signal?: AbortSignal): Promise<T> => {
      const requestId = randomUUID()
      const event = build(requestId)
      const answer = new Promise<T>((resolve) => {
        pending.set(requestId, { kind, event, resolve: resolve as (v: unknown) => void })
        const cancel = () => resolve(fallback)
        controller.signal.addEventListener('abort', cancel, { once: true })
        signal?.addEventListener('abort', cancel, { once: true })
      })
      try {
        // The status is informational: a failed write must not keep the request from the GUI
        // (or leave it registered forever).
        await store.setStatus(jobId, 'awaiting-input').catch(() => undefined)
        emit({ type: 'job.status', status: 'awaiting-input' })
        emit(event)
        return await answer
      } finally {
        pending.delete(requestId)
        emit({ type: 'request.resolved', requestId })
        if (!controller.signal.aborted && pending.size === 0) {
          await store.setStatus(jobId, 'running').catch(() => undefined)
          emit({ type: 'job.status', status: 'running' })
        }
      }
    }

    const hooks: DriverHooks = {
      onEvent: emit,
      onApproval: (request) =>
        ask<ApprovalOutcome>(
          'approval',
          (requestId) => ({ type: 'approval.request', requestId, tool: request.toolName, params: { callId: request.callId ?? null }, ...(request.reason ? { reason: request.reason } : {}) }),
          'cancelled',
        ),
      onQuestion: (request, signal) =>
        ask(
          'question',
          (requestId) => ({ type: 'question.request', requestId, questions: request.questions }),
          { cancelled: true as const },
          signal,
        ) as never,
    }

    const watcher = new JobWatcher(store.dir(jobId), jobId, emit)
    const done = (async () => {
      await watcher.start()
      try {
        await runner({ config, store }, jobId, hooks, { signal: controller.signal })
      } catch (error) {
        emit({ type: 'error', code: 'RUN_FAILED', message: error instanceof Error ? error.message : String(error) })
      } finally {
        await watcher.stop()
        this.runs.delete(jobId)
      }
    })()
    this.runs.set(jobId, { controller, pending, done })
  }

  cancel(jobId: string): boolean {
    const run = this.runs.get(jobId)
    if (!run) return false
    run.controller.abort()
    return true
  }

  answer(jobId: string, requestId: string, kind: Pending['kind'], value: unknown): boolean {
    const p = this.runs.get(jobId)?.pending.get(requestId)
    if (!p || p.kind !== kind) return false
    p.resolve(value)
    return true
  }

  /** Resolves when the current run (if any) has finished. */
  async settled(jobId: string): Promise<void> {
    await this.runs.get(jobId)?.done
  }
}
