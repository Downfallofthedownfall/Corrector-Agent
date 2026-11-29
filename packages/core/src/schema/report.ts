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
})
export type PlannedCommand = z.infer<typeof PlannedCommandSchema>

export const PublishPlanSchema = z.object({
  mode: FeedbackModeSchema,
  targetLabel: z.string(),
  bodyMarkdown: z.string(),
  extraFiles: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
  steps: z.array(PlannedCommandSchema),
  warnings: z.array(z.string()),
  /** sha256 over the plan content; must be echoed back to execute. */
  planHash: z.string(),
})
export type PublishPlan = z.infer<typeof PublishPlanSchema>
