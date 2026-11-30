/**
 * Publishing on behalf of the GUI (docs/06): plan → human confirmation with
 * planHash → execute. The plan is regenerated at confirmation time and must
 * hash to the confirmed value, so stale or altered plans are refused.
 */
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type FeedbackTarget,
  FeedbackTargetSchema,
  type Job,
  type PublishPlan,
  PublishPlanSchema,
  type PublishRecord,
  statusFromRecords,
} from '@corrector/core'
import { defaultExec, type Exec, executePlan, planPublish, planRevert, PublishError, type PublishContext } from '@corrector/feedback'
import type { ServerConfig } from '../config.ts'
import type { JobStore } from '../jobs/store.ts'
import type { RepoCache } from '../repos/cache.ts'
import type { EventHub } from './events.ts'

interface SavedPlan {
  target: FeedbackTarget
  plan: PublishPlan
}

export class PublishService {
  private readonly deps: { config: ServerConfig; store: JobStore; repos: RepoCache; hub: EventHub; exec?: Exec }
  private readonly busy = new Set<string>()

  constructor(deps: { config: ServerConfig; store: JobStore; repos: RepoCache; hub: EventHub; exec?: Exec }) {
    this.deps = deps
  }

  private async context(job: Job, target?: FeedbackTarget): Promise<PublishContext> {
    const { config, repos } = this.deps
    let repoDir: string | undefined
    if (job.input.repo.kind === 'github') {
      const dir = repos.cloneDir(job.input.repo.owner, job.input.repo.repo)
      if (target?.mode === 'pr' && !target.prNumber) repoDir = await repos.ensureClone(job.input.repo.owner, job.input.repo.repo)
      else if (existsSync(dir)) repoDir = dir
    }
    return { job, exec: this.deps.exec ?? defaultExec(), gh: config.binaries.gh, git: config.binaries.git, repoDir }
  }

  private async report(jobId: string) {
    const report = await this.deps.store.report(jobId)
    if (!report) throw new PublishError('the job has no report yet', 'NOT_FOUND')
    return report
  }

  private planFile(jobId: string, name: string): string {
    return join(this.deps.store.dir(jobId), name)
  }

  private async load(jobId: string, name: string): Promise<SavedPlan> {
    const file = this.planFile(jobId, name)
    if (!existsSync(file)) throw new PublishError('no plan to confirm: create the plan first', 'PLAN_MISMATCH')
    const raw = JSON.parse(await readFile(file, 'utf8')) as { target: unknown; plan: unknown }
    return { target: FeedbackTargetSchema.parse(raw.target), plan: PublishPlanSchema.parse(raw.plan) }
  }

  async plan(jobId: string, targetInput: unknown): Promise<PublishPlan> {
    const target = FeedbackTargetSchema.parse(targetInput)
    const job = await this.deps.store.get(jobId)
    const plan = await planPublish(await this.report(jobId), target, await this.context(job, target))
    await writeFile(this.planFile(jobId, 'publish-plan.json'), JSON.stringify({ target, plan }, null, 2))
    return plan
  }

  async publish(jobId: string, planHash: string): Promise<PublishRecord[]> {
    if (this.busy.has(jobId)) throw new PublishError('a publish or withdrawal for this job is already running', 'STEP_FAILED')
    this.busy.add(jobId)
    const { store, hub } = this.deps
    try {
      const saved = await this.load(jobId, 'publish-plan.json')
      let job = await store.get(jobId)
      const ctx = await this.context(job, saved.target)
      // Re-plan against the current report and GitHub state: the hash must still match.
      const fresh = await planPublish(await this.report(jobId), saved.target, ctx)
      if (fresh.planHash !== planHash || saved.plan.planHash !== planHash) {
        await writeFile(this.planFile(jobId, 'publish-plan.json'), JSON.stringify({ target: saved.target, plan: fresh }, null, 2))
        throw new PublishError('the plan is out of date; review the refreshed plan and confirm again', 'PLAN_MISMATCH')
      }
      job = await store.update(jobId, (j) => ({ ...j, status: 'publishing', input: { ...j.input, feedback: saved.target } }))
      void hub.emit(jobId, { type: 'job.status', status: 'publishing' })
      let records: PublishRecord[] = []
      try {
        records = await executePlan(fresh, planHash, ctx, {
          onProgress: (step, total, description) => void hub.emit(jobId, { type: 'publish.progress', step, total, description }),
        })
        if (fresh.mode === 'gui') {
          // GUI mode keeps the rendered report on this computer, viewable and deletable in the GUI.
          const exportId = await store.saveExport(jobId, fresh.bodyMarkdown)
          records = records.map((r) => (r.mode === 'gui' ? { ...r, exportId } : r))
        }
      } catch (error) {
        const partial = error instanceof PublishError ? error.records : []
        // Earlier records and the steps that succeeded stay live: the status follows them.
        const failed = await store.update(jobId, (j) => {
          const publish = [...j.publish, ...partial]
          return { ...j, status: statusFromRecords(publish), publish }
        })
        void hub.emit(jobId, { type: 'job.status', status: failed.status })
        if (partial.length > 0) void hub.emit(jobId, { type: 'publish.done', records: partial })
        throw error
      }
      // GUI-only saves are 'saved', not 'published': nothing left this computer.
      const done = await store.update(jobId, (j) => {
        const publish = [...j.publish, ...records]
        return { ...j, status: statusFromRecords(publish), publish }
      })
      void hub.emit(jobId, { type: 'job.status', status: done.status })
      void hub.emit(jobId, { type: 'publish.done', records })
      return records
    } finally {
      this.busy.delete(jobId)
    }
  }

  async revertPlan(jobId: string, index: number): Promise<PublishPlan> {
    const job = await this.deps.store.get(jobId)
    const record = job.publish[index]
    if (!record) throw new PublishError(`no publish record ${index}`, 'NOT_FOUND')
    const plan = await planRevert(record, await this.context(job))
    await writeFile(this.planFile(jobId, `revert-plan-${index}.json`), JSON.stringify({ target: job.input.feedback, plan }, null, 2))
    return plan
  }

  async revert(jobId: string, index: number, planHash: string): Promise<PublishRecord> {
    // One publish or withdrawal per job at a time: a double click must not run the plan twice.
    if (this.busy.has(jobId)) throw new PublishError('a publish or withdrawal for this job is already running', 'STEP_FAILED')
    this.busy.add(jobId)
    try {
      return await this.revertLocked(jobId, index, planHash)
    } finally {
      this.busy.delete(jobId)
    }
  }

  private async revertLocked(jobId: string, index: number, planHash: string): Promise<PublishRecord> {
    const saved = await this.load(jobId, `revert-plan-${index}.json`)
    const job = await this.deps.store.get(jobId)
    const record = job.publish[index]
    if (!record) throw new PublishError(`no publish record ${index}`, 'NOT_FOUND')
    const ctx = await this.context(job)
    const fresh = await planRevert(record, ctx)
    if (fresh.planHash !== planHash || saved.plan.planHash !== planHash) {
      throw new PublishError('the withdrawal plan is out of date; confirm again', 'PLAN_MISMATCH')
    }
    await executePlan(fresh, planHash, ctx)
    if (record.exportId) await this.deps.store.removeExport(jobId, record.exportId)
    return this.markWithdrawn(jobId, index)
  }

  /**
   * Delete a GUI export kept on this computer: the file goes, the record stays in the
   * history marked as withdrawn (records are addressed by index, so none is removed).
   */
  async deleteExport(jobId: string, exportId: string): Promise<PublishRecord> {
    if (this.busy.has(jobId)) throw new PublishError('a publish or withdrawal for this job is already running', 'STEP_FAILED')
    this.busy.add(jobId)
    try {
      const job = await this.deps.store.get(jobId)
      const index = job.publish.findIndex((r) => r.mode === 'gui' && r.exportId === exportId)
      if (index < 0) throw new PublishError(`no export ${exportId}`, 'NOT_FOUND')
      await this.deps.store.removeExport(jobId, exportId)
      if (job.publish[index]!.revertedAt) return job.publish[index]!
      return await this.markWithdrawn(jobId, index)
    } finally {
      this.busy.delete(jobId)
    }
  }

  /** Mark a record withdrawn; the status follows the records still live (saved, published or review). */
  private async markWithdrawn(jobId: string, index: number): Promise<PublishRecord> {
    const revertedAt = new Date().toISOString()
    const updated = await this.deps.store.update(jobId, (j) => {
      const publish = j.publish.map((r, i) => (i === index ? { ...r, revertedAt } : r))
      return { ...j, publish, status: statusFromRecords(publish) }
    })
    void this.deps.hub.emit(jobId, { type: 'job.status', status: updated.status })
    return updated.publish[index]!
  }
}
