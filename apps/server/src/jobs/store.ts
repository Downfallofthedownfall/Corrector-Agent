import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Job, JobSchema, type JobStatus, type Report, ReportSchema } from '@corrector/core'
import { ulid } from 'ulid'

const JOB_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/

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
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(JobSchema.parse(job), null, 2)}\n`, 'utf8')
    await rename(tmp, file)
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
    const next = change(await this.get(id))
    await this.save(next)
    return next
  }

  /** Set the status; the error is kept only for 'failed'. */
  setStatus(id: string, status: JobStatus, error?: Job['error']): Promise<Job> {
    return this.update(id, (job) => {
      const { error: _previous, ...rest } = job
      return { ...rest, status, ...(error ? { error } : status === 'failed' && job.error ? { error: job.error } : {}) }
    })
  }

  /** The report, preferring the GUI-edited version. */
  async report(id: string): Promise<Report | null> {
    for (const name of ['report.edited.json', 'report.json']) {
      const file = join(this.dir(id), name)
      if (existsSync(file)) return ReportSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    }
    return null
  }

  async remove(id: string): Promise<void> {
    await rm(this.dir(id), { recursive: true, force: true })
  }
}
