import type { FeedbackTarget, RepoRef } from '@corrector/core'

/** "12" → 12; anything that is not a whole number ≥ 1 (empty, "0", "1.5", "-3") → null. */
export function parsePositiveInt(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

export function sameRepo(a: RepoRef | null, b: RepoRef | null): boolean {
  if (!a || !b) return a === b
  if (a.kind !== b.kind) return false
  if (a.kind === 'upload') return true
  if (a.kind === 'local') return b.kind === 'local' && (a.ref ?? '') === (b.ref ?? '') && a.path === b.path
  return b.kind === 'github' && (a.ref ?? '') === (b.ref ?? '') && a.owner === b.owner && a.repo === b.repo
}

/**
 * Relative paths of browser-selected files. A folder picker reports
 * `webkitRelativePath` with the folder itself as the first segment; strip that
 * shared root so the uploaded snapshot starts inside the chosen folder.
 */
export function uploadPaths(files: readonly { name: string; webkitRelativePath?: string }[]): string[] {
  const raw = files.map((file) => (file.webkitRelativePath || file.name).replace(/\\/g, '/'))
  const roots = new Set(raw.map((path) => path.split('/')[0]))
  if (raw.length > 0 && raw.every((path) => path.includes('/')) && roots.size === 1) {
    return raw.map((path) => path.split('/').slice(1).join('/'))
  }
  return raw
}

export interface FileSelection {
  submission: string
  assignment: string
}

/**
 * Mark `path` as the submission or the assignment sheet. One file cannot be both:
 * choosing it for one role clears it from the other.
 */
export function assignFile(current: FileSelection, path: string, role: keyof FileSelection): FileSelection {
  const other: keyof FileSelection = role === 'submission' ? 'assignment' : 'submission'
  return { ...current, [role]: path, [other]: current[other] === path ? '' : current[other] } as FileSelection
}

/** Why the target cannot be used yet, as a UI string key; null when it is complete. */
export function targetProblem(target: FeedbackTarget): 'mode.titleRequired' | null {
  if (target.mode === 'issue' && target.action === 'create' && !target.title.trim()) return 'mode.titleRequired'
  return null
}
