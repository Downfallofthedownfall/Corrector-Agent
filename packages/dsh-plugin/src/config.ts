import { homedir } from 'node:os'
import { resolve } from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { DEFAULT_DEEPSEEK_OCR, type DeepSeekOcrConfig } from './deepseek-ocr.ts'

export interface Config {
  /** Root of all job directories (`~` is expanded). */
  jobsRoot: string
  /** User domain packs (override built-ins). */
  domainPacksDir?: string
  /** Course profiles (`<id>.yaml`). */
  coursesDir?: string
  /** Whether the model accepts image input. false → OCR adapter, confidence capped at medium. */
  vision: boolean
  render: { overviewDpi: number; detailDpi: number; maxPagesPerCall: number }
  compute: {
    /** argv prefix for Python (`-I` is always added). */
    python: string[]
    /** argv prefix for Node (`--permission` is always added). */
    node: string[]
    timeoutMs: number
    maxOutputBytes: number
    /** Refuse to run when no `ctx.sandbox` backend can confine the script. */
    requireSandbox: boolean
  }
  /** argv prefixes for the Poppler tools. */
  binaries: { pdftotext: string[]; pdftoppm: string[] }
  /**
   * OCR for models without vision: 'command' runs a local OCR program on each
   * page image; 'deepseek' sends the document to the DeepSeek OCR API
   * (no Poppler rendering needed); 'none' fails clearly.
   */
  ocr: { adapter: 'none' | 'command' | 'deepseek'; command: string[]; deepseek: DeepSeekOcrConfig }
  /** Pages rendered in parallel. */
  concurrency: number
}

export const Config: Schema<Config> = Schema.object({
  jobsRoot: Schema.string().default('~/.corrector/jobs'),
  domainPacksDir: Schema.string(),
  coursesDir: Schema.string(),
  vision: Schema.boolean().default(true),
  render: Schema.object({
    overviewDpi: Schema.natural().default(110),
    detailDpi: Schema.natural().default(220),
    maxPagesPerCall: Schema.natural().default(6),
  }).default({ overviewDpi: 110, detailDpi: 220, maxPagesPerCall: 6 }),
  compute: Schema.object({
    python: Schema.array(Schema.string()).default(['python3']),
    node: Schema.array(Schema.string()).default(['node']),
    timeoutMs: Schema.natural().default(20_000),
    maxOutputBytes: Schema.natural().default(256 * 1024),
    requireSandbox: Schema.boolean().default(true),
  }).default({
    python: ['python3'],
    node: ['node'],
    timeoutMs: 20_000,
    maxOutputBytes: 256 * 1024,
    requireSandbox: true,
  }),
  binaries: Schema.object({
    pdftotext: Schema.array(Schema.string()).default(['pdftotext']),
    pdftoppm: Schema.array(Schema.string()).default(['pdftoppm']),
  }).default({ pdftotext: ['pdftotext'], pdftoppm: ['pdftoppm'] }),
  ocr: Schema.object({
    adapter: Schema.union(['none', 'command', 'deepseek'] as const).default('none'),
    command: Schema.array(Schema.string()).default([]),
    deepseek: Schema.object({
      baseUrl: Schema.string().default(DEFAULT_DEEPSEEK_OCR.baseUrl),
      purpose: Schema.union(['text_recognition', 'rich_layout_recognition'] as const).default(DEFAULT_DEEPSEEK_OCR.purpose),
      apiKeyEnv: Schema.string().default(DEFAULT_DEEPSEEK_OCR.apiKeyEnv),
      timeoutMs: Schema.natural().default(DEFAULT_DEEPSEEK_OCR.timeoutMs),
    }).default(DEFAULT_DEEPSEEK_OCR),
  }).default({ adapter: 'none', command: [], deepseek: DEFAULT_DEEPSEEK_OCR }),
  concurrency: Schema.natural().default(4),
}) as unknown as Schema<Config>

export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return resolve(homedir(), path.slice(2))
  return resolve(path)
}

/** Fill defaults for programmatic use (tests, in-process assembly). */
export function resolveConfig(partial: Omit<Partial<Config>, 'ocr'> & { jobsRoot: string; ocr?: Partial<Config['ocr']> }): Config {
  return {
    vision: true,
    ...partial,
    jobsRoot: expandHome(partial.jobsRoot),
    domainPacksDir: partial.domainPacksDir ? expandHome(partial.domainPacksDir) : undefined,
    coursesDir: partial.coursesDir ? expandHome(partial.coursesDir) : undefined,
    render: { overviewDpi: 110, detailDpi: 220, maxPagesPerCall: 6, ...partial.render },
    compute: {
      python: ['python3'],
      node: [process.execPath],
      timeoutMs: 20_000,
      maxOutputBytes: 256 * 1024,
      requireSandbox: true,
      ...partial.compute,
    },
    binaries: { pdftotext: ['pdftotext'], pdftoppm: ['pdftoppm'], ...partial.binaries },
    ocr: { adapter: 'none', command: [], ...partial.ocr, deepseek: { ...DEFAULT_DEEPSEEK_OCR, ...partial.ocr?.deepseek } },
    concurrency: partial.concurrency ?? 4,
  } as Config
}
