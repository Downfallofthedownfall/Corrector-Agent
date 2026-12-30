import type { Lang } from './schema/base.ts'
import { codeEditShapeProblem, type AssessmentFields, type FindingFields, type PriorComment } from './schema/finding.ts'

export interface ValidationResult {
  errors: string[]
  /** Soft checks: reported back but not blocking. */
  warnings: string[]
}

export interface FindingValidationContext {
  /** Task ids of the structure; null when no structure has been set yet. */
  taskIds: ReadonlySet<string> | null
  /** Ids of verifications recorded for the job. */
  verificationIds: ReadonlySet<string>
  reportLang: Lang
}

const OBJECTIVE_CATEGORIES = new Set(['completeness', 'formal', 'language'])

/** Soft limits for the text fields of a finding, in characters. */
const LENGTH_LIMITS = [
  { field: 'detail', max: 400, target: 250 },
  { field: 'evidence', max: 250, target: 150 },
  { field: 'fix', max: 200, target: 120 },
] as const

/** Rules enforced by `corrector_add_finding` (docs/04-data-model.md). */
export function validateFinding(f: FindingFields, ctx: FindingValidationContext): ValidationResult {
  const errors: string[] = []
  const warnings: string[] = []

  if (f.severity === 'error') {
    if (!f.evidence?.trim()) errors.push("severity 'error' requires `evidence` (derivation or computation)")
    if (!f.fix?.trim() && !f.noFixReason?.trim()) {
      errors.push("severity 'error' requires `fix`, or `noFixReason` explaining why no fix can be given")
    }
  }

  const verificationIds = f.verificationIds ?? []
  for (const id of verificationIds) {
    if (!ctx.verificationIds.has(id)) errors.push(`unknown verification id '${id}'`)
  }
  if (f.confidence === 'high' && verificationIds.length === 0 && !OBJECTIVE_CATEGORIES.has(f.category)) {
    errors.push(
      "confidence 'high' requires at least one verificationId, unless category is completeness, formal or language",
    )
  }

  if (f.taskId !== null) {
    if (ctx.taskIds === null) errors.push('no structure yet: call corrector_set_structure before adding task findings')
    else if (!ctx.taskIds.has(f.taskId)) errors.push(`taskId '${f.taskId}' is not in the assignment structure`)
  }

  if (f.severity === 'formal' && f.category !== 'formal') {
    warnings.push("severity 'formal' usually goes with category 'formal'")
  }

  for (const [i, edit] of (f.codeEdits ?? []).entries()) {
    const problem = codeEditShapeProblem(edit)
    if (problem) errors.push(`codeEdits[${i}]: ${problem}`)
  }

  // The student reads the report: nudge (never block) when a field is written out at length.
  for (const { field, max, target } of LENGTH_LIMITS) {
    const text = (f[field] ?? '').trim()
    if (text.length > max) warnings.push(`${field} is ${text.length} characters: keep it to about ${target} (one or two sentences)`)
  }

  const detected = detectLang(`${f.title}\n${f.detail}`)
  if (detected && detected !== ctx.reportLang) {
    warnings.push(`title/detail look like '${detected}', but the report language is '${ctx.reportLang}'`)
  }
  return { errors, warnings }
}

export interface AssessmentValidationContext {
  priorComments: ReadonlyMap<string, PriorComment>
  verificationIds: ReadonlySet<string>
  reportLang: Lang
}

export function validateAssessment(a: AssessmentFields, ctx: AssessmentValidationContext): ValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const comment = ctx.priorComments.get(a.priorCommentId)
  if (!comment) errors.push(`unknown prior comment id '${a.priorCommentId}'`)
  if (a.verdict !== 'agree' && !a.reason.trim()) errors.push(`verdict '${a.verdict}' requires a reason`)
  if (comment?.asksAgent && !a.answer?.trim()) {
    errors.push('this prior comment asks the AI a question: `answer` is required')
  }
  for (const id of a.verificationIds ?? []) {
    if (!ctx.verificationIds.has(id)) errors.push(`unknown verification id '${id}'`)
  }
  const detected = detectLang(`${a.reason}\n${a.answer ?? ''}`)
  if (detected && detected !== ctx.reportLang) {
    warnings.push(`reason looks like '${detected}', but the report language is '${ctx.reportLang}'`)
  }
  return { errors, warnings }
}

const DE_WORDS = new Set(
  'der die das und ist nicht ein eine einen mit für auf zu den dem des sich wird werden auch bei hier wurde sind oder als aber dass muss kann'.split(
    ' ',
  ),
)
const EN_WORDS = new Set(
  'the and is are not with for on to of this that be was it in an or as but must can should here were has have'.split(' '),
)

/**
 * Very small language guess used for soft checks only. Returns null when the
 * text is too short or ambiguous. Math, code and URLs are ignored.
 */
export function detectLang(text: string): Lang | null {
  const cleaned = text
    .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
  const cjk = (cleaned.match(/[㐀-鿿]/g) ?? []).length
  const latin = (cleaned.match(/[A-Za-zÄÖÜäöüß]/g) ?? []).length
  if (cjk + latin < 12) return null
  if (cjk / (cjk + latin) > 0.3) return 'zh'
  const words = cleaned.toLowerCase().match(/[a-zäöüß]+/g) ?? []
  let de = /[äöüß]/i.test(cleaned) ? 2 : 0
  let en = 0
  for (const w of words) {
    if (DE_WORDS.has(w)) de++
    if (EN_WORDS.has(w)) en++
  }
  if (de + en < 2) return null
  if (de >= en * 2) return 'de'
  if (en >= de * 2) return 'en'
  return null
}
