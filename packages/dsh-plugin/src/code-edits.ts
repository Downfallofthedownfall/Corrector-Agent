/**
 * Validation of `Finding.codeEdits` against the actual submission files. The model may
 * only propose edits for programming submissions; line ranges and notebook cells are
 * checked here before they can reach a publish plan (docs/04, docs/06).
 */
import { readFile } from 'node:fs/promises'
import { codeEditShapeProblem, type FindingFields, type Job } from '@corrector/core'
import type { DomainPack } from '@corrector/domain-packs'
import { isNotebookPath, parseNotebook } from './notebook.ts'
import type { JobWorkspace } from './store.ts'

export interface CodeEditCheck {
  /** Fields with `file: 'submission'` replaced by the actual submission path. */
  fields: FindingFields
  errors: string[]
  warnings: string[]
}

export function lineCount(text: string): number {
  if (text === '') return 0
  const normalized = text.replace(/\r\n/g, '\n')
  return normalized.split('\n').length - (normalized.endsWith('\n') ? 1 : 0)
}

/** Resolve the `submission` alias and check one edit against the file it names. */
async function checkOne(
  ws: JobWorkspace,
  job: Job,
  edit: NonNullable<FindingFields['codeEdits']>[number],
  where: string,
): Promise<{ file?: string; errors: string[] }> {
  const errors: string[] = []
  const shape = codeEditShapeProblem(edit)
  if (shape) return { errors: [`${where}: ${shape}`] }

  const submissions = job.snapshot.files.filter((f) => f.role === 'submission').map((f) => f.path.replace(/\\/g, '/'))
  let file = edit.file.replace(/\\/g, '/')
  if (file === 'submission') {
    if (submissions.length !== 1) {
      return { errors: [`${where}: \`file: "submission"\` is ambiguous (${submissions.length} submission files); use the actual path`] }
    }
    file = submissions[0]!
  }
  if (!submissions.includes(file)) {
    errors.push(`${where}: '${file}' is not a submission file (submission files: ${submissions.join(', ') || '(none)'})`)
    return { errors }
  }

  let absolute: string
  let content: string
  try {
    absolute = await ws.resolveInWorktree(job, file)
    content = await readFile(absolute, 'utf8')
  } catch (error) {
    return { errors: [`${where}: cannot read '${file}': ${(error as Error).message}`] }
  }

  if (isNotebookPath(file)) {
    if (edit.cell === undefined) {
      return { file, errors: [`${where}: a notebook edit needs \`cell\` (1-based cell number), not startLine/endLine`] }
    }
    try {
      const notebook = parseNotebook(content, file)
      if (edit.cell > notebook.cells.length) {
        return { file, errors: [`${where}: cell ${edit.cell} is out of range 1..${notebook.cells.length}`] }
      }
    } catch (error) {
      return { file, errors: [`${where}: ${(error as Error).message}`] }
    }
    return { file, errors }
  }

  if (edit.cell !== undefined) {
    return { file, errors: [`${where}: \`cell\` is only for notebooks; use startLine/endLine for '${file}'`] }
  }
  if (edit.startLine === undefined || edit.endLine === undefined) {
    return { file, errors: [`${where}: needs startLine and endLine`] }
  }
  const total = lineCount(content)
  // total + 1 allows appending after the last line.
  if (edit.startLine > total + 1 || edit.endLine > total + 1) {
    return { file, errors: [`${where}: lines ${edit.startLine}-${edit.endLine} are out of range (file has ${total} lines; append after line ${total})`] }
  }
  return { file, errors }
}

/**
 * Shape + file checks, and canonical paths in `fields`. Set `strict` to report edits
 * for a non-programming pack as errors (used by the tools and finalize).
 */
export async function validateCodeEdits(
  ws: JobWorkspace,
  job: Job,
  pack: DomainPack | undefined,
  fields: FindingFields,
  opts: { strict?: boolean } = {},
): Promise<CodeEditCheck> {
  const edits = fields.codeEdits
  if (!edits || edits.length === 0) return { fields, errors: [], warnings: [] }
  const errors: string[] = []
  const warnings: string[] = []
  if (!pack?.manifest.allowSubmissionCode) {
    const problem = 'code edits are only allowed for domain packs that allow submission code (e.g. programming)'
    if (opts.strict ?? true) errors.push(problem)
    else warnings.push(problem)
    return { fields, errors, warnings }
  }

  const resolved = []
  for (const [i, edit] of edits.entries()) {
    const result = await checkOne(ws, job, edit, `codeEdits[${i}]`)
    errors.push(...result.errors)
    if (!result.file || result.errors.length > 0) continue
    resolved.push({ ...edit, file: result.file })
  }
  // Overlapping line ranges in one file would make the applied result depend on order.
  const byFile = new Map<string, { start: number; end: number; index: number }[]>()
  for (const [i, edit] of resolved.entries()) {
    if (edit.cell !== undefined) continue
    const list = byFile.get(edit.file) ?? []
    list.push({ start: edit.startLine!, end: edit.endLine!, index: i })
    byFile.set(edit.file, list)
  }
  for (const [file, list] of byFile) {
    list.sort((a, b) => a.start - b.start || a.end - b.end)
    for (let i = 1; i < list.length; i++) {
      const previous = list[i - 1]!
      const current = list[i]!
      if (current.start <= previous.end) {
        errors.push(`codeEdits[${current.index}] overlaps codeEdits[${previous.index}] in '${file}'`)
      }
    }
  }
  const seenCells = new Set<string>()
  for (const [i, edit] of resolved.entries()) {
    if (edit.cell === undefined) continue
    const key = `${edit.file}#${edit.cell}`
    if (seenCells.has(key)) errors.push(`codeEdits[${i}] edits the same cell twice (${edit.file} cell ${edit.cell})`)
    seenCells.add(key)
  }
  return { fields: { ...fields, codeEdits: resolved }, errors, warnings }
}
