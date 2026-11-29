import { formatDue, t } from '../i18n.ts'
import { sha256Hex } from '../hash.ts'
import { confidenceAtLeast, type FeedbackMode, type Lang } from '../schema/base.ts'
import type { Assessment, Finding, PriorComment } from '../schema/finding.ts'
import { DEFAULT_JOB_OPTIONS, type JobOptions } from '../schema/job.ts'
import type { Report } from '../schema/report.ts'
import { basename, indentContinuation, neutralizeMentions, oneLine, taskComparator } from './markdown.ts'
import { splitReport, type ReportUnit } from './split.ts'

/** GitHub caps comment/PR bodies at 65 536 characters; leave headroom. */
export const DEFAULT_MAX_LENGTH = 60_000

export interface RenderOptions {
  mode: FeedbackMode
  options?: Partial<JobOptions>
  /** Split threshold per published part (default 60 000). */
  maxLength?: number
}

export interface RenderedReport {
  /** Complete body. Includes the hidden marker unless mode is 'gui'. */
  markdown: string
  /** `markdown` split into publishable parts (one element when it fits). */
  parts: string[]
  /** sha256 of the body without the hidden marker. */
  bodySha256: string
  /** `@handles` rewritten to inline code (empty when mentions are allowed). */
  rewrittenMentions: string[]
  /** Entries left out of the published body, for the GUI. */
  omitted: { rejected: number; lowConfidence: number; typos: number }
}

export function hiddenMarker(jobId: string, hash12: string, part?: { index: number; total: number }): string {
  const suffix = part && part.total > 1 ? ` part=${part.index}/${part.total}` : ''
  return `<!-- corrector-agent job=${jobId} report=${hash12}${suffix} -->`
}

/** Parse a hidden marker produced by {@link hiddenMarker}. */
export function parseHiddenMarker(
  body: string,
): { jobId: string; hash12: string; part?: { index: number; total: number } } | null {
  const m = /<!-- corrector-agent job=(\S+) report=([0-9a-f]{12})(?: part=(\d+)\/(\d+))? -->/.exec(body)
  if (!m) return null
  const [, jobId, hash12, index, total] = m
  return {
    jobId: jobId!,
    hash12: hash12!,
    ...(index && total ? { part: { index: Number(index), total: Number(total) } } : {}),
  }
}

export function reportTitle(report: Report): string {
  return (
    report.header.title ??
    t(report.lang, 'title', {
      file: basename(report.header.submissionPath),
      assignment: report.header.assignmentLabel,
    })
  )
}

export interface PublishableItems {
  formal: Finding[]
  errors: Finding[]
  notation: Finding[]
  typos: Finding[]
  assessments: Assessment[]
  omitted: RenderedReport['omitted']
}

/** The entries that a publish with these options would contain, grouped as in the report. */
export function publishableItems(report: Report, options: JobOptions): PublishableItems {
  const omitted = { rejected: 0, lowConfidence: 0, typos: 0 }
  const keep = <T extends { status: string; confidence: Finding['confidence'] }>(item: T): boolean => {
    if (item.status === 'rejected') {
      omitted.rejected++
      return false
    }
    if (!confidenceAtLeast(item.confidence, options.minConfidenceToPublish)) {
      omitted.lowConfidence++
      return false
    }
    return true
  }
  const order = taskComparator(report.taskOrder)
  const byTask = (a: Finding, b: Finding) => order(a.taskId, b.taskId)

  const all = [...report.formal, ...report.findings]
  const formal = all.filter((f) => f.severity === 'formal').filter(keep).sort(byTask)
  const errors = all.filter((f) => f.severity === 'error').filter(keep).sort(byTask)
  const notation = all.filter((f) => f.severity === 'notation').filter(keep).sort(byTask)
  let typos = all.filter((f) => f.severity === 'typo').filter(keep).sort(byTask)
  if (!options.includeTypos) {
    omitted.typos = typos.length
    typos = []
  }
  const assessments = report.assessments.filter(keep)
  return { formal, errors, notation, typos, assessments, omitted }
}

function pageRefs(lang: Lang, finding: Finding): string {
  const pages = [...new Set(finding.locations.map((l) => l.page).filter((p): p is number => p !== undefined))]
  if (pages.length === 0) return ''
  return ` _(${pages.map((page) => t(lang, 'finding.page', { page })).join(', ')})_`
}

function labelled(lang: Lang, key: 'finding.evidence' | 'finding.fix', body: string): string {
  const text = body.trim()
  const label = `**${t(lang, key)}${t(lang, 'colon')}**`
  // Display math or multi-line content goes below the label to keep it renderable.
  if (text.includes('\n') || text.startsWith('$$')) return `${label}\n\n${text}`
  return `${label} ${text}`
}

function renderError(lang: Lang, f: Finding): string {
  const head = f.taskId ? `**${f.taskId}) ${f.title}**` : `**${f.title}**`
  const blocks = [head + pageRefs(lang, f)]
  if (f.detail.trim()) blocks.push(f.detail.trim())
  if (f.evidence?.trim()) blocks.push(labelled(lang, 'finding.evidence', f.evidence))
  if (f.fix?.trim()) blocks.push(labelled(lang, 'finding.fix', f.fix))
  return blocks.join('\n\n')
}

function renderBullet(lang: Lang, f: Finding): string {
  const task = f.taskId ? `**${f.taskId})** ` : ''
  const detail = f.detail.trim()
  const body = detail ? `${f.title}${t(lang, 'colon.sp')}${detail}` : f.title
  return `- ${task}${indentContinuation(body)}${pageRefs(lang, f)}`
}

function renderTypo(f: Finding): string {
  const wrong = f.locations.find((l) => l.quote)?.quote
  const right = f.fix?.trim()
  if (wrong && right) return `  - ${oneLine(wrong, 200)} → ${oneLine(right, 200)}`
  return `  - ${oneLine(f.title, 200)}`
}

function quoteSummary(lang: Lang, comment: PriorComment | undefined): string {
  if (!comment) return ''
  return `${t(lang, 'quote.open')}${oneLine(comment.quote, 80)}${t(lang, 'quote.close')}`
}

function renderPriorSection(lang: Lang, report: Report, assessments: Assessment[]): string | null {
  if (report.priorComments.length === 0 || assessments.length === 0) return null
  const comments = new Map(report.priorComments.map((c) => [c.id, c]))
  const position = new Map(report.priorComments.map((c, i) => [c.id, i]))
  const sorted = [...assessments].sort(
    (a, b) => (position.get(a.priorCommentId) ?? 1e9) - (position.get(b.priorCommentId) ?? 1e9),
  )
  const detailed: string[] = []
  const agreed: string[] = []
  for (const a of sorted) {
    const comment = comments.get(a.priorCommentId)
    const task = comment?.taskId
    if (a.verdict === 'agree' && !a.answer?.trim()) {
      const label = task ?? t(lang, 'prior.general')
      agreed.push(`- ${label}${t(lang, 'colon.sp')}${oneLine(comment?.quote ?? a.reason, 80)}`)
      continue
    }
    const lead = `**${task ? `${task}) ` : ''}${quoteSummary(lang, comment)}${t(lang, 'colon')}**`
    const blocks = [a.reason.trim() ? `${lead} ${a.reason.trim()}` : lead]
    if (a.answer?.trim()) blocks.push(`**${t(lang, 'prior.answer')}${t(lang, 'colon')}** ${a.answer.trim()}`)
    detailed.push(blocks.join('\n\n'))
  }
  const parts = [`## A) ${t(lang, 'prior.heading')}`, ...detailed]
  if (agreed.length > 0) parts.push(`${t(lang, 'prior.agreeList')}${t(lang, 'colon')}\n${agreed.join('\n')}`)
  return parts.join('\n\n')
}

function footerText(report: Report, options: JobOptions): string | null {
  if (options.footer === false) return null
  if (typeof options.footer === 'string') return options.footer.trim() || null
  return report.footer ?? t(report.lang, 'footer')
}

function buildUnits(report: Report, filtered: PublishableItems, options: JobOptions): { title: string; units: ReportUnit[] } {
  const lang = report.lang
  const title = reportTitle(report)
  const SECTION = '\n\n---\n\n'
  const PARA = '\n\n'
  const units: ReportUnit[] = []

  // Only claim recomputation when something was actually recomputed.
  const recomputed = report.verified.length > 0 || [...report.formal, ...report.findings].some((f) => (f.verificationIds ?? []).length > 0)
  const intro = report.header.dueAt
    ? t(lang, recomputed ? 'intro' : 'introPlain', { due: formatDue(report.header.dueAt, lang) })
    : t(lang, recomputed ? 'introNoDue' : 'introPlainNoDue')
  let head = intro
  if (filtered.formal.length > 0) {
    head += `${PARA}### ⚠️ ${t(lang, 'formal.heading')}\n${filtered.formal.map((f) => renderBullet(lang, f)).join('\n')}`
  }
  units.push({ text: head, sep: PARA })

  const prior = renderPriorSection(lang, report, filtered.assessments)
  if (prior) units.push({ text: prior, sep: SECTION })

  const bHeading = `## B) ${t(lang, 'findings.heading')}`
  const hasB = filtered.errors.length + filtered.notation.length + filtered.typos.length > 0
  if (hasB) {
    let firstB = true
    const pushB = (text: string) => {
      units.push({
        text: firstB ? `${bHeading}${PARA}${text}` : text,
        sep: firstB ? SECTION : PARA,
        continuationHeading: firstB ? undefined : bHeading,
      })
      firstB = false
    }
    if (filtered.errors.length > 0) {
      pushB(`### 🔴 ${t(lang, 'findings.errors')}${PARA}${filtered.errors.map((f) => renderError(lang, f)).join(PARA)}`)
    }
    const yellow: string[] = []
    if (filtered.notation.length > 0) {
      yellow.push(`### 🟡 ${t(lang, 'findings.notation')}\n${filtered.notation.map((f) => renderBullet(lang, f)).join('\n')}`)
    }
    if (filtered.typos.length > 0) {
      yellow.push(`- **${t(lang, 'findings.typos')}${t(lang, 'colon')}**\n${filtered.typos.map(renderTypo).join('\n')}`)
    }
    if (yellow.length > 0) pushB(yellow.join(PARA))
  }

  const order = taskComparator(report.taskOrder)
  const verified = [...report.verified].sort((a, b) => order(a.taskId, b.taskId))
  if (verified.length > 0) {
    units.push({
      text: `${t(lang, 'verified.heading')}${t(lang, 'colon')}\n${verified.map((v) => `- ${v.statement} ✓`).join('\n')}`,
      sep: SECTION,
    })
  }

  const footer = footerText(report, options)
  if (footer) units.push({ text: footer, sep: SECTION })
  return { title, units }
}

/**
 * Render a report to Markdown following docs/templates/report.md.
 * Filters by review status, `minConfidenceToPublish` and `includeTypos`;
 * rewrites `@mentions` unless `mentionUsers`; appends the hidden marker for
 * publishing modes; splits bodies above `maxLength` into numbered parts.
 */
export function renderReport(report: Report, opts: RenderOptions): RenderedReport {
  const options: JobOptions = { ...DEFAULT_JOB_OPTIONS, ...opts.options }
  const maxLength = opts.maxLength ?? DEFAULT_MAX_LENGTH
  const filtered = publishableItems(report, options)
  const { title, units } = buildUnits(report, filtered, options)

  let rewrittenMentions: string[] = []
  const neutralize = (text: string) => {
    if (options.mentionUsers) return text
    const result = neutralizeMentions(text)
    rewrittenMentions.push(...result.mentions)
    return result.text
  }
  const safeTitle = neutralize(title)
  const safeUnits = units.map((u) => ({ ...u, text: neutralize(u.text) }))
  rewrittenMentions = [...new Set(rewrittenMentions)]

  const body = `## ${safeTitle}\n\n${safeUnits.map((u, i) => (i === 0 ? u.text : u.sep + u.text)).join('')}`
  const bodySha256 = sha256Hex(body)
  const hash12 = bodySha256.slice(0, 12)
  const withMarker = opts.mode !== 'gui'
  const markdown = withMarker ? `${body}\n${hiddenMarker(report.jobId, hash12)}\n` : `${body}\n`

  const parts =
    markdown.length <= maxLength
      ? [markdown]
      : splitReport({
          title: safeTitle,
          units: safeUnits,
          maxLength,
          marker: withMarker ? (index, total) => hiddenMarker(report.jobId, hash12, { index, total }) : undefined,
        })

  return { markdown, parts, bodySha256, rewrittenMentions, omitted: filtered.omitted }
}

export function renderReportMarkdown(report: Report, opts: RenderOptions): string {
  return renderReport(report, opts).markdown
}

/** Operator summary for the GUI (never published), in the summary language. */
export function renderSummaryMarkdown(report: Report, opts: { options?: Partial<JobOptions> } = {}): string {
  const lang = report.summary.lang
  const options: JobOptions = { ...DEFAULT_JOB_OPTIONS, ...opts.options }
  const filtered = publishableItems(report, options)
  const counts = t(lang, 'summary.counts', {
    errors: filtered.errors.length,
    notation: filtered.notation.length,
    typos: filtered.typos.length,
    formal: filtered.formal.length,
    assessments: filtered.assessments.length,
  })
  const blocks = [`### ${t(lang, 'summary.heading')}`, report.summary.markdown.trim(), counts]
  const omittedCount = filtered.omitted.rejected + filtered.omitted.lowConfidence
  if (omittedCount > 0) blocks.push(`_${t(lang, 'summary.filtered', { count: omittedCount })}_`)
  return `${blocks.filter(Boolean).join('\n\n')}\n`
}
