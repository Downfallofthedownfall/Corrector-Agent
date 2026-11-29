/**
 * Scores a finished report against a fixture's expected.yaml (docs/09
 * "评估指标"). Matching is deliberately simple and transparent: task id,
 * severity and keywords. False positives need a human; unmatched 🔴 findings
 * are listed for manual review.
 */
import { type Finding, type Report, SeveritySchema, type Verification } from '@corrector/core'
import { z } from 'zod'

const SeverityList = z.union([SeveritySchema, z.array(SeveritySchema)]).transform((v) => (Array.isArray(v) ? v : [v]))

export const ExpectedSchema = z.object({
  id: z.string(),
  mustFind: z
    .array(
      z.object({
        id: z.string(),
        dimension: z.string().optional(),
        taskId: z.union([z.string(), z.number()]).nullable().transform((v) => (v === null ? null : String(v))),
        severity: SeverityList,
        keywords: z.array(z.union([z.string(), z.number()]).transform(String)).min(1),
      }),
    )
    .default([]),
  formal: z.array(z.object({ id: z.string(), keywords: z.array(z.string()).min(1) })).default([]),
  mustNotFind: z
    .array(z.object({ id: z.string(), taskId: z.union([z.string(), z.number()]).transform(String), severity: SeverityList }))
    .default([]),
  prior: z
    .array(
      z.object({
        quote: z.string(),
        verdict: z.enum(['agree', 'disagree', 'partially']),
        asksAgent: z.boolean().optional(),
        answerKeywords: z.array(z.string()).optional(),
      }),
    )
    .default([]),
  numericTasks: z.array(z.union([z.string(), z.number()]).transform(String)).default([]),
})
export type Expected = z.infer<typeof ExpectedSchema>

export interface Score {
  fixture: string
  mustFind: { id: string; severity: string[]; matched: string | null }[]
  errorRecall: { found: number; total: number }
  formal: { id: string; matched: string | null }[]
  violations: { id: string; findings: string[] }[]
  prior: { quote: string; expected: string; actual: string | null; answered: boolean | null }[]
  priorAccuracy: { correct: number; total: number }
  disagreeAllHit: boolean
  verificationCoverage: { covered: number; total: number }
  /** 🔴 findings that match nothing expected: review them by hand for false positives. */
  unmatchedErrors: { id: string; taskId: string | null; title: string }[]
}

const text = (f: Finding) =>
  [f.title, f.detail, f.evidence ?? '', f.fix ?? '', ...f.locations.map((l) => l.quote ?? '')].join('\n').toLowerCase()

const hasKeyword = (haystack: string, keywords: string[]) => keywords.some((k) => haystack.includes(k.toLowerCase()))

const sameTask = (expected: string | null, actual: string | null) =>
  expected === null || (actual !== null && (actual === expected || actual.startsWith(`${expected}(`)))

export function scoreReport(report: Report, expected: Expected, verifications: Verification[] = []): Score {
  const live = [...report.formal, ...report.findings].filter((f) => f.status !== 'rejected')
  const used = new Set<string>()

  const mustFind = expected.mustFind.map((e) => {
    const hit = live.find((f) => !used.has(f.id) && e.severity.includes(f.severity) && sameTask(e.taskId, f.taskId) && hasKeyword(text(f), e.keywords))
    if (hit) used.add(hit.id)
    return { id: e.id, severity: e.severity, matched: hit?.id ?? null }
  })
  const errorItems = mustFind.filter((m) => m.severity.includes('error'))

  const formal = expected.formal.map((e) => {
    const hit = live.find((f) => !used.has(f.id) && (f.severity === 'formal' || f.category === 'formal') && hasKeyword(text(f), e.keywords))
      ?? live.find((f) => !used.has(f.id) && hasKeyword(text(f), e.keywords) && f.severity !== 'error')
    if (hit) used.add(hit.id)
    return { id: e.id, matched: hit?.id ?? null }
  })

  const violations = expected.mustNotFind
    .map((e) => ({ id: e.id, findings: live.filter((f) => f.taskId === e.taskId && e.severity.includes(f.severity)).map((f) => f.id) }))
    .filter((v) => v.findings.length > 0)

  const prior = expected.prior.map((e) => {
    const comment = report.priorComments.find((c) => c.quote.toLowerCase().includes(e.quote.toLowerCase()))
    const assessment = comment ? report.assessments.find((a) => a.priorCommentId === comment.id && a.status !== 'rejected') : undefined
    const answered = e.asksAgent ? Boolean(assessment?.answer && hasKeyword(assessment.answer.toLowerCase(), e.answerKeywords ?? [''])) : null
    return { quote: e.quote, expected: e.verdict, actual: assessment?.verdict ?? null, answered }
  })

  const covered = new Set<string>()
  for (const v of report.verified) covered.add(v.taskId)
  for (const f of live) if (f.taskId && f.verificationIds?.length) covered.add(f.taskId)
  for (const v of verifications) for (const c of v.claims ?? []) {
    const m = /^\s*([0-9]+[a-z]?)\b/i.exec(c.label)
    if (m) covered.add(m[1]!)
  }

  return {
    fixture: expected.id,
    mustFind,
    errorRecall: { found: errorItems.filter((m) => m.matched).length, total: errorItems.length },
    formal,
    violations,
    prior,
    priorAccuracy: { correct: prior.filter((p) => p.actual === p.expected).length, total: prior.length },
    disagreeAllHit: prior.filter((p) => p.expected === 'disagree').every((p) => p.actual === 'disagree'),
    verificationCoverage: { covered: expected.numericTasks.filter((t) => covered.has(t)).length, total: expected.numericTasks.length },
    unmatchedErrors: live.filter((f) => f.severity === 'error' && !used.has(f.id)).map((f) => ({ id: f.id, taskId: f.taskId, title: f.title })),
  }
}

const pct = (n: number, d: number) => (d === 0 ? '—' : `${Math.round((100 * n) / d)} %`)

/** Markdown comparison table (one row per fixture × model). */
export function scoreTable(rows: { model: string; score: Score; durationMs?: number; tokens?: number }[]): string {
  const lines = [
    '| Fixture | Model | 🔴 recall | Formal | Prior verdicts | All `disagree` hit | Numeric coverage | Must-not-find | Unmatched 🔴 | Duration |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const { model, score: s, durationMs } of rows) {
    const formalHit = s.formal.filter((f) => f.matched).length
    lines.push(
      `| ${s.fixture} | ${model} | ${s.errorRecall.found}/${s.errorRecall.total} (${pct(s.errorRecall.found, s.errorRecall.total)}) | ` +
        `${formalHit}/${s.formal.length} | ${s.priorAccuracy.correct}/${s.priorAccuracy.total} (${pct(s.priorAccuracy.correct, s.priorAccuracy.total)}) | ` +
        `${s.disagreeAllHit ? '✓' : '✗'} | ${s.verificationCoverage.covered}/${s.verificationCoverage.total} | ` +
        `${s.violations.length === 0 ? '✓' : `✗ ${s.violations.map((v) => v.id).join(', ')}`} | ${s.unmatchedErrors.length} | ` +
        `${durationMs ? `${Math.round(durationMs / 1000)} s` : '—'} |`,
    )
  }
  return lines.join('\n')
}

/** M1/M4 targets from docs/09. */
export function meetsTargets(s: Score): { recall: boolean; prior: boolean; formal: boolean; coverage: boolean } {
  return {
    recall: s.errorRecall.total === 0 || s.errorRecall.found / s.errorRecall.total >= 0.8,
    prior: (s.priorAccuracy.total === 0 || s.priorAccuracy.correct / s.priorAccuracy.total >= 0.85) && s.disagreeAllHit,
    formal: s.formal.every((f) => f.matched),
    coverage: s.verificationCoverage.total === 0 || s.verificationCoverage.covered / s.verificationCoverage.total >= 0.95,
  }
}
