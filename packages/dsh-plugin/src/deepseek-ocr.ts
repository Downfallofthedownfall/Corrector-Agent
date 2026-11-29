/**
 * Client for the DeepSeek OCR API (POST /v1/tools/ocr, released 2026-11-13;
 * https://api-docs.deepseek.com/guides/ocr/). One synchronous call per
 * document; results are cached in the job directory because every
 * successfully recognized page is billed.
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { CorrectorToolError } from './errors.ts'

export interface DeepSeekOcrConfig {
  baseUrl: string
  /** text_recognition: text only. rich_layout_recognition: page-by-page with layout. */
  purpose: 'text_recognition' | 'rich_layout_recognition'
  /** Environment variable holding the API key (never written to config files). */
  apiKeyEnv: string
  timeoutMs: number
}

export const DEFAULT_DEEPSEEK_OCR: DeepSeekOcrConfig = {
  baseUrl: 'https://api.deepseek.com',
  purpose: 'rich_layout_recognition',
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  timeoutMs: 180_000,
}

export interface OcrRegion {
  label: string
  /** Normalized [x, y, w, h] in 0..1 (the API reports [[x1, y1, x2, y2]] in 0..1000). */
  bbox: [number, number, number, number]
}

export interface OcrPage {
  /** 1-based page number. */
  page: number
  /** Recognized text with the layout tokens removed. */
  text: string
  regions: OcrRegion[]
  /** 'length' means the page text was cut off by the recognizer. */
  finishReason: string
}

export interface OcrDocument {
  purpose: DeepSeekOcrConfig['purpose']
  pageCount: number
  pages: OcrPage[]
}

const REF = /<｜ref｜>([\s\S]*?)<｜\/ref｜>/g
const BOX = /<｜box｜>\s*(\[\[[\d.,\s[\]]*\]\])\s*<｜\/box｜>/g
const PAIR = /<｜ref｜>([\s\S]*?)<｜\/ref｜>\s*<｜box｜>\s*(\[\[[\d.,\s[\]]*\]\])\s*<｜\/box｜>/g

function toBbox(raw: string): OcrRegion['bbox'] | null {
  try {
    const boxes = JSON.parse(raw) as number[][]
    const b = boxes[0]
    if (!b || b.length !== 4) return null
    const [x1, y1, x2, y2] = b.map((v) => Math.min(Math.max(v / 1000, 0), 1)) as [number, number, number, number]
    if (x2 <= x1 || y2 <= y1) return null
    return [x1, y1, x2 - x1, y2 - y1]
  } catch {
    return null
  }
}

/** Split raw page output into clean text and labelled layout regions. */
export function parseOcrText(raw: string): { text: string; regions: OcrRegion[] } {
  const regions: OcrRegion[] = []
  for (const m of raw.matchAll(PAIR)) {
    const bbox = toBbox(m[2]!)
    if (bbox) regions.push({ label: m[1]!.trim(), bbox })
  }
  const text = raw
    .replace(PAIR, '')
    .replace(BOX, '')
    .replace(REF, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { text, regions }
}

interface OcrResponse {
  object?: string
  page_count?: number
  purpose?: string
  pages?: { index: number; text: string; finish_reason?: string }[]
  error?: { message?: string; code?: string; type?: string }
}

const HTTP_ERRORS: Record<number, string> = {
  400: 'the OCR request was rejected',
  401: 'the DeepSeek API key is invalid',
  402: 'the DeepSeek account balance is insufficient',
  408: 'uploading the document to DeepSeek OCR timed out',
  413: 'the document exceeds the DeepSeek OCR limit (100 MiB)',
  429: 'too many DeepSeek OCR recognitions in progress (limit 15); try again shortly',
}

export async function recognizeDocument(
  path: string,
  cfg: DeepSeekOcrConfig,
  opts: { signal?: AbortSignal | undefined; fetch?: typeof fetch | undefined; env?: NodeJS.ProcessEnv | undefined } = {},
): Promise<OcrDocument> {
  const key = (opts.env ?? process.env)[cfg.apiKeyEnv]
  if (!key) throw new CorrectorToolError(`DeepSeek OCR needs an API key in $${cfg.apiKeyEnv}`, 'OCR_UNAVAILABLE')
  const form = new FormData()
  form.append('purpose', cfg.purpose)
  form.append('file', new Blob([new Uint8Array(await readFile(path))]), basename(path))
  const timeout = AbortSignal.timeout(cfg.timeoutMs)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  let res: Response
  try {
    res = await (opts.fetch ?? fetch)(`${cfg.baseUrl.replace(/\/+$/, '')}/v1/tools/ocr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal,
    })
  } catch (error) {
    if (opts.signal?.aborted) throw error
    throw new CorrectorToolError(`DeepSeek OCR request failed: ${(error as Error).message}`, 'OCR_FAILED', { cause: error })
  }
  // The body may be preceded by newline keep-alives, and an error object can follow a 200.
  const body = (await res.text()).trim()
  let data: OcrResponse
  try {
    data = JSON.parse(body) as OcrResponse
  } catch {
    throw new CorrectorToolError(`DeepSeek OCR returned HTTP ${res.status} without JSON`, 'OCR_FAILED')
  }
  if (!res.ok || data.error) {
    const reason = data.error?.message ?? HTTP_ERRORS[res.status] ?? `HTTP ${res.status}`
    throw new CorrectorToolError(`DeepSeek OCR: ${reason}`, 'OCR_FAILED')
  }
  const pages = [...(data.pages ?? [])].sort((a, b) => a.index - b.index)
  return {
    purpose: cfg.purpose,
    pageCount: data.page_count ?? pages.length,
    pages: pages.map((p, i) => ({ page: i + 1, ...parseOcrText(p.text ?? ''), finishReason: p.finish_reason ?? 'stop' })),
  }
}
