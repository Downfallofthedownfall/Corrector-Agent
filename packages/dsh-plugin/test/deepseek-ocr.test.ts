import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DEEPSEEK_OCR, parseOcrText, recognizeDocument } from '../src/deepseek-ocr.ts'
import { crop, extractText, mapLimit, renderPages } from '../src/extract.ts'
import { addFinding, setStructure } from '../src/ops.ts'
import { JobWorkspace } from '../src/store.ts'
import { makeTestJob, STRUCTURE } from './helpers.ts'

const PAGE1 =
  '<｜ref｜>Aufgabe 1<｜/ref｜><｜box｜>[[52, 40, 948, 96]]<｜/box｜>\n' +
  'a) $F = m g \\sin\\beta = 0{,}65 \\cdot 9{,}81 \\cdot 0{,}0651$ <｜ref｜>formula<｜/ref｜><｜box｜>[[100, 300, 700, 360]]<｜/box｜>'

interface Captured {
  url: string
  auth: string | null
  fields: [string, string][]
}

function fakeFetch(responses: { status?: number; body: string }[], calls: Captured[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const form = init?.body as FormData
    calls.push({
      url: String(input),
      auth: new Headers(init?.headers).get('authorization'),
      fields: [...form.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `<file ${(v as File).name}>`]),
    })
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]!
    return new Response(r.body, { status: r.status ?? 200 })
  }) as typeof fetch
}

const ok = JSON.stringify({
  id: 'ocr-1',
  object: 'ocr.result',
  purpose: 'rich_layout_recognition',
  page_count: 2,
  pages: [
    { index: 1, text: 'Seite zwei ???', finish_reason: 'length' },
    { index: 0, text: PAGE1, finish_reason: 'stop' },
  ],
  usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
})
const env = { DEEPSEEK_API_KEY: 'sk-test' }

describe('parseOcrText', () => {
  it('strips layout tokens and turns 0..1000 boxes into normalized bboxes', () => {
    const { text, regions } = parseOcrText(PAGE1)
    expect(text).not.toContain('｜')
    expect(text).toContain('0{,}0651')
    expect(regions).toEqual([
      { label: 'Aufgabe 1', bbox: [0.052, 0.04, expect.closeTo(0.896, 6), expect.closeTo(0.056, 6)] },
      { label: 'formula', bbox: [0.1, 0.3, expect.closeTo(0.6, 6), expect.closeTo(0.06, 6)] },
    ])
  })
})

describe('recognizeDocument', () => {
  const t = makeTestJob()
  const pdf = join(t.worktree, 'demo/Physik/Physik W45.pdf')

  it('posts purpose and file with the bearer key and orders pages', async () => {
    const calls: Captured[] = []
    const doc = await recognizeDocument(pdf, DEFAULT_DEEPSEEK_OCR, { fetch: fakeFetch([{ body: `\n\n${ok}` }], calls), env })
    expect(calls[0]).toEqual({
      url: 'https://api.deepseek.com/v1/tools/ocr',
      auth: 'Bearer sk-test',
      fields: [
        ['purpose', 'rich_layout_recognition'],
        ['file', '<file Physik W45.pdf>'],
      ],
    })
    expect(doc.pages.map((p) => [p.page, p.finishReason])).toEqual([
      [1, 'stop'],
      [2, 'length'],
    ])
  })

  it('reports missing keys, HTTP errors and errors after a 200', async () => {
    await expect(recognizeDocument(pdf, DEFAULT_DEEPSEEK_OCR, { fetch: fakeFetch([{ body: ok }]), env: {} })).rejects.toMatchObject({
      code: 'OCR_UNAVAILABLE',
    })
    await expect(
      recognizeDocument(pdf, DEFAULT_DEEPSEEK_OCR, { fetch: fakeFetch([{ status: 429, body: '{"error":{"message":"busy"}}' }]), env }),
    ).rejects.toThrow('DeepSeek OCR: busy')
    await expect(
      recognizeDocument(pdf, DEFAULT_DEEPSEEK_OCR, { fetch: fakeFetch([{ body: '{"error":{"message":"recognition failed","code":"ocr_failed"}}' }]), env }),
    ).rejects.toMatchObject({ code: 'OCR_FAILED' })
    await expect(recognizeDocument(pdf, DEFAULT_DEEPSEEK_OCR, { fetch: fakeFetch([{ status: 402, body: '{}' }]), env })).rejects.toThrow(
      /balance is insufficient/,
    )
  })
})

describe('OCR in the grading tools', () => {
  const deepseek = { ocr: { adapter: 'deepseek' as const } }

  it('extract_text with source ocr calls the API once per document and caches it', async () => {
    const t = makeTestJob({ config: deepseek })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const calls: Captured[] = []
    const deps = { fetch: fakeFetch([{ body: ok }], calls), env }
    const r = await extractText(ws, t.config, t.job, { role: 'submission', source: 'ocr', pages: [1] }, undefined, deps)
    expect(r.text).toContain('=== page 1 (OCR) ===')
    expect(r.text).toContain('[formula] bbox=[0.100, 0.300, 0.600, 0.060]')
    const again = await extractText(ws, t.config, t.job, { role: 'submission', source: 'ocr', pages: [2] }, undefined, deps)
    expect(again.text).toContain('truncated by the recognizer')
    expect(calls).toHaveLength(1)
    expect(readdirSync(join(ws.dir, 'ocr'))).toHaveLength(1)
  })

  it('without vision, renders through OCR (no pdftoppm) and caps confidence', async () => {
    const t = makeTestJob({ config: { vision: false, ...deepseek, binaries: { pdftotext: ['missing-pdftotext'], pdftoppm: ['missing-pdftoppm'] } } })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const deps = { fetch: fakeFetch([{ body: ok }]), env }
    const r = await renderPages(ws, t.config, t.job, { role: 'submission', pages: 'all', quality: 'overview' }, undefined, deps)
    expect(r.ocr).toBe(true)
    expect(r.pages.map((p) => p.image)).toEqual([undefined, undefined])
    expect(r.pages[0]!.ocrText).toContain('Aufgabe 1')
    expect(existsSync(join(ws.dir, 'pages'))).toBe(false)

    const c = await crop(ws, t.config, t.job, { role: 'submission', page: 1, bbox: [0.05, 0.25, 0.5, 0.2] }, undefined, deps)
    expect(c.ocrText).toBe('formula')

    await setStructure(ws, STRUCTURE)
    const added = await addFinding(ws, t.job, {
      taskId: '1a',
      severity: 'notation',
      category: 'notation',
      confidence: 'high',
      locations: [{ file: 'submission', page: 1 }],
      title: 'Einheit fehlt',
      detail: 'Die Einheit fehlt hier im Ergebnis, das muss man ergänzen.',
      verificationIds: [],
    })
    // On OCR-only pages confidence is capped at medium before validation.
    expect(added.warnings.join()).toContain('OCR')
    expect((await ws.readFindings())[0]!.confidence).toBe('medium')
    expect(await ws.readOcrPages()).toEqual(new Set(['submission:1', 'submission:2']))
  })

  it('explains when OCR text is requested without the deepseek adapter', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await expect(extractText(ws, t.config, t.job, { role: 'submission', source: 'ocr' })).rejects.toMatchObject({ code: 'OCR_UNAVAILABLE' })
  })
})

describe('mapLimit', () => {
  it('keeps order and never exceeds the limit', async () => {
    let active = 0
    let peak = 0
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, n * 5))
      active--
      return n * 10
    })
    expect(out).toEqual([50, 10, 40, 20, 30])
    expect(peak).toBe(2)
  })
})
