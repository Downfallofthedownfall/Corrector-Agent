/** Stage 0 (intake): fetch, pin, hash inputs, capture the prior review — docs/02 "阶段 0". */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import {
  type AssignmentResolution,
  initialStages,
  type Job,
  type JobInput,
  type JobInputDraft,
  JobInputSchema,
  type PriorReviewSnapshot,
  resolveAssignmentCandidates,
  type SnapshotFile,
} from '@corrector/core'
import { loadCourseProfile } from '@corrector/domain-packs'
import { type RunLogger, runChecked } from '@corrector/runner'
import { z } from 'zod'
import type { ServerConfig } from './config.ts'
import type { JobStore } from './jobs/store.ts'
import type { RepoCache, ResolvedRepo } from './repos/cache.ts'

export interface IntakeDeps {
  config: ServerConfig
  store: JobStore
  repos: RepoCache
  logger?: RunLogger
}

export class IntakeError extends Error {
  readonly code: string
  readonly detail: unknown
  constructor(message: string, code: string, detail?: unknown) {
    super(message)
    this.name = 'IntakeError'
    this.code = code
    this.detail = detail
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

const sha256Bytes = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** Uploads are plain files from the browser: no absolute paths, traversal or Windows-invalid names. */
const INVALID_SEGMENT = /[<>:"|?*]/
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const MAX_UPLOAD_FILES = 200
const hasControl = (text: string): boolean => [...text].some((char) => char.codePointAt(0)! < 0x20)

function safeUploadPath(raw: string): string {
  if (typeof raw !== 'string') throw new IntakeError('invalid upload path', 'UPLOAD_INVALID')
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.length > 240 || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new IntakeError(`unsafe upload path '${raw}'`, 'UPLOAD_INVALID')
  }
  const parts = normalized.split('/')
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part === '.git' ||
        part === 'node_modules' ||
        INVALID_SEGMENT.test(part) ||
        hasControl(part) ||
        /[. ]$/.test(part) ||
        RESERVED_NAME.test(part),
    )
  ) {
    throw new IntakeError(`unsafe upload path '${raw}'`, 'UPLOAD_INVALID')
  }
  return parts.join('/')
}

function safeUploadName(raw: string): string {
  return safeUploadPath(raw).split('/').pop()!
}

export interface UploadFile {
  /** Relative path for a submission file; a file name for the assignment. */
  path: string
  /** Bytes, or the browser File/Blob (read one file at a time while writing the snapshot). */
  data: Uint8Array | Blob
}

export interface UploadPayload {
  submission: UploadFile[]
  assignment: UploadFile
}

const uploadData = async (data: Uint8Array | Blob): Promise<Uint8Array> =>
  data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer())

async function filesUnder(root: string, dir: string, limit = 500): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string) => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = join(d, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile() && out.length < limit) out.push(relative(root, full).split(sep).join('/'))
    }
  }
  await walk(join(root, dir))
  return out.sort()
}

const GhIssueSchema = z.object({
  body: z.string().nullable().transform((v) => v ?? ''),
  comments: z.array(
    z.object({
      id: z.string().optional(),
      url: z.string().optional(),
      author: z.object({ login: z.string() }).nullable().optional(),
      body: z.string(),
    }),
  ),
})

/** Read-only fetch of the prior review (issue body + comments). */
export async function fetchPriorReview(deps: IntakeDeps, input: JobInput): Promise<PriorReviewSnapshot | undefined> {
  const prior = input.priorReview
  if (!prior) return undefined
  const fetchedAt = new Date().toISOString()
  if (prior.kind === 'text') return { fetchedAt, body: prior.body, comments: [] }
  if (input.repo.kind !== 'github') throw new IntakeError('a prior review issue needs a GitHub repository', 'PRIOR_REVIEW_UNAVAILABLE')
  const [bin, ...pre] = deps.config.binaries.gh
  const r = await runChecked({
    argv: [bin!, ...pre, 'issue', 'view', String(prior.number), '-R', `${input.repo.owner}/${input.repo.repo}`, '--json', 'body,comments'],
    timeoutMs: 60_000,
    logger: deps.logger,
  })
  const issue = GhIssueSchema.parse(JSON.parse(r.stdout))
  return {
    fetchedAt,
    body: issue.body,
    comments: issue.comments.map((c, i) => ({
      id: c.id ?? c.url?.split('#issuecomment-')[1] ?? String(i + 1),
      author: c.author?.login ?? 'unknown',
      body: c.body,
    })),
  }
}

/** Candidate assignment files from the course path rules; the user must confirm. */
export async function resolveAssignment(
  deps: IntakeDeps,
  args: { gitDir: string; commitSha: string; submissionPath: string; course: string },
): Promise<AssignmentResolution> {
  const course = await loadCourseProfile(args.course, deps.config.coursesDir)
  if (!course.paths) throw new IntakeError(`course '${args.course}' has no path rules`, 'NO_PATH_RULES')
  const files = await deps.repos.listFiles(args.gitDir, args.commitSha)
  return resolveAssignmentCandidates(args.submissionPath, course.paths, files)
}

/** Create a job: snapshot the repository and inputs, then store it as `draft`. */
export async function intake(deps: IntakeDeps, draft: JobInputDraft): Promise<Job> {
  const input = JobInputSchema.parse(draft)
  if (input.repo.kind === 'upload') {
    throw new IntakeError('uploaded files must be sent to the upload endpoint', 'UPLOAD_REQUIRED')
  }
  if (!input.assignment) {
    throw new IntakeError('no assignment selected: choose one (see resolve-assignment)', 'ASSIGNMENT_REQUIRED')
  }
  const id = deps.store.newId()
  const assignment = input.assignment
  const repo = await deps.repos.snapshot(input.repo, id)
  try {
    return await snapshotJob(deps, { ...input, assignment }, id, repo)
  } catch (error) {
    // No job refers to the worktree yet: remove it, or every failed intake leaves a checkout behind.
    if (repo.commitSha !== 'local') await deps.repos.removeWorktree(repo.gitDir, repo.worktreePath).catch(() => undefined)
    throw error
  }
}

/**
 * Create a job from files uploaded in the browser. They are written to a private
 * snapshot outside the job directory (so the agent cannot edit its inputs), hashed,
 * and then follow the same read-only path as repository worktrees.
 */
export async function intakeUpload(deps: IntakeDeps, draft: JobInputDraft, uploads: UploadPayload): Promise<Job> {
  if (uploads.submission.length === 0) throw new IntakeError('no submission files uploaded', 'UPLOAD_EMPTY')
  if (uploads.submission.length > MAX_UPLOAD_FILES) {
    throw new IntakeError(`at most ${MAX_UPLOAD_FILES} submission files can be uploaded`, 'UPLOAD_TOO_MANY')
  }
  if (!uploads.assignment) throw new IntakeError('no assignment file uploaded', 'UPLOAD_EMPTY')

  const seen = new Set<string>()
  const submission = uploads.submission
    .map((file) => ({ ...file, path: safeUploadPath(file.path) }))
    .sort((a, b) => a.path.localeCompare(b.path))
  for (const file of submission) {
    if (seen.has(file.path)) throw new IntakeError(`duplicate upload path '${file.path}'`, 'UPLOAD_DUPLICATE')
    seen.add(file.path)
  }
  const assignmentName = safeUploadName(uploads.assignment.path)
  const parsed = JobInputSchema.parse({
    ...draft,
    repo: { kind: 'upload' },
    submission: { dir: 'submission' },
    assignment: { path: `assignment/${assignmentName}` },
  })
  const input: JobInput & { assignment: NonNullable<JobInput['assignment']> } = {
    ...parsed,
    assignment: { path: `assignment/${assignmentName}` },
  }
  const id = deps.store.newId()
  const root = join(deps.config.reposRoot, '_uploads', id)
  try {
    const priorReview = await fetchPriorReview(deps, input)
    const files: SnapshotFile[] = []
    for (const file of submission) {
      const data = await uploadData(file.data)
      const absolute = join(root, 'submission', ...file.path.split('/'))
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, data)
      files.push({ role: 'submission', path: `submission/${file.path}`, sha256: sha256Bytes(data) })
    }
    const assignmentData = await uploadData(uploads.assignment.data)
    const assignmentFile = join(root, 'assignment', assignmentName)
    await mkdir(dirname(assignmentFile), { recursive: true })
    await writeFile(assignmentFile, assignmentData)
    files.push({ role: 'assignment', path: `assignment/${assignmentName}`, sha256: sha256Bytes(assignmentData) })

    const now = new Date().toISOString()
    const stages = initialStages().map((s) => (s.id === 'intake' ? { ...s, status: 'done' as const, startedAt: now, endedAt: now } : s))
    const job: Job = {
      version: 1,
      id,
      createdAt: now,
      status: 'draft',
      input,
      snapshot: {
        commitSha: 'upload',
        worktreePath: root,
        files,
        ...(priorReview ? { priorReview } : {}),
      },
      stages,
      publish: [],
    }
    await deps.store.save(job)
    return job
  } catch (error) {
    // No job was stored: the uploaded files have no owner and must not be left behind.
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

async function snapshotJob(
  deps: IntakeDeps,
  input: JobInput & { assignment: NonNullable<JobInput['assignment']> },
  id: string,
  repo: ResolvedRepo,
): Promise<Job> {
  const files: SnapshotFile[] = []
  const add = async (role: SnapshotFile['role'], path: string) => {
    const absolute = join(repo.worktreePath, path)
    const info = await stat(absolute).catch(() => null)
    if (!info?.isFile()) throw new IntakeError(`${role} '${path}' not found at ${repo.commitSha.slice(0, 7)}`, 'FILE_NOT_FOUND')
    files.push({ role, path: path.replace(/\\/g, '/'), sha256: await sha256File(absolute) })
  }
  if ('dir' in input.submission) {
    const paths = await filesUnder(repo.worktreePath, input.submission.dir)
    if (paths.length === 0) throw new IntakeError(`submission directory '${input.submission.dir}' is empty`, 'FILE_NOT_FOUND')
    for (const p of paths) await add('submission', p)
  } else await add('submission', input.submission.path)
  await add('assignment', input.assignment.path)
  for (const ref of input.references ?? []) await add('reference', ref.path)

  const priorReview = await fetchPriorReview(deps, input)
  const now = new Date().toISOString()
  const stages = initialStages().map((s) => (s.id === 'intake' ? { ...s, status: 'done' as const, startedAt: now, endedAt: now } : s))
  const job: Job = {
    version: 1,
    id,
    createdAt: now,
    status: 'draft',
    input,
    snapshot: {
      commitSha: repo.commitSha,
      worktreePath: repo.worktreePath,
      files,
      ...(priorReview ? { priorReview } : {}),
    },
    stages,
    publish: [],
  }
  await deps.store.save(job)
  return job
}
