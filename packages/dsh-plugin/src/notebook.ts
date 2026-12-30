/**
 * Jupyter notebooks are plain JSON text. Their cells, code and outputs can be read by
 * the model directly, so a programming submission that is a notebook must never go
 * through page rendering or OCR (docs/02 "阶段 1", docs/domain-packs "programming").
 *
 * The rendered transcript is also what `codeEdits.cell` refers to: cell numbers are
 * 1-based over every cell (markdown and code), exactly as printed here.
 */
import { basename } from 'node:path'
import { CorrectorToolError } from './errors.ts'

export interface NotebookCell {
  /** 1-based, over every cell. */
  index: number
  type: 'code' | 'markdown' | 'raw' | 'heading' | 'unknown'
  source: string
  execCount?: number
  outputs: NotebookOutput[]
}

export interface NotebookOutput {
  kind: 'stream' | 'result' | 'display' | 'error' | 'unknown'
  stream?: string
  /** Plain text, LaTeX or Markdown representation. */
  text?: string
  latex?: string
  markdown?: string
  /** Image MIME types and their decoded byte length (never embedded in the text). */
  images?: { mimeType: string; bytes: number }[]
  traceback?: string
}

export interface Notebook {
  format: number | null
  cells: NotebookCell[]
}

export interface RenderedNotebook {
  text: string
  cellCount: number
  codeCells: number
  imageOutputs: number
  truncated: boolean
}

/** How much of one output / of the whole notebook is shown to the model. */
const MAX_OUTPUT = 20_000
const MAX_TEXT = 200_000

const IMAGE_MIME = /^image\/(png|jpeg|jpg|gif|webp|svg\+xml)$/i

const textOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : '')).join('')
  return value === undefined || value === null ? '' : String(value)
}

const truncate = (text: string, max: number): { text: string; truncated: boolean } =>
  text.length > max ? { text: `${text.slice(0, max)}\n… [truncated]`, truncated: true } : { text, truncated: false }

function cellType(value: unknown): NotebookCell['type'] {
  switch (value) {
    case 'code':
    case 'markdown':
    case 'raw':
    case 'heading':
      return value
    default:
      return 'unknown'
  }
}

function readOutput(raw: Record<string, unknown>): NotebookOutput {
  const outputType = String(raw.output_type ?? '')
  if (outputType === 'stream') {
    return { kind: 'stream', stream: String(raw.name ?? 'stdout'), text: textOf(raw.text) }
  }
  if (outputType === 'error') {
    const traceback = Array.isArray(raw.traceback) ? raw.traceback.map((line) => String(line)).join('\n') : ''
    return {
      kind: 'error',
      text: `${String(raw.ename ?? 'Error')}: ${String(raw.evalue ?? '')}`.trim(),
      ...(traceback ? { traceback } : {}),
    }
  }
  if (outputType === 'execute_result' || outputType === 'display_data') {
    const data = (raw.data ?? {}) as Record<string, unknown>
    const images: { mimeType: string; bytes: number }[] = []
    for (const [mimeType, value] of Object.entries(data)) {
      if (!IMAGE_MIME.test(mimeType)) continue
      const encoded = textOf(value)
      // base64 length → bytes, without decoding the payload into the transcript.
      const bytes = Math.floor((encoded.length * 3) / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0)
      images.push({ mimeType, bytes: Math.max(0, bytes) })
    }
    const text = textOf(data['text/plain'])
    const latex = textOf(data['text/latex'])
    const markdown = textOf(data['text/markdown'])
    return {
      kind: outputType === 'execute_result' ? 'result' : 'display',
      ...(text ? { text } : {}),
      ...(latex ? { latex } : {}),
      ...(markdown ? { markdown } : {}),
      ...(images.length > 0 ? { images } : {}),
    }
  }
  return { kind: 'unknown' }
}

/** Parse an .ipynb JSON document (nbformat 4 flat cells, or nbformat 3 worksheets). */
export function parseNotebook(json: string, path = 'notebook.ipynb'): Notebook {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (error) {
    throw new CorrectorToolError(`${path} is not a readable Jupyter notebook: ${(error as Error).message}`, 'EXTRACT_FAILED', { cause: error })
  }
  if (!raw || typeof raw !== 'object') {
    throw new CorrectorToolError(`${path} is not a readable Jupyter notebook`, 'EXTRACT_FAILED')
  }
  const doc = raw as { nbformat?: unknown; cells?: unknown; worksheets?: unknown }
  let cells: unknown[] = []
  if (Array.isArray(doc.cells)) cells = doc.cells
  else if (Array.isArray(doc.worksheets)) {
    cells = doc.worksheets.flatMap((worksheet) => {
      const ws = worksheet as { cells?: unknown }
      return Array.isArray(ws.cells) ? ws.cells : []
    })
  }
  if (cells.length === 0) throw new CorrectorToolError(`${path} has no notebook cells`, 'EXTRACT_FAILED')
  return {
    format: typeof doc.nbformat === 'number' ? doc.nbformat : null,
    cells: cells.map((entry, i) => {
      const cell = (entry ?? {}) as Record<string, unknown>
      const outputs = Array.isArray(cell.outputs) ? cell.outputs.map((o) => readOutput((o ?? {}) as Record<string, unknown>)) : []
      return {
        index: i + 1,
        type: cellType(cell.cell_type),
        source: textOf(cell.source).replace(/\r\n/g, '\n'),
        ...(typeof cell.execution_count === 'number' ? { execCount: cell.execution_count } : {}),
        outputs,
      }
    }),
  }
}

function renderOutput(output: NotebookOutput): string[] {
  if (output.kind === 'stream') return [`--- output (${output.stream ?? 'stdout'}) ---`, output.text ?? '']
  if (output.kind === 'error') {
    return [`--- output (error) ---`, output.text ?? '', ...(output.traceback ? [output.traceback] : [])]
  }
  const lines = [`--- output (${output.kind}) ---`]
  if (output.markdown) lines.push(output.markdown)
  else if (output.latex) lines.push(`LaTeX: ${output.latex}`)
  else if (output.text) lines.push(output.text)
  if (output.markdown && output.text && output.text !== output.markdown) lines.push(`plain: ${output.text}`)
  for (const image of output.images ?? []) lines.push(`[${image.mimeType} output: ${image.bytes} bytes; not shown]`)
  return lines
}

/** Render a notebook as a cell-by-cell transcript the model reads directly. */
export function renderNotebook(nb: Notebook, path = 'notebook.ipynb'): RenderedNotebook {
  const blocks: string[] = [
    `# Jupyter notebook: ${basename(path)} (nbformat ${nb.format ?? '?'}, ${nb.cells.length} cells)`,
    '# Cell numbers below are 1-based; codeEdits address a notebook cell with `cell`.',
  ]
  let truncated = false
  let imageOutputs = 0
  let codeCells = 0
  let size = blocks.join('\n\n').length
  for (const cell of nb.cells) {
    if (cell.type === 'code') codeCells++
    const head = [`=== cell ${cell.index} (${cell.type}) ===`]
    if (cell.execCount !== undefined) head.push(`[execution_count ${cell.execCount}]`)
    const body = [cell.source.trimEnd()]
    for (const output of cell.outputs) {
      imageOutputs += output.images?.length ?? 0
      const clipped = truncate(renderOutput(output).join('\n'), MAX_OUTPUT)
      truncated ||= clipped.truncated
      body.push(clipped.text)
    }
    const block = [...head, ...body].join('\n')
    if (size + block.length + 2 > MAX_TEXT) {
      truncated = true
      blocks.push(`… [notebook truncated after cell ${cell.index - 1}]`)
      break
    }
    blocks.push(block)
    size += block.length + 2
  }
  return {
    text: blocks.join('\n\n'),
    cellCount: nb.cells.length,
    codeCells,
    imageOutputs,
    truncated,
  }
}

export function isNotebookPath(path: string): boolean {
  return path.toLowerCase().endsWith('.ipynb')
}
