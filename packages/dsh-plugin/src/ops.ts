import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import {
  type AssessmentFields,
  AssessmentFieldsSchema,
  type Assessment,
  capConfidence,
  type Completeness,
  type Finding,
  type FindingFields,
  FindingFieldsSchema,
  flattenTaskIds,
  type Job,
  leafTaskIds,
  nextId,
  type PriorComment,
  PriorCommentSchema,
  type StageId,
  type StageState,
  type Structure,
  StructureSchema,
  validateAssessment,
  validateFinding,
  type Verification,
  type VerifiedResult,
} from '@corrector/core'
import {
  type CourseProfile,
  type DomainPack,
  loadCourseProfile,
  loadDomainPack,
  requiredFormalCheckIds,
} from '@corrector/domain-packs'
import { z } from 'zod'
import { validateCodeEdits } from './code-edits.ts'
import { claimHoldsStrictly, parseNumber } from './compute.ts'
import type { Config } from './config.ts'
import { CorrectorToolError } from './errors.ts'
import { isPdfPath } from './extract.ts'
import { readingGuidance, submissionKind } from './submission.ts'
import type { JobWorkspace } from './store.ts'

const now = () => new Date().toISOString()

function validationError(problems: string[]): CorrectorToolError {
  return new CorrectorToolError(`validation failed:\n- ${problems.join('\n- ')}`, 'VALIDATION_FAILED')
}

/** Parse with zod and turn issues into a model-readable validation error. */
export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  throw validationError(parsed.error.issues.map((i) => `${what}${i.path.length ? `.${i.path.join('.')}` : ''}: ${i.message}`))
}

export interface JobContext {
  pack: DomainPack | undefined
  course: CourseProfile | undefined
}

/** Source extensions that identify a programming submission when no pack was chosen. */
const CODE_FILE = /\.(?:py|ipynb|js|mjs|cjs|ts|tsx|jsx|java|c|cc|cpp|h|hpp|rs|go|rb|r|jl|m|sh|cs|kt|swift|scala|pl|php)$/i

/**
 * With "auto" (no explicit pack and no course pack), a submission made of source files
 * is reviewed as programming. This is deliberately narrow: it never guesses between the
 * document packs, only recognises code.
 */
function inferredPackId(job: Job): string | undefined {
  const submission = job.snapshot.files.filter((f) => f.role === 'submission')
  return submission.some((f) => CODE_FILE.test(f.path)) ? 'programming' : undefined
}

export async function loadJobContext(cfg: Config, job: Job): Promise<JobContext> {
  const course = job.input.course && cfg.coursesDir ? await loadCourseProfile(job.input.course, cfg.coursesDir) : undefined
  const packId = job.input.domainPack ?? course?.domainPack ?? inferredPackId(job)
  const pack = packId ? await loadDomainPack(packId, { userDir: cfg.domainPacksDir }) : undefined
  return { pack, course }
}

// ---- stage 0 -------------------------------------------------------------------

export async function jobInfo(ws: JobWorkspace, cfg: Config, job: Job) {
  const { pack, course } = await loadJobContext(cfg, job)
  const structure = await ws.readStructure()
  const submissionFiles = job.snapshot.files.filter((f) => f.role === 'submission')
  const kind = submissionKind(submissionFiles, { allowSubmissionCode: pack?.manifest.allowSubmissionCode ?? false })
  return {
    jobId: job.id,
    reportLang: job.input.reportLang,
    summaryLang: job.input.summaryLang,
    feedbackMode: job.input.feedback.mode,
    vision: cfg.vision,
    ocr: cfg.ocr.adapter,
    submissionKind: kind,
    submissionReading: readingGuidance(kind, {
      deepseekOcr: cfg.ocr.adapter === 'deepseek',
      hasPdf: submissionFiles.some((f) => isPdfPath(f.path)),
    }),
    files: job.snapshot.files.map((f) => ({ role: f.role, path: f.path })),
    filesNote:
      'Input files are in a read-only input snapshot, not in your working directory (the job directory). ' +
      'Read text, code and notebooks with corrector_extract_text; render only PDFs and images with corrector_render_pages. List others with corrector_list_files.',
    worktree: job.snapshot.worktreePath,
    priorReview: job.snapshot.priorReview ? 'present' : 'absent',
    domainPack: pack
      ? {
          id: pack.manifest.id,
          reviewDimensions: pack.manifest.reviewDimensions,
          verification: pack.manifest.verification,
          allowSubmissionCode: pack.manifest.allowSubmissionCode,
          formalChecks: pack.manifest.formalChecks.map((c) => c.id),
          checklist: pack.checklist,
          commonErrors: pack.errors ?? '',
        }
      : null,
    course: course
      ? {
          headerFields: course.header.required,
          requiredItems: course.requiredItems.map((i) => ({ id: i.id, note: i.note ?? '' })),
        }
      : null,
    requiredFormalChecks: requiredFormalCheckIds(pack?.manifest, course),
    completeness: structure?.completeness ?? null,
    stages: job.stages.map((s) => ({ id: s.id, status: s.status })),
  }
}

function globToRegex(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'
        i += glob[i + 2] === '/' ? 2 : 1
      } else re += '[^/]*'
    } else if (ch === '?') re += '[^/]'
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`, 'i')
}

export async function listFiles(job: Job, glob?: string, limit = 2000): Promise<{ files: string[]; truncated: boolean }> {
  const root = job.snapshot.worktreePath
  const matcher = glob ? globToRegex(glob) : null
  const files: string[] = []
  let truncated = false
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile()) {
        const rel = relative(root, full).split(sep).join('/')
        if (matcher && !matcher.test(rel)) continue
        if (files.length >= limit) {
          truncated = true
          return
        }
        files.push(rel)
      }
    }
  }
  await walk(root)
  return { files: files.sort(), truncated }
}

// ---- stage 2 -------------------------------------------------------------------

export async function setStructure(ws: JobWorkspace, input: unknown) {
  const structure = parseOrThrow(StructureSchema, input, 'structure')
  const ids = flattenTaskIds(structure.assignment.tasks)
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i)
  if (dupes.length > 0) throw validationError([`duplicate task ids: ${[...new Set(dupes)].join(', ')}`])
  const known = new Set(ids)
  const unknown = [...Object.keys(structure.completeness), ...Object.keys(structure.locations)].filter((id) => !known.has(id))
  if (unknown.length > 0) throw validationError([`unknown task ids in completeness/locations: ${[...new Set(unknown)].join(', ')}`])
  for (const id of leafTaskIds(structure.assignment.tasks)) structure.completeness[id] ??= 'not-checked'
  return ws.withLock(async () => {
    await ws.writeStructure(structure)
    return { structure, notChecked: notChecked(structure) }
  })
}

export function notChecked(structure: Structure): string[] {
  return leafTaskIds(structure.assignment.tasks).filter((id) => (structure.completeness[id] ?? 'not-checked') === 'not-checked')
}

export async function updateCompleteness(ws: JobWorkspace, taskId: string, state: Completeness, note?: string) {
  return ws.withLock(async () => {
    const structure = await ws.readStructure()
    if (!structure) throw new CorrectorToolError('no structure yet: call corrector_set_structure first', 'NO_STRUCTURE')
    if (!flattenTaskIds(structure.assignment.tasks).includes(taskId)) {
      throw new CorrectorToolError(`taskId '${taskId}' is not in the structure`, 'UNKNOWN_ID')
    }
    structure.completeness[taskId] = state
    if (note) {
      const id = `completeness:${taskId}`
      structure.formalChecks = structure.formalChecks.filter((c) => c.id !== id)
      if (state !== 'answered') structure.formalChecks.push({ id, passed: false, note })
    }
    await ws.writeStructure(structure)
    return { completeness: structure.completeness, notChecked: notChecked(structure) }
  })
}

/** Record or replace formal check results (header, placeholders, …). */
export async function setFormalChecks(ws: JobWorkspace, checks: Structure['formalChecks']) {
  return ws.withLock(async () => {
    const structure = await ws.readStructure()
    if (!structure) throw new CorrectorToolError('no structure yet: call corrector_set_structure first', 'NO_STRUCTURE')
    const byId = new Map(structure.formalChecks.map((c) => [c.id, c]))
    for (const check of checks) byId.set(check.id, check)
    structure.formalChecks = [...byId.values()]
    await ws.writeStructure(structure)
    return structure.formalChecks
  })
}

// ---- findings ------------------------------------------------------------------

async function findingContext(ws: JobWorkspace, job: Job) {
  const structure = await ws.readStructure()
  return {
    taskIds: structure ? new Set(flattenTaskIds(structure.assignment.tasks)) : null,
    verificationIds: new Set((await ws.readVerifications()).map((v) => v.id)),
    reportLang: job.input.reportLang,
  }
}

/** Findings located on OCR-only pages cannot be more than medium confidence. */
async function capForOcr(ws: JobWorkspace, f: FindingFields): Promise<{ fields: FindingFields; capped: boolean }> {
  const ocr = await ws.readOcrPages()
  const onOcr = f.locations.some((l) => l.page !== undefined && ocr.has(`${l.file}:${l.page}`))
  if (!onOcr || f.confidence !== 'high') return { fields: f, capped: false }
  return { fields: { ...f, confidence: capConfidence(f.confidence, 'medium') }, capped: true }
}

/** Models sometimes send "" (or the string "null") for a global finding; treat both as null. */
const NO_TASK = new Set(['', 'null', 'none', 'undefined', 'n/a'])

function normalizeTaskId(input: unknown): unknown {
  if (input && typeof input === 'object') {
    const taskId = (input as { taskId?: unknown }).taskId
    if (typeof taskId === 'string' && NO_TASK.has(taskId.trim().toLowerCase())) return { ...input, taskId: null }
  }
  return input
}

export async function addFinding(ws: JobWorkspace, job: Job, input: unknown, origin: Finding['origin'] = 'agent', cfg?: Config) {
  const parsed = parseOrThrow(FindingFieldsSchema, normalizeTaskId(input), 'finding')
  return ws.withLock(async () => {
    // Code edits need the domain pack and the actual file contents; validate them before the
    // finding exists, so the model can correct line numbers/cells in the same call.
    const { pack } = cfg ? await loadJobContext(cfg, job) : { pack: undefined }
    const checked = await validateCodeEdits(ws, job, pack, parsed)
    if (checked.errors.length > 0) throw validationError(checked.errors)
    const { fields, capped } = await capForOcr(ws, checked.fields)
    const result = validateFinding(fields, await findingContext(ws, job))
    if (result.errors.length > 0) throw validationError(result.errors)
    const existing = await ws.readFindings()
    const finding: Finding = { version: 1, id: nextId('finding', existing.map((f) => f.id)), ...fields, status: 'proposed', origin }
    await ws.appendFinding(finding)
    const warnings = [...result.warnings, ...checked.warnings]
    if (capped) warnings.push('confidence capped at medium: the location is on an OCR-only page')
    return { id: finding.id, warnings }
  })
}

const FindingPatchSchema = FindingFieldsSchema.partial()

export async function updateFinding(ws: JobWorkspace, job: Job, id: string, patch: unknown, cfg?: Config) {
  const parsedPatch = parseOrThrow(FindingPatchSchema, normalizeTaskId(patch), 'patch')
  return ws.withLock(async () => {
    const current = (await ws.readFindings()).find((f) => f.id === id)
    if (!current) throw new CorrectorToolError(`unknown finding '${id}'`, 'UNKNOWN_ID')
    const { version: _v, id: _id, status: _s, origin: _o, ...fields } = current
    const merged = parseOrThrow(FindingFieldsSchema, { ...fields, ...parsedPatch }, 'finding')
    const { pack } = cfg ? await loadJobContext(cfg, job) : { pack: undefined }
    const checked = await validateCodeEdits(ws, job, pack, merged)
    if (checked.errors.length > 0) throw validationError(checked.errors)
    const { fields: capped } = await capForOcr(ws, checked.fields)
    const result = validateFinding(capped, await findingContext(ws, job))
    if (result.errors.length > 0) throw validationError(result.errors)
    const updated: Finding = { ...current, ...capped }
    await ws.appendFinding(updated)
    return { finding: updated, warnings: [...result.warnings, ...checked.warnings] }
  })
}

// ---- prior review ----------------------------------------------------------------

export function getPriorReview(job: Job) {
  const prior = job.snapshot.priorReview
  if (!prior) return { present: false as const }
  return { present: true as const, fetchedAt: prior.fetchedAt, body: prior.body, comments: prior.comments }
}

const PriorCommentInputSchema = PriorCommentSchema.omit({ id: true })

export async function setPriorComments(ws: JobWorkspace, job: Job, input: unknown) {
  if (!job.snapshot.priorReview) throw new CorrectorToolError('this job has no prior review', 'VALIDATION_FAILED')
  const comments = parseOrThrow(z.array(PriorCommentInputSchema).min(1), input, 'comments')
  return ws.withLock(async () => {
    const assessed = (await ws.readAssessments()).length
    if (assessed > 0) {
      throw new CorrectorToolError('assessments already exist; prior comments can no longer be replaced', 'VALIDATION_FAILED')
    }
    const withIds: PriorComment[] = comments.map((c, i) => ({ id: `p-${String(i + 1).padStart(2, '0')}`, ...c }))
    await ws.writePriorComments(withIds)
    return withIds
  })
}

export async function addAssessment(ws: JobWorkspace, job: Job, input: unknown) {
  const fields: AssessmentFields = parseOrThrow(AssessmentFieldsSchema, input, 'assessment')
  return ws.withLock(async () => {
    const prior = await ws.readPriorComments()
    const result = validateAssessment(fields, {
      priorComments: new Map(prior.map((p) => [p.id, p])),
      verificationIds: new Set((await ws.readVerifications()).map((v) => v.id)),
      reportLang: job.input.reportLang,
    })
    if (result.errors.length > 0) throw validationError(result.errors)
    const existing = await ws.readAssessments()
    // One assessment per prior comment: re-assessing replaces the previous one.
    const previous = existing.find((a) => a.priorCommentId === fields.priorCommentId)
    const assessment: Assessment = {
      version: 1,
      id: previous?.id ?? nextId('assessment', existing.map((a) => a.id)),
      ...fields,
      status: 'proposed',
    }
    await ws.appendAssessment(assessment)
    return { id: assessment.id, warnings: result.warnings }
  })
}

// ---- verified results & stages ------------------------------------------------------

/**
 * Why a "verified correct" entry is not backed by its verification, or null when it is.
 * With `requireClaims` (numeric domain packs) every entry needs a clean verification run and at
 * least one claim that holds under the default tolerance; a looser custom tolerance does not count.
 */
export function verifiedSupportProblem(input: VerifiedResult, verifications: readonly Verification[], requireClaims: boolean): string | null {
  const labels = input.claims ?? []
  if (!input.verificationId) {
    if (labels.length > 0) return 'claims need a verificationId'
    return requireClaims
      ? 'a verified result needs a verificationId and the labels of the corrector_compute claims that confirm it'
      : null
  }
  const v = verifications.find((x) => x.id === input.verificationId)
  if (!v) return `unknown verification '${input.verificationId}'`
  if (v.exitCode !== 0 || v.timedOut) {
    return `verification ${v.id} did not run cleanly (exit ${v.exitCode}${v.timedOut ? ', timed out' : ''})`
  }
  if (requireClaims && labels.length === 0) {
    const available = (v.claims ?? []).map((c) => c.label)
    return (
      `name the claims of ${v.id} that confirm this result (claims: [...]). ` +
      (available.length
        ? `Available: ${available.join(', ')}.`
        : `${v.id} has no claims: rerun corrector_compute with claims whose expected values are the submission's values.`)
    )
  }
  for (const label of labels) {
    const claim = v.claims?.find((c) => c.label === label)
    if (!claim) return `verification ${v.id} has no claim '${label}'`
    if (!claimHoldsStrictly(claim)) {
      return (
        `claim '${label}' does not confirm the submission's value (expected ${claim.expected}, computed ${claim.actual || '(missing)'}). ` +
        'Record a finding (e.g. wrong value or rounding) instead of a verified result.'
      )
    }
  }
  return null
}

/** Numbers written in a statement, e.g. '4{,}50\\cdot10^8' or '2.92e8'. */
function numbersIn(text: string): number[] {
  const re = /[-+−]?\d+(?:(?:[.,]|\{,\})\d+)?(?:\s*(?:\\cdot|\\times|·|×)\s*10\^\{?[-+−]?\d+\}?|e[-+]?\d+)?/g
  return [...text.matchAll(re)].map((m) => parseNumber(m[0])).filter((n): n is number => n !== null)
}

/** Soft check: the statement should show the values the claims confirmed. */
function verifiedStatementWarnings(input: VerifiedResult, verifications: readonly Verification[]): string[] {
  const v = verifications.find((x) => x.id === input.verificationId)
  if (!v) return []
  const shown = numbersIn(input.statement)
  const warnings: string[] = []
  for (const label of input.claims ?? []) {
    const claim = v.claims?.find((c) => c.label === label)
    const expected = claim ? parseNumber(claim.expected) : null
    if (expected === null) continue
    if (!shown.some((n) => Math.abs(n - expected) <= 1e-9 * Math.max(1, Math.abs(expected)))) {
      warnings.push(`the statement does not show the confirmed value ${claim!.expected} of '${label}'`)
    }
  }
  return warnings
}

export async function addVerified(ws: JobWorkspace, input: VerifiedResult, opts: { requireClaims?: boolean } = {}) {
  return ws.withLock(async () => {
    const structure = await ws.readStructure()
    if (!structure) throw new CorrectorToolError('no structure yet: call corrector_set_structure first', 'NO_STRUCTURE')
    if (!flattenTaskIds(structure.assignment.tasks).includes(input.taskId)) {
      throw new CorrectorToolError(`taskId '${input.taskId}' is not in the structure`, 'UNKNOWN_ID')
    }
    const verifications = await ws.readVerifications()
    const problem = verifiedSupportProblem(input, verifications, opts.requireClaims ?? false)
    if (problem) {
      throw new CorrectorToolError(problem, problem.startsWith('unknown verification') ? 'UNKNOWN_ID' : 'VALIDATION_FAILED')
    }
    await ws.appendVerified(input)
    return { ok: true as const, warnings: verifiedStatementWarnings(input, verifications) }
  })
}

export async function setStage(ws: JobWorkspace, stage: StageId, status: StageState['status'], note?: string) {
  return ws.withJobFileLock(async () => {
    const job = await ws.readJob()
    const stages = job.stages.map((s): StageState => {
      if (s.id !== stage) return s
      const next: StageState = { ...s, status }
      if (status === 'running') next.startedAt = s.startedAt ?? now()
      if (status === 'done' || status === 'failed' || status === 'skipped') next.endedAt = now()
      if (note !== undefined) next.note = note
      return next
    })
    await ws.writeJob({ ...job, stages })
    return { ok: true as const }
  })
}
