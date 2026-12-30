/**
 * Turn the reviewer's structured code edits into real file contents for a review PR
 * (docs/06, mode 3a). Nothing here publishes: plan() builds the new files, and the
 * backend applies them only after the human confirms the planHash.
 */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'
import {
  type CodeEdit,
  codeEditShapeProblem,
  type Finding,
  type Job,
  type JobOptions,
  publishableItems,
  type Report,
} from '@corrector/core'
import { PublishError } from './context.ts'

export interface CodeFixFinding {
  id: string
  taskId: string | null
  title: string
  edits: CodeEdit[]
}

export interface CodeFixFile {
  /** Worktree-relative submission path. */
  file: string
  /** Whole patched file, committed on the review branch. */
  content: string
  /** Unified-diff preview shown in the GUI. */
  preview: string
  /** Findings whose edits changed this file. */
  findings: CodeFixFinding[]
}

const isSafeRelPath = (path: string): boolean => {
  if (isAbsolute(path) || path.includes('\0')) return false
  const parts = path.split('/')
  return parts.length > 0 && !parts.some((part) => part === '..' || part === '.')
}

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n')

/** Split a file into lines without their terminator, remembering a trailing newline. */
function splitLines(text: string): { lines: string[]; trailing: boolean } {
  const normalized = text.replace(/\r\n/g, '\n')
  const trailing = normalized.endsWith('\n')
  const lines = normalized.split('\n')
  if (trailing) lines.pop()
  return { lines, trailing }
}

function replacementLines(replacement: string): string[] {
  const normalized = replacement.replace(/\r\n/g, '\n')
  if (normalized === '') return []
  const lines = normalized.split('\n')
  // A trailing newline in the replacement is a terminator, not an extra empty line.
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function hunk(file: string, oldStart: number, oldLines: string[], newLines: string[], newStart: number): string {
  const header = `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`
  const body = [...oldLines.map((line) => `-${line}`), ...newLines.map((line) => `+${line}`)]
  return [`--- a/${file}`, `+++ b/${file}`, header, ...body].join('\n')
}

/** Apply line edits (inclusive 1-based ranges) to a text file. */
function applyLineEdits(file: string, text: string, edits: CodeEdit[]): { content: string; preview: string } {
  const { lines, trailing } = splitLines(text)
  const sorted = [...edits].sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0))
  const previews: string[] = []
  let offset = 0
  for (const edit of sorted) {
    const start = (edit.startLine ?? 1) - 1
    const end = (edit.endLine ?? edit.startLine ?? 1) - 1
    if (start > lines.length || end > lines.length) {
      throw new PublishError(`code edit for '${file}' is out of range (file has ${lines.length} lines)`, 'STEP_FAILED')
    }
    const oldLines = lines.slice(start, end + 1)
    const next = replacementLines(edit.replacement)
    // One hunk per edit, with the new-side line number shifted by earlier edits.
    previews.push(hunk(file, start + 1, oldLines, next, start + 1 + offset))
    offset += next.length - oldLines.length
  }
  // Apply from the end: earlier line numbers stay valid.
  for (const edit of [...sorted].reverse()) {
    const start = (edit.startLine ?? 1) - 1
    const end = (edit.endLine ?? edit.startLine ?? 1) - 1
    lines.splice(start, end - start + 1, ...replacementLines(edit.replacement))
  }
  const eol = eolOf(text)
  return { content: `${lines.join(eol)}${trailing ? eol : ''}`, preview: previews.join('\n') }
}

interface NotebookCell {
  source?: string | string[]
  [key: string]: unknown
}

/** Apply cell edits to a notebook, preserving its nbformat layout and cell metadata. */
function applyNotebookEdits(file: string, text: string, edits: CodeEdit[]): { content: string; preview: string } {
  let doc: { cells?: unknown[]; worksheets?: { cells?: unknown[] }[]; [key: string]: unknown }
  try {
    doc = JSON.parse(text) as typeof doc
  } catch (error) {
    throw new PublishError(`notebook '${file}' is not valid JSON: ${(error as Error).message}`, 'STEP_FAILED', [], { cause: error })
  }
  const cells: NotebookCell[] = Array.isArray(doc.cells)
    ? (doc.cells as NotebookCell[])
    : Array.isArray(doc.worksheets)
      ? doc.worksheets.flatMap((worksheet) => (Array.isArray(worksheet.cells) ? (worksheet.cells as NotebookCell[]) : []))
      : []
  if (cells.length === 0) throw new PublishError(`notebook '${file}' has no cells`, 'STEP_FAILED')
  const previews: string[] = []
  for (const edit of edits) {
    const index = (edit.cell ?? 0) - 1
    const cell = cells[index]
    if (!cell) throw new PublishError(`code edit for '${file}' targets cell ${edit.cell}, but the notebook has ${cells.length}`, 'STEP_FAILED')
    const oldSource = Array.isArray(cell.source) ? cell.source.join('') : String(cell.source ?? '')
    const normalized = edit.replacement.replace(/\r\n/g, '\n')
    const next = replacementLines(normalized)
    // Jupyter's own writer stores source as one string per line with trailing newlines.
    if (Array.isArray(cell.source)) {
      const trailing = normalized.endsWith('\n')
      cell.source = next.map((line, i) => (i === next.length - 1 ? `${line}${trailing ? '\n' : ''}` : `${line}\n`))
    } else {
      cell.source = normalized
    }
    const oldLines = oldSource.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
    previews.push([`--- a/${file} (cell ${edit.cell})`, `+++ b/${file} (cell ${edit.cell})`, ...oldLines.map((line) => `-${line}`), ...next.map((line) => `+${line}`)].join('\n'))
  }
  const trailing = text.endsWith('\n')
  const content = `${JSON.stringify(doc, null, 1)}${trailing ? '\n' : ''}`
  return { content, preview: previews.join('\n') }
}

/** The findings that a publish with these options would include and that carry code edits. */
export function codeFixFindings(report: Report, options: JobOptions): Finding[] {
  const items = publishableItems(report, options)
  return [...items.formal, ...items.errors, ...items.notation, ...items.typos].filter((f) => (f.codeEdits?.length ?? 0) > 0)
}

/**
 * Read the submission files from the snapshot worktree, apply every publishable code edit,
 * and return the complete patched files. Throws when a path, line range or cell is invalid,
 * or when edits overlap.
 */
export async function planCodeFixes(job: Job, report: Report, options: JobOptions): Promise<CodeFixFile[]> {
  const findings = codeFixFindings(report, options)
  if (findings.length === 0) return []
  const submissions = new Set(job.snapshot.files.filter((f) => f.role === 'submission').map((f) => f.path.replace(/\\/g, '/')))
  const resolveFile = (path: string): string => {
    const normalized = path.replace(/\\/g, '/')
    return normalized === 'submission' && submissions.size === 1 ? [...submissions][0]! : normalized
  }
  const byFile = new Map<string, CodeFixFinding[]>()
  const editsByFile = new Map<string, CodeEdit[]>()
  for (const finding of findings) {
    for (const edit of finding.codeEdits ?? []) {
      const file = resolveFile(edit.file)
      if (!isSafeRelPath(file)) throw new PublishError(`unsafe code edit path '${edit.file}'`, 'STEP_FAILED')
      if (!submissions.has(file)) throw new PublishError(`code edit targets '${file}', which is not a submission file`, 'STEP_FAILED')
      const shape = codeEditShapeProblem(edit)
      if (shape) throw new PublishError(`code edit for '${file}': ${shape}`, 'STEP_FAILED')
      const list = editsByFile.get(file) ?? []
      list.push(edit)
      editsByFile.set(file, list)
      const findingList = byFile.get(file) ?? []
      if (!findingList.some((f) => f.id === finding.id)) findingList.push({ id: finding.id, taskId: finding.taskId, title: finding.title, edits: [] })
      const entry = findingList.find((f) => f.id === finding.id)!
      if (!entry.edits.includes(edit)) entry.edits.push(edit)
      byFile.set(file, findingList)
    }
  }

  const root = resolve(job.snapshot.worktreePath)
  let rootReal: string
  try {
    rootReal = await realpath(root)
  } catch (error) {
    throw new PublishError(`cannot open the submission worktree: ${(error as Error).message}`, 'NOT_FOUND', [], { cause: error })
  }
  const out: CodeFixFile[] = []
  for (const [file, unsorted] of [...editsByFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const notebookFile = file.toLowerCase().endsWith('.ipynb')
    const edits = [...unsorted].sort((a, b) => (notebookFile ? (a.cell ?? 0) - (b.cell ?? 0) : (a.startLine ?? 0) - (b.startLine ?? 0)))
    const absolute = resolve(root, file)
    if (!(absolute === root || absolute.startsWith(`${root}${sep}`))) {
      throw new PublishError(`code edit path '${file}' escapes the worktree`, 'STEP_FAILED')
    }
    let text: string
    try {
      const info = await lstat(absolute)
      if (!info.isFile()) throw new Error(info.isSymbolicLink() ? 'it is a symbolic link' : 'it is not a regular file')
      const real = await realpath(absolute)
      if (!(real === rootReal || real.startsWith(`${rootReal}${sep}`))) throw new Error('it links outside the worktree')
      text = await readFile(real, 'utf8')
    } catch (error) {
      throw new PublishError(`cannot read submission file '${file}': ${(error as Error).message}`, 'NOT_FOUND', [], { cause: error })
    }
    // Line and cell edits cannot be mixed in one file; the tools already enforce the mode.
    if (notebookFile && edits.some((e) => e.cell === undefined)) {
      throw new PublishError(`notebook '${file}' can only be edited by cell`, 'STEP_FAILED')
    }
    if (!notebookFile && edits.some((e) => e.cell !== undefined)) {
      throw new PublishError(`'${file}' is not a notebook: use startLine/endLine`, 'STEP_FAILED')
    }
    for (let i = 1; i < edits.length; i++) {
      const a = edits[i - 1]!
      const b = edits[i]!
      if (notebookFile && a.cell === b.cell) throw new PublishError(`two edits target cell ${a.cell} of '${file}'`, 'STEP_FAILED')
      if (!notebookFile && b.startLine! <= a.endLine!) {
        throw new PublishError(`code edits overlap in '${file}' (lines ${a.startLine}-${a.endLine} and ${b.startLine}-${b.endLine})`, 'STEP_FAILED')
      }
    }
    const applied = notebookFile ? applyNotebookEdits(file, text, edits) : applyLineEdits(file, text, edits)
    if (applied.content === text) continue
    out.push({ file, content: applied.content, preview: applied.preview, findings: byFile.get(file) ?? [] })
  }
  return out
}

export function codeFixSummary(files: readonly CodeFixFile[]): string[] {
  return files.map((f) => {
    const tasks = f.findings.map((x) => (x.taskId ? `${x.taskId}) ${x.title}` : x.title).replace(/\s+/g, ' ').trim()).join('; ')
    return `\`${f.file}\` (${f.findings.length} finding${f.findings.length === 1 ? '' : 's'}): ${tasks}`
  })
}
