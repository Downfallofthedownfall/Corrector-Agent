import { basename, type Job, type Lang } from '@corrector/core'

export function repoLabel(job: Job): string {
  return job.input.repo.kind === 'github' ? `${job.input.repo.owner}/${job.input.repo.repo}` : basename(job.input.repo.path)
}

export function submissionPath(job: Job): string {
  return 'path' in job.input.submission ? job.input.submission.path : job.input.submission.dir
}

export function jobTitle(job: Job): string {
  return basename(submissionPath(job)) || submissionPath(job)
}

/** "3 min ago", "vor 2 Std.", "2 小时前"; dates older than a week print as a date. */
export function relativeTime(lang: Lang, iso: string, now = Date.now()): string {
  const then = Date.parse(iso)
  const seconds = Math.round((then - now) / 1000)
  const abs = Math.abs(seconds)
  if (abs > 7 * 86_400) return new Date(then).toLocaleDateString(lang)
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' })
  if (abs < 60) return rtf.format(seconds, 'second')
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute')
  if (abs < 86_400) return rtf.format(Math.round(seconds / 3600), 'hour')
  return rtf.format(Math.round(seconds / 86_400), 'day')
}

export function duration(start?: string, end?: string, now = Date.now()): string {
  if (!start) return ''
  const ms = (end ? Date.parse(end) : now) - Date.parse(start)
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`
}

export const ACTIVE_STATUSES = new Set(['queued', 'running', 'awaiting-input', 'publishing'])
