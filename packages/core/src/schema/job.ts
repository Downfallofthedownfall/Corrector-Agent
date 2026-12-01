import { z } from 'zod'
import {
  ConfidenceSchema,
  FileRefSchema,
  FeedbackModeSchema,
  IsoDateTimeSchema,
  LangSchema,
  RepoRefSchema,
} from './base.ts'

export const FeedbackTargetSchema = z.union([
  z.object({ mode: z.literal('gui') }),
  z.object({
    mode: z.literal('issue'),
    action: z.literal('comment'),
    issue: z.number().int().positive(),
    editExisting: z.boolean(),
  }),
  z.object({
    mode: z.literal('issue'),
    action: z.literal('create'),
    title: z.string().min(1),
    assignees: z.array(z.string()).optional(),
    labels: z.array(z.string()).optional(),
  }),
  z.object({
    mode: z.literal('pr'),
    base: z.string().optional(),
    branch: z.string().optional(),
    draft: z.boolean(),
    /** Default: reviews/<submission-stem>.<lang>.md */
    reportPath: z.string().optional(),
    /** Only effective for text submissions. */
    inlineComments: z.boolean(),
    /** Existing PR to review inline (3b). Omitted: open a new review PR (3a). */
    prNumber: z.number().int().positive().optional(),
  }),
])
export type FeedbackTarget = z.infer<typeof FeedbackTargetSchema>

export const JobOptionsSchema = z.object({
  mentionUsers: z.boolean().default(false),
  footer: z.union([z.boolean(), z.string()]).default(true),
  minConfidenceToPublish: ConfidenceSchema.default('medium'),
  includeTypos: z.boolean().default(true),
})
export type JobOptions = z.infer<typeof JobOptionsSchema>

export const DEFAULT_JOB_OPTIONS: JobOptions = JobOptionsSchema.parse({})

export const SubmissionRefSchema = z.union([FileRefSchema, z.object({ dir: z.string().min(1) })])
export type SubmissionRef = z.infer<typeof SubmissionRefSchema>

export const PriorReviewRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('issue'), number: z.number().int().positive() }),
  z.object({ kind: z.literal('text'), body: z.string() }),
])
export type PriorReviewRef = z.infer<typeof PriorReviewRefSchema>

export const JobInputSchema = z.object({
  repo: RepoRefSchema,
  submission: SubmissionRefSchema,
  /** May be inferred by path rules; the inference must be confirmed by the user. */
  assignment: FileRefSchema.optional(),
  priorReview: PriorReviewRefSchema.optional(),
  references: z.array(FileRefSchema).optional(),
  /** 'physics' | 'math' | 'programming' | 'writing' | custom */
  domainPack: z.string().optional(),
  /** Course Profile id. */
  course: z.string().optional(),
  reportLang: LangSchema,
  summaryLang: LangSchema,
  feedback: FeedbackTargetSchema,
  options: JobOptionsSchema.default(DEFAULT_JOB_OPTIONS),
})
export type JobInput = z.infer<typeof JobInputSchema>
/** JobInput as accepted from callers (options may be partial/omitted). */
export type JobInputDraft = z.input<typeof JobInputSchema>

export const JobStatusSchema = z.enum([
  'draft',
  'queued',
  'running',
  'awaiting-input',
  'review',
  'publishing',
  /** Only kept on this computer (GUI mode); nothing was sent anywhere. */
  'saved',
  'published',
  'failed',
  'cancelled',
])
export type JobStatus = z.infer<typeof JobStatusSchema>

/**
 * Statuses a run may start from: nothing is running or publishing, and nothing was sent
 * outside this computer (a `saved` copy keeps the report it was made from).
 */
export const RUNNABLE_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>(['draft', 'queued', 'review', 'saved', 'failed', 'cancelled'])

export const StageIdSchema = z.enum([
  'intake',
  'extract',
  'structure',
  'solve',
  'review',
  'verify',
  'prior-review',
  'compose',
])
export type StageId = z.infer<typeof StageIdSchema>
export const STAGE_IDS: readonly StageId[] = StageIdSchema.options

export const StageStatusSchema = z.enum(['pending', 'running', 'done', 'skipped', 'failed'])
export type StageStatus = z.infer<typeof StageStatusSchema>

export const StageStateSchema = z.object({
  id: StageIdSchema,
  status: StageStatusSchema,
  startedAt: IsoDateTimeSchema.optional(),
  endedAt: IsoDateTimeSchema.optional(),
  note: z.string().optional(),
})
export type StageState = z.infer<typeof StageStateSchema>

export const SnapshotFileSchema = z.object({
  role: z.enum(['submission', 'assignment', 'reference']),
  /** Relative to the worktree root. */
  path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
export type SnapshotFile = z.infer<typeof SnapshotFileSchema>

export const PriorReviewSnapshotSchema = z.object({
  fetchedAt: IsoDateTimeSchema,
  body: z.string(),
  comments: z.array(z.object({ id: z.string(), author: z.string(), body: z.string() })),
})
export type PriorReviewSnapshot = z.infer<typeof PriorReviewSnapshotSchema>

/** Id of a GUI export: a ULID, also its file name under the job's exports/ directory. */
export const EXPORT_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/

export const PublishRecordSchema = z.object({
  at: IsoDateTimeSchema,
  mode: FeedbackModeSchema,
  url: z.string().optional(),
  issueNumber: z.number().int().optional(),
  commentId: z.string().optional(),
  prNumber: z.number().int().optional(),
  branch: z.string().optional(),
  /** Pull request review id (inline review mode). */
  reviewId: z.string().optional(),
  /** GUI mode: the copy kept in the job directory (exports/<exportId>.md). */
  exportId: z.string().regex(EXPORT_ID).optional(),
  /** Part of a split body. */
  part: z.object({ index: z.number().int().min(1), total: z.number().int().min(1) }).optional(),
  bodySha256: z.string(),
  planHash: z.string(),
  revertedAt: IsoDateTimeSchema.optional(),
})
export type PublishRecord = z.infer<typeof PublishRecordSchema>

/**
 * Whether a record still stands for something: not withdrawn, and for GUI mode a copy kept
 * on this computer. GUI records from before copies were kept (no exportId) kept nothing.
 */
export function isLiveRecord(record: PublishRecord): boolean {
  return !record.revertedAt && (record.mode !== 'gui' || record.exportId !== undefined)
}

/**
 * A job's status from its publish records: `published` while anything sent outside this
 * computer is live, `saved` while only GUI copies kept on it are, `review` otherwise.
 */
export function statusFromRecords(records: readonly PublishRecord[]): 'published' | 'saved' | 'review' {
  const live = records.filter(isLiveRecord)
  if (live.some((r) => r.mode !== 'gui')) return 'published'
  return live.length > 0 ? 'saved' : 'review'
}

export const JobSchema = z.object({
  version: z.literal(1),
  /** ULID */
  id: z.string().min(1),
  createdAt: IsoDateTimeSchema,
  status: JobStatusSchema,
  input: JobInputSchema,
  /** Fixed at the end of intake. */
  snapshot: z.object({
    commitSha: z.string(),
    worktreePath: z.string(),
    files: z.array(SnapshotFileSchema),
    priorReview: PriorReviewSnapshotSchema.optional(),
  }),
  dsh: z.object({ sessionId: z.string(), provider: z.string(), model: z.string() }).optional(),
  stages: z.array(StageStateSchema),
  publish: z.array(PublishRecordSchema),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
})
export type Job = z.infer<typeof JobSchema>

export function initialStages(): StageState[] {
  return STAGE_IDS.map((id) => ({ id, status: 'pending' as const }))
}
