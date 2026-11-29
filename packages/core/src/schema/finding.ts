import { z } from 'zod'
import { ConfidenceSchema, LocationSchema } from './base.ts'

export const SeveritySchema = z.enum(['error', 'notation', 'typo', 'formal'])
export type Severity = z.infer<typeof SeveritySchema>

export const CategorySchema = z.enum([
  'completeness',
  'result',
  'derivation',
  'method',
  'reasoning',
  'notation',
  'units',
  'approximation',
  'language',
  'formal',
])
export type Category = z.infer<typeof CategorySchema>

export const ReviewStatusSchema = z.enum(['proposed', 'accepted', 'rejected', 'edited'])
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>

/** Fields the agent supplies when it adds a finding (no id/status/origin). */
export const FindingFieldsSchema = z.object({
  /** null = global (e.g. missing header). */
  taskId: z.string().min(1).nullable(),
  severity: SeveritySchema,
  category: CategorySchema,
  confidence: ConfidenceSchema,
  locations: z.array(LocationSchema),
  /** One-sentence conclusion, ≤ 80 chars, in the report language. */
  title: z.string().min(1).max(80),
  /** Markdown, report language: what is wrong and why. */
  detail: z.string(),
  /** Markdown: derivation or rationale. */
  evidence: z.string().optional(),
  /** Markdown: the correct version or result. */
  fix: z.string().optional(),
  /** Required for errors without `fix`: why no fix can be given. */
  noFixReason: z.string().optional(),
  verificationIds: z.array(z.string()).optional(),
  /** Id of the PriorComment this overlaps with. */
  relatesToPrior: z.string().optional(),
})
export type FindingFields = z.infer<typeof FindingFieldsSchema>

export const FindingSchema = FindingFieldsSchema.extend({
  version: z.literal(1),
  /** 'f-001' */
  id: z.string().min(1),
  status: ReviewStatusSchema,
  origin: z.enum(['agent', 'user']),
})
export type Finding = z.infer<typeof FindingSchema>

export const VerificationClaimSchema = z.object({
  label: z.string(),
  expected: z.string(),
  actual: z.string(),
  ok: z.boolean(),
})
export type VerificationClaim = z.infer<typeof VerificationClaimSchema>

export const VerificationSchema = z.object({
  version: z.literal(1),
  /** 'v-001' */
  id: z.string().min(1),
  kind: z.enum(['numeric', 'symbolic', 'test', 'units']),
  runtime: z.enum(['python', 'node', 'shell']),
  script: z.string(),
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().int(),
  durationMs: z.number().min(0),
  timedOut: z.boolean().optional(),
  claims: z.array(VerificationClaimSchema).optional(),
})
export type Verification = z.infer<typeof VerificationSchema>

export const PriorCommentSchema = z.object({
  /** 'p-01' */
  id: z.string().min(1),
  taskId: z.string().optional(),
  /** One atomic comment of the prior review, verbatim. */
  quote: z.string().min(1),
  /** Screenshot links in the prior review (recorded only). */
  imageUrls: z.array(z.string()).optional(),
  /** Whether the comment explicitly asks the AI something. */
  asksAgent: z.boolean().optional(),
})
export type PriorComment = z.infer<typeof PriorCommentSchema>

export const VerdictSchema = z.enum(['agree', 'disagree', 'partially'])
export type Verdict = z.infer<typeof VerdictSchema>

export const AssessmentFieldsSchema = z.object({
  priorCommentId: z.string().min(1),
  verdict: VerdictSchema,
  /** Markdown, report language. Required for disagree and partially. */
  reason: z.string(),
  /** Required when the prior comment asks the agent: the direct answer. */
  answer: z.string().optional(),
  confidence: ConfidenceSchema,
  verificationIds: z.array(z.string()).optional(),
})
export type AssessmentFields = z.infer<typeof AssessmentFieldsSchema>

export const AssessmentSchema = AssessmentFieldsSchema.extend({
  version: z.literal(1),
  /** 'a-01' */
  id: z.string().min(1),
  status: ReviewStatusSchema,
})
export type Assessment = z.infer<typeof AssessmentSchema>

export const VerifiedResultSchema = z.object({
  taskId: z.string().min(1),
  /** e.g. '2a: $4\\,\\mathrm{m}$' */
  statement: z.string().min(1),
  verificationId: z.string().optional(),
  /** Labels of the claims in `verificationId` that confirm the statement (required for numeric packs). */
  claims: z.array(z.string().min(1)).optional(),
})
export type VerifiedResult = z.infer<typeof VerifiedResultSchema>
