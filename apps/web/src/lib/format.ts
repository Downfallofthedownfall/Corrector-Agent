import { basename, type Job, type Lang } from '@corrector/core'

export function repoLabel(job: Job, uploadedLabel = 'Uploaded files'): string {
  const repo = job.input.repo
  if (repo.kind === 'github') return `${repo.owner}/${repo.repo}`
  if (repo.kind === 'upload') return uploadedLabel
  return basename(repo.path)
}

export function submissionPath(job: Job): string {
  return 'path' in job.input.submission ? job.input.submission.path : job.input.submission.dir
}

export function jobTitle(job: Job): string {
  if (job.input.repo.kind === 'upload') {
    const first = job.snapshot.files.find((file) => file.role === 'submission')?.path
    if (first) return basename(first)
  }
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

/** Human-readable byte count, e.g. "12.4 MB". */
export function formatBytes(bytes: number, lang: Lang = 'en'): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const text = unit === 0 ? String(Math.round(value)) : new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value)
  return `${text} ${units[unit]}`
}

export const ACTIVE_STATUSES = new Set(['queued', 'running', 'awaiting-input', 'publishing'])
