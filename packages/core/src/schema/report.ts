import { z } from 'zod'
import { FeedbackModeSchema, LangSchema } from './base.ts'
import { AssessmentSchema, FindingSchema, PriorCommentSchema, VerifiedResultSchema } from './finding.ts'

export const ReportHeaderSchema = z.object({
  /** e.g. 'Ergänzende Korrektur zu `<file>` (Blatt 05)'. Rendered from i18n when omitted. */
  title: z.string().optional(),
  submissionPath: z.string().min(1),
  assignmentLabel: z.string().min(1),
  dueAt: z.string().optional(),
})
export type ReportHeader = z.infer<typeof ReportHeaderSchema>

export const ReportSchema = z.object({
  version: z.literal(1),
  jobId: z.string().min(1),
  lang: LangSchema,
  header: ReportHeaderSchema,
  /** severity === 'formal' */
  formal: z.array(FindingSchema),
  priorComments: z.array(PriorCommentSchema),
  assessments: z.array(AssessmentSchema),
  /** error, notation, typo — sorted by taskId and severity. */
  findings: z.array(FindingSchema),
  verified: z.array(VerifiedResultSchema),
  /** Shown in the GUI only, never published. */
  summary: z.object({ lang: LangSchema, markdown: z.string() }),
  /** Assignment task order, used to sort findings. Falls back to natural id order. */
  taskOrder: z.array(z.string()).optional(),
  footer: z.string().optional(),
})
export type Report = z.infer<typeof ReportSchema>

export const PlannedCommandSchema = z.object({
  /** e.g. ['gh', 'issue', 'comment', '9', '-R', 'o/r', '--body-file', '<tmp>'] */
  argv: z.array(z.string()).min(1),
  cwd: z.string().optional(),
  /** Human-readable description. */
  description: z.string(),
  /** Whether it writes externally. */
  mutates: z.boolean(),
  /** Before running, write the plan's extraFiles below this directory (placeholders allowed). */
  writeFilesTo: z.string().optional(),
  /** What to read from stdout to build a PublishRecord. */
  capture: z
    .enum(['issue-comment-url', 'issue-comment-json', 'issue-url', 'issue-edit', 'pr-url', 'pr-edit', 'review-json', 'none'])
    .optional(),
  /** Report part (1-based) this step publishes, when the body is split. */
  part: z.number().int().min(1).optional(),
  /** Cleanup step: runs even when an earlier step failed. */
  always: z.boolean().optional(),
})
export type PlannedCommand = z.infer<typeof PlannedCommandSchema>

/** Placeholders resolved at execution time inside argv, cwd and writeFilesTo. */
export const PLAN_PLACEHOLDERS = {
  /** Fresh temporary directory holding tempFiles. */
  tmp: '<tmp>',
  /** Number of the issue created by an earlier step. */
  createdIssue: '<created-issue>',
} as const

export const PublishPlanSchema = z.object({
  mode: FeedbackModeSchema,
  targetLabel: z.string(),
  bodyMarkdown: z.string(),
  extraFiles: z
    .array(
      z.object({
        path: z.string(),
        content: z.string(),
        /** How the GUI previews it: report Markdown, a whole code file, or a diff. */
        kind: z.enum(['markdown', 'code', 'diff']).optional(),
        /** Human-readable preview (a unified diff for code changes). */
        preview: z.string().optional(),
      }),
    )
    .optional(),
  /** Files written to `<tmp>/<name>` before the steps run (bodies, JSON payloads). */
  tempFiles: z.array(z.object({ name: z.string().regex(/^[\w.-]+$/), content: z.string() })).optional(),
  steps: z.array(PlannedCommandSchema),
  warnings: z.array(z.string()),
  /** sha256 over the plan content; must be echoed back to execute. */
  planHash: z.string(),
})
export type PublishPlan = z.infer<typeof PublishPlanSchema>
