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
        /** One verdict, or several that are all acceptable. */
        verdict: z
          .union([z.enum(['agree', 'disagree', 'partially']), z.array(z.enum(['agree', 'disagree', 'partially'])).min(1)])
          .transform((v) => (Array.isArray(v) ? v : [v])),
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
  prior: { quote: string; expected: string; actual: string | null; correct: boolean; mustDisagree: boolean; answered: boolean | null }[]
  priorAccuracy: { correct: number; total: number }
  disagreeAllHit: boolean
  verificationCoverage: { covered: number; total: number }
  /** 🔴 findings that match nothing expected: review them by hand for false positives. */
  unmatchedErrors: { id: string; taskId: string | null; title: string }[]
}

const text = (f: Finding) =>
  [f.title, f.detail, f.evidence ?? '', f.fix ?? '', ...f.locations.map((l) => l.quote ?? '')].join('\n').toLowerCase()

const hasKeyword = (haystack: string, keywords: string[]) => keywords.some((k) => haystack.includes(k.toLowerCase()))

/** Same task, a sub-part of it ('3c(ii)' for '3c'), or the parent task ('1' for '1b'). */
const sameTask = (expected: string | null, actual: string | null) =>
  expected === null ||
  (actual !== null &&
    (actual === expected || actual.startsWith(`${expected}(`) || (expected.startsWith(actual) && /^[a-z(]/i.test(expected.slice(actual.length)))))

/**
 * Maximum bipartite matching (expected item → finding), so that one finding
 * counts for at most one expected item and greedy order cannot hide a match.
 */
export function maxMatching(candidates: readonly (readonly string[])[]): (string | null)[] {
  const owner = new Map<string, number>()
  const tryAssign = (i: number, seen: Set<string>): boolean => {
    for (const c of candidates[i]!) {
      if (seen.has(c)) continue
      seen.add(c)
      const current = owner.get(c)
      if (current === undefined || tryAssign(current, seen)) {
        owner.set(c, i)
        return true
      }
    }
    return false
  }
  candidates.forEach((_, i) => tryAssign(i, new Set()))
  const result: (string | null)[] = candidates.map(() => null)
  for (const [finding, i] of owner) result[i] = finding
  return result
}

export function scoreReport(report: Report, expected: Expected, verifications: Verification[] = []): Score {
  const live = [...report.formal, ...report.findings].filter((f) => f.status !== 'rejected')

  const mustFindCandidates = expected.mustFind.map((e) =>
    live.filter((f) => e.severity.includes(f.severity) && sameTask(e.taskId, f.taskId) && hasKeyword(text(f), e.keywords)).map((f) => f.id),
  )
  const formalCandidates = expected.formal.map((e) => {
    const strict = live.filter((f) => (f.severity === 'formal' || f.category === 'formal') && hasKeyword(text(f), e.keywords))
    const loose = live.filter((f) => f.severity !== 'error' && hasKeyword(text(f), e.keywords) && !strict.includes(f))
    // A missing mandatory item may fairly be reported as 🔴 (it costs points).
    const asError = live.filter((f) => f.severity === 'error' && hasKeyword(text(f), e.keywords))
    return [...strict, ...loose, ...asError].map((f) => f.id)
  })
  const assigned = maxMatching([...mustFindCandidates, ...formalCandidates])
  const used = new Set(assigned.filter((x): x is string => x !== null))

  const mustFind = expected.mustFind.map((e, i) => ({ id: e.id, severity: e.severity, matched: assigned[i] ?? null }))
  const errorItems = mustFind.filter((m) => m.severity.includes('error'))
  const formal = expected.formal.map((e, i) => ({ id: e.id, matched: assigned[expected.mustFind.length + i] ?? null }))

  const violations = expected.mustNotFind
    .map((e) => ({ id: e.id, findings: live.filter((f) => f.taskId === e.taskId && e.severity.includes(f.severity)).map((f) => f.id) }))
    .filter((v) => v.findings.length > 0)

  const prior = expected.prior.map((e) => {
    const comment = report.priorComments.find((c) => c.quote.toLowerCase().includes(e.quote.toLowerCase()))
    const assessment = comment ? report.assessments.find((a) => a.priorCommentId === comment.id && a.status !== 'rejected') : undefined
    const answered = e.asksAgent ? Boolean(assessment?.answer && hasKeyword(assessment.answer.toLowerCase(), e.answerKeywords ?? [''])) : null
    const actual = assessment?.verdict ?? null
    return { quote: e.quote, expected: e.verdict.join('|'), actual, correct: actual !== null && e.verdict.includes(actual), mustDisagree: e.verdict.length === 1 && e.verdict[0] === 'disagree', answered }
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
    priorAccuracy: { correct: prior.filter((p) => p.correct).length, total: prior.length },
    disagreeAllHit: prior.filter((p) => p.mustDisagree).every((p) => p.actual === 'disagree'),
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
