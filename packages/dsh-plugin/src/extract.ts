import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import type { Job } from '@corrector/core'
import { run, runChecked } from '@corrector/runner'
import type { Config } from './config.ts'
import { type OcrDocument, type OcrPage, type OcrRegion, recognizeDocument } from './deepseek-ocr.ts'
import { CorrectorToolError } from './errors.ts'
import { isNotebookPath, parseNotebook, renderNotebook } from './notebook.ts'
import type { JobWorkspace } from './store.ts'

export type FileRole = 'submission' | 'assignment' | 'reference'

export interface ResolvedFile {
  /** Worktree-relative path. */
  path: string
  absolute: string
  kind: 'pdf' | 'text' | 'image'
  mediaType: string
}

const TEXT_EXT = new Set([
  '.md', '.markdown', '.tex', '.txt', '.rst', '.html', '.htm', '.xml', '.py', '.js', '.mjs', '.ts', '.java', '.c', '.cpp', '.h', '.hpp',
  '.rs', '.go', '.r', '.jl', '.m', '.sh', '.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.csv', '.ipynb',
])
const IMAGE_EXT: Record<string, ImageMediaType> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp'

export function isPdfPath(path: string): boolean {
  return extname(path).toLowerCase() === '.pdf'
}

export function isImagePath(path: string): boolean {
  return IMAGE_EXT[extname(path).toLowerCase()] !== undefined
}

/** Whether the file is read as text (source code, prose, notebooks) instead of rendered. */
export function isTextPath(path: string): boolean {
  return TEXT_EXT.has(extname(path).toLowerCase())
}

/** Media type of an image file by extension (rendered pages and crops are PNG). */
export function imageMediaType(path: string): ImageMediaType | undefined {
  return IMAGE_EXT[extname(path).toLowerCase()]
}

function classify(path: string): Pick<ResolvedFile, 'kind' | 'mediaType'> {
  const ext = extname(path).toLowerCase()
  if (ext === '.pdf') return { kind: 'pdf', mediaType: 'application/pdf' }
  if (IMAGE_EXT[ext]) return { kind: 'image', mediaType: IMAGE_EXT[ext] }
  if (TEXT_EXT.has(ext)) return { kind: 'text', mediaType: ext === '.tex' ? 'text/x-tex' : ext === '.md' ? 'text/markdown' : 'text/plain' }
  throw new CorrectorToolError(`unsupported file type '${ext || path}'`, 'FILE_TYPE_UNSUPPORTED')
}

/** Resolve a role (first snapshot file with that role) or a worktree path. */
export async function resolveInput(ws: JobWorkspace, job: Job, target: { role?: FileRole; path?: string }): Promise<ResolvedFile> {
  let path = target.path
  if (!path) {
    const role = target.role ?? 'submission'
    const files = job.snapshot.files.filter((f) => f.role === role)
    if (files.length === 0) throw new CorrectorToolError(`the job has no ${role} file`, 'FILE_NOT_FOUND')
    if (files.length > 1 && role === 'reference') {
      throw new CorrectorToolError(`several reference files exist; pass \`path\` (${files.map((f) => f.path).join(', ')})`, 'FILE_NOT_FOUND')
    }
    path = files[0]!.path
  }
  const absolute = await ws.resolveInWorktree(job, path)
  if ((await stat(absolute)).isDirectory()) throw new CorrectorToolError(`'${path}' is a directory; use corrector_list_files`, 'FILE_TYPE_UNSUPPORTED')
  return { path: path.replace(/\\/g, '/'), absolute, ...classify(path) }
}

const cacheKey = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 12)

/** Extract the text of a PDF once (pdftotext -layout) and split it on form feeds. */
export async function pdfPages(ws: JobWorkspace, cfg: Config, file: ResolvedFile, signal?: AbortSignal): Promise<string[]> {
  const cache = ws.path('text', `${cacheKey(file.path)}.txt`)
  let text: string
  if (existsSync(cache)) text = await readFile(cache, 'utf8')
  else {
    const [bin, ...pre] = cfg.binaries.pdftotext
    const result = await run({ argv: [bin!, ...pre, '-layout', '-enc', 'UTF-8', file.absolute, '-'], timeoutMs: 60_000, signal })
    if (result.exitCode !== 0) {
      throw new CorrectorToolError(`pdftotext failed: ${result.stderr.trim() || `exit ${result.exitCode}`}`, 'EXTRACT_FAILED')
    }
    text = result.stdout
    await ws.writeText(ws.rel(cache), text)
  }
  const pages = text.split('\f')
  if (pages.length > 1 && pages[pages.length - 1]!.trim() === '') pages.pop()
  return pages
}

/**
 * Normalize the page selection of corrector_render_pages / corrector_extract_text.
 * Models often send ["1, 2, 3"] or ["1"] instead of [1, 2, 3]; accept numbers,
 * numeric strings, comma/space lists, inclusive ranges and "all", and reject
 * anything else with a message the model can act on.
 */
export function parsePagesInput(value: unknown): number[] | 'all' {
  const parts = Array.isArray(value) ? value : [value]
  const invalid = (detail: string): never => {
    throw new CorrectorToolError(`pages: ${detail}; use page numbers like [1, 2, 3], "1,2,3", "1-6" or "all"`, 'INVALID_PAGES')
  }
  const pages: number[] = []
  for (const part of parts) {
    if (typeof part === 'string' && part.trim().toLowerCase() === 'all') return 'all'
    const tokens =
      typeof part === 'number'
        ? [String(part)]
        : typeof part === 'string'
          ? part.replace(/\s*[-–]\s*/g, '-').split(/[,;\s]+/)
          : invalid(`expected a number or string, got ${JSON.stringify(part) ?? String(part)}`)
    for (const token of tokens) {
      if (token.length === 0) continue
      const range = /^(\d+)\s*[-–]\s*(\d+)$/.exec(token)
      if (range) {
        const from = Number(range[1])
        const to = Number(range[2])
        if (to < from) invalid(`range "${token}" is descending (write ${to}-${from})`)
        if (to - from > 1000) invalid(`range "${token}" is too large (pass the pages you need, or "all")`)
        for (let page = from; page <= to; page++) pages.push(page)
        continue
      }
      if (!/^\d+$/.test(token)) invalid(`"${token}" is not a page number`)
      pages.push(Number(token))
    }
  }
  if (pages.length === 0) invalid('no page numbers given')
  for (const page of pages) if (!Number.isInteger(page) || page < 1) invalid(`${page} is not a positive integer`)
  return [...new Set(pages)].sort((a, b) => a - b)
}

function selectPages(total: number, pages: number[] | 'all' | undefined): number[] {
  if (pages === undefined || pages === 'all') return Array.from({ length: total }, (_, i) => i + 1)
  for (const p of pages) {
    if (!Number.isInteger(p) || p < 1 || p > total) {
      throw new CorrectorToolError(`page ${p} is out of range 1..${total}`, 'PAGE_OUT_OF_RANGE')
    }
  }
  return [...new Set(pages)].sort((a, b) => a - b)
}

export interface ExtractTextResult {
  path: string
  mediaType: string
  kind: 'pdf' | 'text' | 'image' | 'notebook'
  pageCount: number | null
  /** Line count of a text file; null for PDFs, images and notebooks. */
  lineCount: number | null
  /** Cell count of a notebook. */
  cellCount?: number
  text: string
  truncated: boolean
}

const MAX_TEXT = 200_000

/** Injectable network access (tests). */
export interface ExtractDeps {
  fetch?: typeof fetch | undefined
  env?: NodeJS.ProcessEnv | undefined
}

/** DeepSeek OCR of a whole document, cached per file in ocr/ (pages are billed once). */
export async function ocrDocument(ws: JobWorkspace, cfg: Config, file: ResolvedFile, signal?: AbortSignal, deps: ExtractDeps = {}): Promise<OcrDocument> {
  if (cfg.ocr.adapter !== 'deepseek') {
    throw new CorrectorToolError("OCR text needs ocr.adapter: 'deepseek'", 'OCR_UNAVAILABLE')
  }
  const cache = ws.path('ocr', `${cacheKey(file.path)}.${cfg.ocr.deepseek.purpose}.json`)
  if (existsSync(cache)) return JSON.parse(await readFile(cache, 'utf8')) as OcrDocument
  const doc = await recognizeDocument(file.absolute, cfg.ocr.deepseek, { signal, fetch: deps.fetch, env: deps.env })
  await ws.writeJson(ws.rel(cache), doc)
  return doc
}

function formatOcrPage(p: OcrPage): string {
  const regions = p.regions.map((r) => `  [${r.label}] bbox=[${r.bbox.map((v) => v.toFixed(3)).join(', ')}]`)
  return [`=== page ${p.page} (OCR${p.finishReason === 'length' ? ', truncated by the recognizer' : ''}) ===`, p.text, ...(regions.length ? ['layout:', ...regions] : [])].join('\n')
}

/** Number the lines of a source file, so findings and codeEdits can cite them. */
export function numberedLines(text: string): { text: string; lineCount: number } {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return { text: lines.map((line, i) => `${i + 1}\t${line}`).join('\n'), lineCount: lines.length }
}

export async function extractText(
  ws: JobWorkspace,
  cfg: Config,
  job: Job,
  target: { role?: FileRole; path?: string; pages?: number[] | 'all'; source?: 'text-layer' | 'ocr'; lineNumbers?: boolean },
  signal?: AbortSignal,
  deps: ExtractDeps = {},
): Promise<ExtractTextResult> {
  const file = await resolveInput(ws, job, target)
  if (file.kind === 'text') {
    const raw = await readFile(file.absolute, 'utf8')
    if (isNotebookPath(file.path)) {
      const notebook = renderNotebook(parseNotebook(raw, file.path), file.path)
      return {
        path: file.path,
        mediaType: 'application/x-ipynb+json',
        kind: 'notebook',
        pageCount: null,
        lineCount: null,
        cellCount: notebook.cellCount,
        text: notebook.text,
        truncated: notebook.truncated,
      }
    }
    if (target.lineNumbers) {
      const numbered = numberedLines(raw)
      return {
        path: file.path,
        mediaType: file.mediaType,
        kind: 'text',
        pageCount: null,
        lineCount: numbered.lineCount,
        text: numbered.text.slice(0, MAX_TEXT),
        truncated: numbered.text.length > MAX_TEXT,
      }
    }
    return {
      path: file.path,
      mediaType: file.mediaType,
      kind: 'text',
      pageCount: null,
      lineCount: raw.length === 0 ? 0 : raw.replace(/\r\n/g, '\n').split('\n').length - (raw.endsWith('\n') ? 1 : 0),
      text: raw.slice(0, MAX_TEXT),
      truncated: raw.length > MAX_TEXT,
    }
  }
  if (target.source === 'ocr') {
    const doc = await ocrDocument(ws, cfg, file, signal, deps)
    const wanted = selectPages(doc.pages.length, target.pages)
    const text = wanted.map((p) => formatOcrPage(doc.pages[p - 1]!)).join('\n\n')
    return {
      path: file.path,
      mediaType: file.mediaType,
      kind: file.kind,
      pageCount: doc.pageCount,
      lineCount: null,
      text: text.slice(0, MAX_TEXT),
      truncated: text.length > MAX_TEXT,
    }
  }
  if (file.kind === 'image') {
    throw new CorrectorToolError("images have no text layer; use corrector_render_pages or source: 'ocr'", 'FILE_TYPE_UNSUPPORTED')
  }
  const pages = await pdfPages(ws, cfg, file, signal)
  const wanted = selectPages(pages.length, target.pages)
  const text = wanted.map((p) => `=== page ${p} ===\n${pages[p - 1]!.trimEnd()}`).join('\n\n')
  return {
    path: file.path,
    mediaType: file.mediaType,
    kind: 'pdf',
    pageCount: pages.length,
    lineCount: null,
    text: text.slice(0, MAX_TEXT),
    truncated: text.length > MAX_TEXT,
  }
}

export interface RenderedPage {
  page: number
  /** Job-relative image path: a rendered PNG, or a copy of an image input (absent when DeepSeek OCR replaced rendering). */
  image?: string
  dpi: number
  /** Present when the model has no vision and OCR was used. */
  ocrText?: string
}

/** Run tasks with at most `limit` in flight, keeping input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}

function overlaps(a: OcrRegion['bbox'], b: OcrRegion['bbox']): boolean {
  return a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
}

export interface RenderResult {
  path: string
  pageCount: number
  pages: RenderedPage[]
  ocr: boolean
}

const pageName = (page: number) => `p-${String(page).padStart(3, '0')}`

async function renderOne(cfg: Config, pdf: string, page: number, dpi: number, outBase: string, signal?: AbortSignal, region?: { x: number; y: number; w: number; h: number }) {
  const [bin, ...pre] = cfg.binaries.pdftoppm
  const argv = [bin!, ...pre, '-r', String(dpi), '-png', '-f', String(page), '-l', String(page)]
  if (region) argv.push('-x', String(region.x), '-y', String(region.y), '-W', String(region.w), '-H', String(region.h))
  argv.push('-singlefile', pdf, outBase)
  try {
    await runChecked({ argv, timeoutMs: 120_000, signal })
  } catch (error) {
    throw new CorrectorToolError(`pdftoppm failed for page ${page}: ${(error as Error).message}`, 'RENDER_FAILED', { cause: error })
  }
  if (!existsSync(`${outBase}.png`)) throw new CorrectorToolError(`pdftoppm produced no image for page ${page}`, 'RENDER_FAILED')
}

async function ocrImage(cfg: Config, image: string, signal?: AbortSignal): Promise<string> {
  if (cfg.ocr.adapter !== 'command' || cfg.ocr.command.length === 0) {
    throw new CorrectorToolError('the model has no vision and no OCR adapter is configured', 'OCR_UNAVAILABLE')
  }
  const [bin, ...pre] = cfg.ocr.command
  const result = await runChecked({ argv: [bin!, ...pre, image], timeoutMs: 120_000, signal })
  return result.stdout.trim()
}

export async function renderPages(
  ws: JobWorkspace,
  cfg: Config,
  job: Job,
  target: { role?: FileRole; path?: string; pages?: number[] | 'all'; quality: 'overview' | 'detail' },
  signal?: AbortSignal,
  deps: ExtractDeps = {},
): Promise<RenderResult> {
  const file = await resolveInput(ws, job, target)
  const role = target.role ?? 'submission'
  const dirKey = target.path ? `file-${cacheKey(file.path)}` : role
  const limitPages = (count: number) => {
    const max = cfg.render.maxPagesPerCall
    if (count > max) {
      throw new CorrectorToolError(
        `at most ${max} pages per call (asked for ${count}); request them in batches, e.g. "1-${max}" then "${max + 1}-${count}"`,
        'TOO_MANY_PAGES',
      )
    }
  }

  // Text is read, not looked at: source files, prose and notebooks must never be
  // rendered to page images or sent to OCR (docs/02 "阶段 1").
  if (file.kind === 'text') {
    throw new CorrectorToolError(
      `'${file.path}' is a text file${isNotebookPath(file.path) ? ' (Jupyter notebook)' : ''}: read it with corrector_extract_text` +
        `${isNotebookPath(file.path) ? ' (cells, code and outputs are returned as text)' : ' (lineNumbers: true for source code)'}. ` +
        'Page rendering is only for PDFs and images.',
      'VISION_NOT_NEEDED',
    )
  }

  // Without vision, DeepSeek OCR reads the document directly: no page images are needed.
  if (!cfg.vision && cfg.ocr.adapter === 'deepseek') {
    const doc = await ocrDocument(ws, cfg, file, signal, deps)
    const wanted = selectPages(doc.pages.length, target.pages)
    limitPages(wanted.length)
    await ws.markOcrPages(wanted.map((p) => `${role}:${p}`))
    return {
      path: file.path,
      pageCount: doc.pageCount,
      pages: wanted.map((p) => ({ page: p, dpi: 0, ocrText: formatOcrPage(doc.pages[p - 1]!) })),
      ocr: true,
    }
  }
  if (file.kind === 'image') {
    // Images are their own single page. Copy it into the job directory: images are
    // delivered (and queued for the next turn) from there, like rendered pages.
    selectPages(1, target.pages)
    const image = `images/${cacheKey(file.path)}${extname(file.path).toLowerCase()}`
    if (!existsSync(ws.path(image))) {
      await mkdir(ws.path('images'), { recursive: true })
      await copyFile(file.absolute, ws.path(image))
    }
    const page: RenderedPage = { page: 1, image, dpi: 0 }
    if (!cfg.vision) {
      page.ocrText = await ocrImage(cfg, ws.path(image), signal)
      await ws.markOcrPages([`${role}:1`])
    }
    return { path: file.path, pageCount: 1, pages: [page], ocr: !cfg.vision }
  }
  if (file.kind !== 'pdf') throw new CorrectorToolError('only PDFs and images can be rendered', 'FILE_TYPE_UNSUPPORTED')
  const total = (await pdfPages(ws, cfg, file, signal)).length
  const wanted = selectPages(total, target.pages)
  limitPages(wanted.length)
  const dpi = target.quality === 'detail' ? cfg.render.detailDpi : cfg.render.overviewDpi
  const subdir = target.quality === 'detail' ? `pages/${dirKey}/detail` : `pages/${dirKey}`
  await mkdir(ws.path(subdir), { recursive: true })
  const pages = await mapLimit(wanted, cfg.concurrency, async (page): Promise<RenderedPage> => {
    const base = ws.path(subdir, pageName(page))
    if (!existsSync(`${base}.png`)) await renderOne(cfg, file.absolute, page, dpi, base, signal)
    return { page, image: ws.rel(`${base}.png`), dpi }
  })
  if (!cfg.vision) {
    await mapLimit(pages, cfg.concurrency, async (p) => {
      p.ocrText = await ocrImage(cfg, ws.path(p.image!), signal)
    })
    await ws.markOcrPages(pages.map((p) => `${role}:${p.page}`))
  }
  return { path: file.path, pageCount: total, pages, ocr: !cfg.vision }
}

/** Page size in PDF points, read from `pdftotext -bbox-layout`. */
export async function pageSize(cfg: Config, pdf: string, page: number, signal?: AbortSignal): Promise<{ width: number; height: number }> {
  const [bin, ...pre] = cfg.binaries.pdftotext
  const result = await runChecked({
    argv: [bin!, ...pre, '-bbox-layout', '-f', String(page), '-l', String(page), pdf, '-'],
    timeoutMs: 60_000,
    signal,
  })
  const m = /<page\s+width="([\d.]+)"\s+height="([\d.]+)"/.exec(result.stdout)
  if (!m) throw new CorrectorToolError(`cannot determine the size of page ${page}`, 'RENDER_FAILED')
  return { width: Number(m[1]), height: Number(m[2]) }
}

export interface CropResult {
  cropId: string
  /** Job-relative PNG path (absent when DeepSeek OCR replaced rendering). */
  image?: string
  page: number
  dpi: number
  bbox: [number, number, number, number]
  ocrText?: string
}

export async function crop(
  ws: JobWorkspace,
  cfg: Config,
  job: Job,
  target: { role?: FileRole; path?: string; page: number; bbox: [number, number, number, number]; dpi?: number },
  signal?: AbortSignal,
  deps: ExtractDeps = {},
): Promise<CropResult> {
  const file = await resolveInput(ws, job, target)
  const [x, y, w, h] = target.bbox
  if (x + w > 1.0001 || y + h > 1.0001 || w <= 0 || h <= 0) {
    throw new CorrectorToolError('bbox must be [x, y, w, h] with 0 < w, h and x + w ≤ 1, y + h ≤ 1', 'VALIDATION_FAILED')
  }
  if (!cfg.vision && cfg.ocr.adapter === 'deepseek') {
    // Without vision, a crop is the OCR text of the layout regions inside the box.
    const doc = await ocrDocument(ws, cfg, file, signal, deps)
    selectPages(doc.pages.length, [target.page])
    const page = doc.pages[target.page - 1]!
    const inside = page.regions.filter((r) => overlaps(r.bbox, target.bbox))
    await ws.markOcrPages([`${target.role ?? 'submission'}:${target.page}`])
    const cropId = `c-${createHash('sha256').update(`${file.path}|${target.page}|${target.bbox.join(',')}|ocr`).digest('hex').slice(0, 10)}`
    return {
      cropId,
      page: target.page,
      dpi: 0,
      bbox: target.bbox,
      ocrText: inside.length > 0 ? inside.map((r) => r.label).join('\n') : `(no layout region in this box; full page text follows)\n${page.text}`,
    }
  }
  if (file.kind !== 'pdf') throw new CorrectorToolError('crop is only supported for PDFs', 'FILE_TYPE_UNSUPPORTED')
  const total = (await pdfPages(ws, cfg, file, signal)).length
  selectPages(total, [target.page])
  const dpi = Math.min(Math.max(target.dpi ?? cfg.render.detailDpi, 72), 600)
  const size = await pageSize(cfg, file.absolute, target.page, signal)
  const scale = dpi / 72
  const region = {
    x: Math.floor(x * size.width * scale),
    y: Math.floor(y * size.height * scale),
    w: Math.max(1, Math.ceil(w * size.width * scale)),
    h: Math.max(1, Math.ceil(h * size.height * scale)),
  }
  const cropId = `c-${createHash('sha256').update(`${file.path}|${target.page}|${target.bbox.join(',')}|${dpi}`).digest('hex').slice(0, 10)}`
  await mkdir(ws.path('crops'), { recursive: true })
  const base = ws.path('crops', cropId)
  if (!existsSync(`${base}.png`)) await renderOne(cfg, file.absolute, target.page, dpi, base, signal, region)
  const result: CropResult = { cropId, image: ws.rel(`${base}.png`), page: target.page, dpi, bbox: target.bbox }
  if (!cfg.vision) {
    result.ocrText = await ocrImage(cfg, `${base}.png`, signal)
    await ws.markOcrPages([`${target.role ?? 'submission'}:${target.page}`])
  }
  return result
}
