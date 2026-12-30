import {
  basename,
  canonicalJson,
  type PlannedCommand,
  type PublishPlan,
  publishableItems,
  type Report,
  type JobOptions,
  reportTitle,
  sha256Hex,
  stem,
  t,
} from '@corrector/core'

export type UnhashedPlan = Omit<PublishPlan, 'planHash'>

/** sha256 over the canonical JSON of everything in the plan except the hash itself. */
export function computePlanHash(plan: UnhashedPlan | PublishPlan): string {
  const { planHash: _ignored, ...rest } = plan as PublishPlan
  return sha256Hex(canonicalJson(rest))
}

export function finishPlan(plan: UnhashedPlan): PublishPlan {
  return { ...plan, planHash: computePlanHash(plan) }
}

export function step(argv: readonly string[], description: string, extra: Partial<PlannedCommand> = {}): PlannedCommand {
  return { argv: [...argv], description, mutates: true, ...extra }
}

export function mentionWarning(mentions: string[]): string[] {
  return mentions.length > 0 ? [`@mentions rewritten as code (no notification): ${mentions.join(', ')}`] : []
}

/** Submission path of the job (first submission file). */
export function submissionPath(report: Report): string {
  return report.header.submissionPath
}

export function slugify(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'submission'
  )
}

/** Short PR/issue body in the report language: intro, counts, top errors, extra sections, link. */
export function summaryBody(report: Report, options: JobOptions, link?: string, extraSections: string[] = []): string {
  const lang = report.lang
  const items = publishableItems(report, options)
  const lines = [
    `## ${reportTitle(report)}`,
    '',
    t(lang, 'pr.intro', { file: basename(report.header.submissionPath), assignment: report.header.assignmentLabel }),
    '',
    t(lang, 'pr.counts', {
      errors: items.errors.length,
      notation: items.notation.length,
      typos: items.typos.length,
      formal: items.formal.length,
    }),
  ]
  if (items.errors.length > 0) {
    lines.push('')
    for (const f of items.errors.slice(0, 8)) lines.push(`- 🔴 ${f.taskId ? `**${f.taskId})** ` : ''}${f.title}`)
    if (items.errors.length > 8) lines.push(`- …`)
  }
  for (const section of extraSections) if (section.trim()) lines.push('', section.trim())
  if (link) lines.push('', t(lang, 'pr.fullReport', { path: link }))
  return lines.join('\n')
}

export function reportStem(report: Report): string {
  return stem(report.header.submissionPath)
}
