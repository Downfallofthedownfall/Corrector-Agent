import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EXPORT_ID, type Job, JobSchema, type JobStatus, type Report, ReportSchema, statusFromRecords } from '@corrector/core'
import { withFileLock } from '@corrector/runner'
import { ulid } from 'ulid'

const JOB_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/

/** Statuses owned by a live process (a run or a publish in progress). */
const ACTIVE_STATUSES: ReadonlySet<JobStatus> = new Set(['queued', 'running', 'awaiting-input', 'publishing'])

/** Pid of the process that set an active status; lets a restarted server tell live jobs from orphans. */
const OWNER_FILE = 'owner.pid'

/** Lock shared with the dsh plugin, which rewrites job.json to record stages. */
export const JOB_LOCK_FILE = 'job.json.lock'

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Job Store: one directory per job under jobsRoot, `job.json` is the record. */
export class JobStore {
  readonly root: string

  constructor(root: string) {
    this.root = root
  }

  newId(): string {
    return ulid()
  }

  dir(id: string): string {
    if (!JOB_ID.test(id)) throw new Error(`invalid job id '${id}'`)
    return join(this.root, id)
  }

  async save(job: Job): Promise<void> {
    const dir = this.dir(job.id)
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'job.json')
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(tmp, `${JSON.stringify(JobSchema.parse(job), null, 2)}\n`, 'utf8')
    await rename(tmp, file)
    if (ACTIVE_STATUSES.has(job.status)) await writeFile(join(dir, OWNER_FILE), `${process.pid}\n`, 'utf8')
    else await rm(join(dir, OWNER_FILE), { force: true })
  }

  async get(id: string): Promise<Job> {
    const file = join(this.dir(id), 'job.json')
    if (!existsSync(file)) throw new Error(`job ${id} not found`)
    return JobSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  }

  async list(): Promise<Job[]> {
    if (!existsSync(this.root)) return []
    const ids = (await readdir(this.root)).filter((n) => JOB_ID.test(n)).sort().reverse()
    const jobs: Job[] = []
    for (const id of ids) {
      try {
        jobs.push(await this.get(id))
      } catch {
        // Skip unreadable job directories.
      }
    }
    return jobs
  }

  /** Re-read, change, write — so plugin updates to stages are not lost. */
  async update(id: string, change: (job: Job) => Job): Promise<Job> {
    const dir = this.dir(id)
    if (!existsSync(join(dir, 'job.json'))) throw new Error(`job ${id} not found`)
    // Serializes with other updates in this process and with the plugin's stage writes.
    return withFileLock(join(dir, JOB_LOCK_FILE), async () => {
      const next = change(await this.get(id))
      await this.save(next)
      return next
    })
  }

  /** Set the status; the error is kept only for 'failed'. */
  setStatus(id: string, status: JobStatus, error?: Job['error']): Promise<Job> {
    return this.update(id, (job) => {
      const { error: _previous, ...rest } = job
      return { ...rest, status, ...(error ? { error } : status === 'failed' && job.error ? { error: job.error } : {}) }
    })
  }

  /**
   * The report file in effect: the GUI-edited version, unless the agent wrote a newer
   * report.json since (a re-run), which then supersedes the older edits.
   */
  async reportFile(id: string): Promise<{ file: string; edited: boolean } | null> {
    const dir = this.dir(id)
    const edited = join(dir, 'report.edited.json')
    const original = join(dir, 'report.json')
    const mtime = (file: string) => stat(file).then((s) => s.mtimeMs, () => null)
    const [editedAt, originalAt] = await Promise.all([mtime(edited), mtime(original)])
    if (editedAt !== null && (originalAt === null || editedAt >= originalAt)) return { file: edited, edited: true }
    if (originalAt !== null) return { file: original, edited: false }
    return null
  }

  async report(id: string): Promise<Report | null> {
    const current = await this.reportFile(id)
    return current ? ReportSchema.parse(JSON.parse(await readFile(current.file, 'utf8'))) : null
  }

  /**
   * Jobs left running, awaiting input or publishing by a process that is gone (a killed
   * server, a closed desktop app) can never finish: mark runs failed and set publishes
   * back to the status their earlier records give (usually review), so they can be
   * started again. Returns the ids that were reset.
   */
  async recoverInterrupted(): Promise<string[]> {
    const reset: string[] = []
    for (const job of await this.list()) {
      if (!ACTIVE_STATUSES.has(job.status)) continue
      const owner = Number((await readFile(join(this.dir(job.id), OWNER_FILE), 'utf8').catch(() => '')).trim())
      if (Number.isInteger(owner) && owner > 0 && processAlive(owner)) continue
      const at = new Date().toISOString()
      await this.update(job.id, (j) => {
        if (j.status === 'publishing') {
          // Records are only added once a publish finishes: the earlier ones decide.
          const { error: _e, ...rest } = j
          return { ...rest, status: statusFromRecords(j.publish) }
        }
        return {
          ...j,
          status: 'failed',
          error: { code: 'INTERRUPTED', message: 'the Corrector server stopped while the job was running; start it again to continue' },
          stages: j.stages.map((s) => (s.status === 'running' ? { ...s, status: 'failed' as const, endedAt: at, note: 'interrupted' } : s)),
        }
      })
      reset.push(job.id)
    }
    return reset
  }

  /**
   * Bring `saved` and `published` jobs in line with their live records: a job only an
   * earlier version exported in GUI mode (no copy kept) was marked published and could
   * never leave that state. `review` is left alone: after a re-run it waits for the new
   * report whatever is still saved. Returns the ids that changed.
   */
  async settleStatuses(): Promise<string[]> {
    const changed: string[] = []
    for (const job of await this.list()) {
      if (job.status !== 'saved' && job.status !== 'published') continue
      if (statusFromRecords(job.publish) === job.status) continue
      await this.update(job.id, (j) => (j.status === 'saved' || j.status === 'published' ? { ...j, status: statusFromRecords(j.publish) } : j))
      changed.push(job.id)
    }
    return changed
  }

  /** A GUI export: the rendered report kept in the job directory (docs/06 mode 1). */
  exportFile(id: string, exportId: string): string {
    if (!EXPORT_ID.test(exportId)) throw new Error(`invalid export id '${exportId}'`)
    return join(this.dir(id), 'exports', `${exportId}.md`)
  }

  /** Keep a rendered report in the job directory; returns its export id. */
  async saveExport(id: string, markdown: string): Promise<string> {
    const exportId = ulid()
    const file = this.exportFile(id, exportId)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, markdown, 'utf8')
    return exportId
  }

  async readExport(id: string, exportId: string): Promise<string | null> {
    const file = this.exportFile(id, exportId)
    return existsSync(file) ? readFile(file, 'utf8') : null
  }

  async removeExport(id: string, exportId: string): Promise<void> {
    await rm(this.exportFile(id, exportId), { force: true })
  }

  async remove(id: string): Promise<void> {
    await rm(this.dir(id), { recursive: true, force: true })
  }
}
