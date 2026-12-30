import { z } from 'zod'

export const LangSchema = z.enum(['de', 'zh', 'en'])
export type Lang = z.infer<typeof LangSchema>
export const LANGS: readonly Lang[] = LangSchema.options

export const FeedbackModeSchema = z.enum(['gui', 'issue', 'pr'])
export type FeedbackMode = z.infer<typeof FeedbackModeSchema>

export const ConfidenceSchema = z.enum(['high', 'medium', 'low'])
export type Confidence = z.infer<typeof ConfidenceSchema>

/** Higher rank = more confident. */
export const CONFIDENCE_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 }

export function confidenceAtLeast(value: Confidence, min: Confidence): boolean {
  return CONFIDENCE_RANK[value] >= CONFIDENCE_RANK[min]
}

/** Lower of two confidences (used to cap confidence for OCR-derived findings). */
export function capConfidence(value: Confidence, cap: Confidence): Confidence {
  return CONFIDENCE_RANK[value] <= CONFIDENCE_RANK[cap] ? value : cap
}

/** GitHub owner / repo names: no slashes, no whitespace, no leading dash. */
const ghName = z.string().regex(/^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/, 'invalid GitHub owner/repo name')

export const RepoRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('github'),
    owner: ghName,
    repo: ghName,
    /** Defaults to the remote default branch. */
    ref: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('local'),
    path: z.string().min(1),
    /** Branch, tag or commit of a local git repository (default: HEAD). */
    ref: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('upload'),
    /** Files sent from the browser; snapshot.worktreePath holds their private copy. */
  }),
])
export type RepoRef = z.infer<typeof RepoRefSchema>

export const FileRefSchema = z.object({
  /** Relative to the repository root (or to the uploaded snapshot root). */
  path: z.string().min(1),
  /** Resolved blob/commit SHA, for reproducibility. */
  sha: z.string().optional(),
  mediaType: z.string().optional(),
})
export type FileRef = z.infer<typeof FileRefSchema>

const unit = z.number().min(0).max(1)

/** A location. `bbox` is normalized to the page size: [x, y, w, h] in 0..1. */
export const LocationSchema = z.object({
  file: z.string().min(1).describe("'submission' | 'assignment' | another file path"),
  /** 1-based. */
  page: z.number().int().min(1).optional(),
  bbox: z.tuple([unit, unit, unit, unit]).optional(),
  /** For text files, 1-based. */
  line: z.number().int().min(1).optional(),
  /** For Jupyter notebooks, 1-based cell index (as printed by corrector_extract_text). */
  cell: z.number().int().min(1).optional(),
  /** Excerpt of the original (formulas may be LaTeX). */
  quote: z.string().optional(),
})
export type Location = z.infer<typeof LocationSchema>

/** ISO-8601 timestamp produced by the backend. */
export const IsoDateTimeSchema = z.string().min(1)
