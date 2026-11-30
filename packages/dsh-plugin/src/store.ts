import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  type Assessment,
  AssessmentSchema,
  type Finding,
  FindingSchema,
  type Job,
  JobSchema,
  type PriorComment,
  PriorCommentSchema,
  type Structure,
  StructureSchema,
  type Verification,
  VerificationSchema,
  type VerifiedResult,
  VerifiedResultSchema,
} from '@corrector/core'
import { withFileLock } from '@corrector/runner'
import { z } from 'zod'
import { CorrectorToolError } from './errors.ts'

const JOB_ID = /^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$/

/** True when `child` is `parent` or inside it (both absolute, normalized). */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`))
}

const locks = new Map<string, Promise<unknown>>()

/**
 * File-backed state of one job: `jobsRoot/<jobId>/`. The directory is the
 * single source of truth; the server watches it to emit GUI events.
 */
export class JobWorkspace {
  readonly dir: string
  readonly jobsRoot: string
  readonly jobId: string

  private constructor(jobsRoot: string, jobId: string) {
    this.jobsRoot = jobsRoot
    this.jobId = jobId
    this.dir = join(jobsRoot, jobId)
  }

  static open(jobsRoot: string, jobId: string): JobWorkspace {
    if (!JOB_ID.test(jobId)) throw new CorrectorToolError(`invalid jobId '${jobId}'`, 'JOB_ID_INVALID')
    const ws = new JobWorkspace(resolve(jobsRoot), jobId)
    if (!existsSync(join(ws.dir, 'job.json'))) {
      throw new CorrectorToolError(`job '${jobId}' not found`, 'JOB_NOT_FOUND')
    }
    return ws
  }

  /** Path inside the job directory. */
  path(...segments: string[]): string {
    const target = resolve(this.dir, ...segments)
    if (!isInside(this.dir, target)) throw new CorrectorToolError('path escapes the job directory', 'PATH_OUTSIDE_WORKTREE')
    return target
  }

  /** Job-relative path with forward slashes, for model-facing output. */
  rel(absolute: string): string {
    return relative(this.dir, absolute).split(sep).join('/')
  }

  /** Serialize writers of this job (tools may run concurrently). */
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(this.dir) ?? Promise.resolve()
    const next = previous.then(fn, fn)
    const settled = next.then(
      () => undefined,
      () => undefined,
    )
    locks.set(this.dir, settled)
    try {
      return await next
    } finally {
      if (locks.get(this.dir) === settled) locks.delete(this.dir)
    }
  }

  /**
   * Serialize a read-modify-write of job.json with the server, which updates the same file
   * from its own process (status, publish records). Same lock file as the server's JobStore.
   */
  withJobFileLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.withLock(() => withFileLock(this.path('job.json.lock'), fn))
  }

  // ---- generic JSON helpers -------------------------------------------------

  private async readJson<T>(name: string, schema: z.ZodType<T>): Promise<T | null> {
    const file = this.path(name)
    if (!existsSync(file)) return null
    const parsed = schema.safeParse(JSON.parse(await readFile(file, 'utf8')))
    if (!parsed.success) throw new CorrectorToolError(`${name} is corrupt: ${parsed.error.message}`, 'JOB_CORRUPT')
    return parsed.data
  }

  async writeJson(name: string, value: unknown): Promise<void> {
    const file = this.path(name)
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(tmp, file)
  }

  async writeText(name: string, text: string): Promise<void> {
    const file = this.path(name)
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, file)
  }

  private async readJsonl<T>(name: string, schema: z.ZodType<T>): Promise<T[]> {
    const file = this.path(name)
    if (!existsSync(file)) return []
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim())
    return lines.map((line, i) => {
      const parsed = schema.safeParse(JSON.parse(line))
      if (!parsed.success) throw new CorrectorToolError(`${name}:${i + 1} is corrupt`, 'JOB_CORRUPT')
      return parsed.data
    })
  }

  private async appendJsonl(name: string, value: unknown): Promise<void> {
    const file = this.path(name)
    await mkdir(dirname(file), { recursive: true })
    await appendFile(file, `${JSON.stringify(value)}\n`, 'utf8')
  }

  /** Append-only log folded by id: the last record of an id wins. */
  private static fold<T extends { id: string }>(records: T[]): T[] {
    const byId = new Map<string, T>()
    for (const r of records) byId.set(r.id, r)
    return [...byId.values()]
  }

  // ---- job -----------------------------------------------------------------

  async readJob(): Promise<Job> {
    const job = await this.readJson('job.json', JobSchema)
    if (!job) throw new CorrectorToolError(`job '${this.jobId}' not found`, 'JOB_NOT_FOUND')
    return job
  }

  async writeJob(job: Job): Promise<void> {
    await this.writeJson('job.json', JobSchema.parse(job))
  }

  async assertRunning(): Promise<Job> {
    const job = await this.readJob()
    if (job.status !== 'running') {
      throw new CorrectorToolError(`job '${this.jobId}' is '${job.status}', not 'running'`, 'JOB_NOT_RUNNING')
    }
    return job
  }

  /** Resolve a worktree-relative path, refusing anything outside the snapshot worktree. */
  async resolveInWorktree(job: Job, path: string): Promise<string> {
    const root = await realpath(job.snapshot.worktreePath)
    const target = resolve(root, path)
    if (!isInside(root, target)) {
      throw new CorrectorToolError(`'${path}' is outside the repository worktree`, 'PATH_OUTSIDE_WORKTREE')
    }
    if (!existsSync(target)) throw new CorrectorToolError(`'${path}' does not exist in the worktree`, 'FILE_NOT_FOUND')
    const real = await realpath(target)
    if (!isInside(root, real)) {
      throw new CorrectorToolError(`'${path}' links outside the repository worktree`, 'PATH_OUTSIDE_WORKTREE')
    }
    return real
  }

  // ---- structure -----------------------------------------------------------

  readStructure(): Promise<Structure | null> {
    return this.readJson('structure.json', StructureSchema)
  }

  writeStructure(structure: Structure): Promise<void> {
    return this.writeJson('structure.json', StructureSchema.parse(structure))
  }

  // ---- findings / assessments / verified -----------------------------------

  async readFindings(): Promise<Finding[]> {
    return JobWorkspace.fold(await this.readJsonl('findings.jsonl', FindingSchema))
  }

  appendFinding(finding: Finding): Promise<void> {
    return this.appendJsonl('findings.jsonl', FindingSchema.parse(finding))
  }

  async readAssessments(): Promise<Assessment[]> {
    return JobWorkspace.fold(await this.readJsonl('assessments.jsonl', AssessmentSchema))
  }

  appendAssessment(assessment: Assessment): Promise<void> {
    return this.appendJsonl('assessments.jsonl', AssessmentSchema.parse(assessment))
  }

  readVerified(): Promise<VerifiedResult[]> {
    return this.readJsonl('verified.jsonl', VerifiedResultSchema)
  }

  appendVerified(result: VerifiedResult): Promise<void> {
    return this.appendJsonl('verified.jsonl', VerifiedResultSchema.parse(result))
  }

  async readPriorComments(): Promise<PriorComment[]> {
    return (await this.readJson('prior.json', z.array(PriorCommentSchema))) ?? []
  }

  writePriorComments(comments: PriorComment[]): Promise<void> {
    return this.writeJson('prior.json', z.array(PriorCommentSchema).parse(comments))
  }

  // ---- verifications -------------------------------------------------------

  async readVerifications(): Promise<Verification[]> {
    const dir = this.path('verification')
    if (!existsSync(dir)) return []
    const names = (await readdir(dir)).filter((n) => /^v-\d+\.json$/.test(n)).sort()
    const out: Verification[] = []
    for (const name of names) {
      const v = await this.readJson(`verification/${name}`, VerificationSchema)
      if (v) out.push(v)
    }
    return out
  }

  writeVerification(v: Verification): Promise<void> {
    return this.writeJson(`verification/${v.id}.json`, VerificationSchema.parse(v))
  }

  // ---- OCR bookkeeping -------------------------------------------------------

  async readOcrPages(): Promise<Set<string>> {
    return new Set((await this.readJson('ocr-pages.json', z.array(z.string()))) ?? [])
  }

  async markOcrPages(keys: string[]): Promise<void> {
    const current = await this.readOcrPages()
    for (const key of keys) current.add(key)
    await this.writeJson('ocr-pages.json', [...current].sort())
  }

  // ---- logs ------------------------------------------------------------------

  logTool(entry: Record<string, unknown>): Promise<void> {
    return this.appendJsonl('logs/tools.jsonl', { at: new Date().toISOString(), ...entry })
  }
}
