import {
  detectLang,
  flattenTaskIds,
  flattenTasks,
  type Job,
  type Report,
  ReportSchema,
  renderReportMarkdown,
  renderSummaryMarkdown,
  taskComparator,
  validateFinding,
  type VerifiedResult,
} from '@corrector/core'
import { requiredFormalCheckIds } from '@corrector/domain-packs'
import { validateCodeEdits } from './code-edits.ts'
import type { Config } from './config.ts'
import { loadJobContext, notChecked, verifiedSupportProblem } from './ops.ts'
import type { JobWorkspace } from './store.ts'

export interface FinalizeHeader {
  title?: string | undefined
  assignmentLabel?: string | undefined
  dueAt?: string | undefined
}

/**
 * A grade or score in the summary ("roughly 4/10", "Note 2,3", "得分 7/10").
 * Narrow on purpose: fractions like T/4 alone do not count.
 */
export function gradeInSummary(text: string): boolean {
  const word = String.raw`(?:grade|score|outcome|mark|points?|punkte|punktzahl|note|bewertung|分数|得分|评分|成绩)`
  const fraction = String.raw`\d+(?:[.,]\d+)?\s*(?:\/|von|out of|of)\s*\d+`
  return new RegExp(`${word}[^\\n]{0,30}?${fraction}|${fraction}\\s*(?:points?|punkte|p\\.|分)`, 'iu').test(text)
}

/**
 * verified.jsonl is append-only: recording the same confirmation again (same task and
 * verification claims, e.g. with a corrected statement) replaces the earlier entry.
 */
export function latestVerified(entries: readonly VerifiedResult[]): VerifiedResult[] {
  const byKey = new Map<string, VerifiedResult>()
  for (const entry of entries) {
    const key = entry.verificationId
      ? JSON.stringify([entry.taskId, entry.verificationId, [...(entry.claims ?? [])].sort()])
      : JSON.stringify([entry.taskId, entry.statement.trim()])
    byKey.delete(key)
    byKey.set(key, entry)
  }
  return [...byKey.values()]
}

export type FinalizeResult =
  | { ok: true; reportPath: string; markdownPath: string; warnings: string[] }
  | { ok: false; problems: string[]; warnings: string[] }

/** Closing checks of docs/05 — every unmet item is returned so the model can fix it. */
export async function finalizeReport(
  ws: JobWorkspace,
  cfg: Config,
  job: Job,
  header: FinalizeHeader,
  summaryMarkdown: string,
): Promise<FinalizeResult> {
  const problems: string[] = []
  const warnings: string[] = []
  const { pack, course } = await loadJobContext(cfg, job)

  const structure = await ws.readStructure()
  if (!structure) {
    return { ok: false, problems: ['no structure: call corrector_set_structure'], warnings }
  }

  const unchecked = notChecked(structure)
  if (unchecked.length > 0) problems.push(`completeness matrix still has not-checked tasks: ${unchecked.join(', ')}`)

  const formalIds = new Set(structure.formalChecks.map((c) => c.id))
  const missingFormal = requiredFormalCheckIds(pack?.manifest, course).filter((id) => !formalIds.has(id))
  if (missingFormal.length > 0) {
    problems.push(`formal checks not recorded (use corrector_set_formal_checks): ${missingFormal.join(', ')}`)
  }

  const findings = await ws.readFindings()
  const verifications = await ws.readVerifications()
  // Only results backed by passing claims may be listed as "verified correct" (entries from
  // older runs that are not are left out rather than blocking the report).
  const requireClaims = pack?.manifest.verification.numeric ?? false
  const verified: VerifiedResult[] = []
  for (const entry of latestVerified(await ws.readVerified())) {
    const problem = verifiedSupportProblem(entry, verifications, requireClaims)
    if (problem) warnings.push(`verified result for ${entry.taskId} left out of the report: ${problem}`)
    else verified.push(entry)
  }
  const ctx = {
    taskIds: new Set(flattenTaskIds(structure.assignment.tasks)),
    verificationIds: new Set(verifications.map((v) => v.id)),
    reportLang: job.input.reportLang,
  }
  for (const f of findings) {
    if (f.status === 'rejected') continue
    const { id: _id, version: _v, status: _s, origin: _o, ...fields } = f
    // Code edits are checked against the submission files again: a stale line range or a
    // notebook cell that no longer exists must not reach a publish plan.
    const checked = await validateCodeEdits(ws, job, pack, fields)
    for (const e of checked.errors) problems.push(`${f.id}: ${e}`)
    for (const w of checked.warnings) warnings.push(`${f.id}: ${w}`)
    const result = validateFinding(checked.fields, ctx)
    for (const e of result.errors) problems.push(`${f.id}: ${e}`)
    for (const w of result.warnings) warnings.push(`${f.id}: ${w}`)
  }

  const priorComments = await ws.readPriorComments()
  const assessments = await ws.readAssessments()
  if (job.snapshot.priorReview && priorComments.length === 0) {
    problems.push('a prior review exists: split it with corrector_set_prior_comments and assess every comment')
  }
  const assessedIds = new Map(assessments.map((a) => [a.priorCommentId, a]))
  for (const c of priorComments) {
    const a = assessedIds.get(c.id)
    if (!a) problems.push(`prior comment ${c.id} has no assessment`)
    else if (c.asksAgent && !a.answer?.trim()) problems.push(`prior comment ${c.id} asks a question: the assessment needs an answer`)
  }

  if (pack?.manifest.verification.numeric) {
    const covered = new Set<string>(verified.map((v) => v.taskId))
    for (const f of findings) if (f.taskId && f.verificationIds?.length) covered.add(f.taskId)
    for (const v of verifications) {
      for (const c of v.claims ?? []) {
        const m = /^\s*([0-9]+[a-z]?(?:\([ivx]+\))?)\b/i.exec(c.label)
        if (m) covered.add(m[1]!)
      }
    }
    const numericTasks = flattenTasks(structure.assignment.tasks).filter((t) => t.numeric)
    const uncovered = numericTasks.filter((t) => {
      if (covered.has(t.id)) return false
      const children = flattenTasks(t.children ?? [])
      return !children.some((c) => covered.has(c.id))
    })
    if (uncovered.length > 0) {
      problems.push(
        `numeric tasks without a verification or verified result: ${uncovered.map((t) => t.id).join(', ')} ` +
          '(recompute with corrector_compute and record correct results with corrector_add_verified)',
      )
    }
  }

  if (gradeInSummary(summaryMarkdown)) {
    problems.push('the operator summary contains a grade or score; remove it (Corrector never grades, it only flags problems likely to cost points)')
  }

  const summaryLangGuess = detectLang(summaryMarkdown)
  if (summaryLangGuess && summaryLangGuess !== job.input.summaryLang) {
    warnings.push(`the operator summary looks like '${summaryLangGuess}', expected '${job.input.summaryLang}'`)
  }

  if (problems.length > 0) return { ok: false, problems, warnings }

  const submissionPath = job.snapshot.files.find((f) => f.role === 'submission')?.path ?? 'submission'
  // The model adds findings as it verifies them; the report is read in task order, so store it that way.
  const taskOrder = flattenTaskIds(structure.assignment.tasks)
  const byTask = taskComparator(taskOrder)
  const report: Report = ReportSchema.parse({
    version: 1,
    jobId: job.id,
    lang: job.input.reportLang,
    header: {
      ...(header.title ? { title: header.title } : {}),
      submissionPath,
      assignmentLabel: header.assignmentLabel ?? structure.assignment.label,
      ...((header.dueAt ?? structure.assignment.dueAt) ? { dueAt: header.dueAt ?? structure.assignment.dueAt } : {}),
    },
    formal: findings
      .filter((f) => f.severity === 'formal')
      .sort((a, b) => byTask(a.taskId, b.taskId)),
    priorComments,
    assessments,
    findings: findings
      .filter((f) => f.severity !== 'formal')
      .sort((a, b) => byTask(a.taskId, b.taskId)),
    verified: [...verified].sort((a, b) => byTask(a.taskId, b.taskId)),
    summary: { lang: job.input.summaryLang, markdown: summaryMarkdown },
    taskOrder,
  })
  const markdownPath = `report.${report.lang}.md`
  await ws.withLock(async () => {
    await ws.writeJson('report.json', report)
    await ws.writeText(markdownPath, renderReportMarkdown(report, { mode: job.input.feedback.mode, options: job.input.options }))
    await ws.writeText(`summary.${report.summary.lang}.md`, renderSummaryMarkdown(report, { options: job.input.options }))
  })
  return { ok: true, reportPath: 'report.json', markdownPath, warnings }
}
