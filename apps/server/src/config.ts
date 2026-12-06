import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { LangSchema } from '@corrector/core'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

const argv = z.array(z.string().min(1)).min(1)

/** ~/.corrector/config.yaml — no secrets: API keys come from the environment or dsh credentials. */
export const ServerConfigSchema = z.object({
  model: z
    .object({
      provider: z.string().default('deepseek-official'),
      /** `deepseek-flash` is the image-capable entry of the DeepSeek catalog. */
      id: z.string().default('deepseek-flash'),
      vision: z.boolean().default(true),
      /** Thinking effort; 'high' is the quality/speed balance of the DeepSeek provider (its default too). */
      reasoningEffort: z.enum(['off', 'low', 'high', 'max']).optional(),
      maxTokens: z.number().int().positive().optional(),
    })
    .default({ provider: 'deepseek-official', id: 'deepseek-flash', vision: true }),
  dshHome: z.string().optional(),
  jobsRoot: z.string().optional(),
  reposRoot: z.string().optional(),
  domainPacksDir: z.string().optional(),
  coursesDir: z.string().optional(),
  defaults: z
    .object({ reportLang: LangSchema.optional(), summaryLang: LangSchema.optional() })
    .default({}),
  render: z
    .object({
      overviewDpi: z.number().int().positive().default(110),
      detailDpi: z.number().int().positive().default(220),
      maxPagesPerCall: z.number().int().positive().default(6),
    })
    .default({ overviewDpi: 110, detailDpi: 220, maxPagesPerCall: 6 }),
  compute: z
    .object({
      python: argv.default(['python3']),
      node: argv.optional(),
      timeoutMs: z.number().int().positive().default(20_000),
      requireSandbox: z.boolean().default(true),
    })
    .default({ python: ['python3'], timeoutMs: 20_000, requireSandbox: true }),
  binaries: z
    .object({
      git: argv.default(['git']),
      gh: argv.default(['gh']),
      pdftotext: argv.default(['pdftotext']),
      pdftoppm: argv.default(['pdftoppm']),
    })
    .default({ git: ['git'], gh: ['gh'], pdftotext: ['pdftotext'], pdftoppm: ['pdftoppm'] }),
  /**
   * OCR when the model has no vision. 'deepseek' uses the DeepSeek OCR API
   * (needs the API key in the environment, no Poppler rendering).
   */
  ocr: z
    .object({
      adapter: z.enum(['none', 'command', 'deepseek']).default('none'),
      command: z.array(z.string()).default([]),
      deepseek: z
        .object({
          baseUrl: z.string().url().default('https://api.deepseek.com'),
          purpose: z.enum(['text_recognition', 'rich_layout_recognition']).default('rich_layout_recognition'),
          apiKeyEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default('DEEPSEEK_API_KEY'),
          timeoutMs: z.number().int().positive().default(180_000),
        })
        .default({ baseUrl: 'https://api.deepseek.com', purpose: 'rich_layout_recognition', apiKeyEnv: 'DEEPSEEK_API_KEY', timeoutMs: 180_000 }),
    })
    .default({
      adapter: 'none',
      command: [],
      deepseek: { baseUrl: 'https://api.deepseek.com', purpose: 'rich_layout_recognition', apiKeyEnv: 'DEEPSEEK_API_KEY', timeoutMs: 180_000 },
    }),
  /** Pages rendered (or OCR'd by command) in parallel. */
  concurrency: z.number().int().min(1).max(16).default(4),
})
export type ServerConfigFile = z.infer<typeof ServerConfigSchema>

/** Model ids from the DeepSeek pricing page (2026-11): which accept images. */
const DEEPSEEK_MODELS: Record<string, { vision: boolean; note?: string }> = {
  'deepseek-flash': { vision: true },
  'deepseek-v4-pro': { vision: false },
  'deepseek-v4-flash': { vision: true, note: 'retired alias, routed to deepseek-flash' },
  'deepseek-v4-flash-vision-exp': { vision: true, note: 'retired alias, routed to deepseek-flash' },
}

/** Problems with the model/vision/OCR combination, for `doctor` and the GUI health banner. */
export function modelAdvice(config: Pick<ServerConfigFile, 'model' | 'ocr'>): string[] {
  const advice: string[] = []
  const known = config.model.provider === 'deepseek-official' ? DEEPSEEK_MODELS[config.model.id] : undefined
  if (known?.note) advice.push(`${config.model.id} is a ${known.note}; use deepseek-flash`)
  if (known && config.model.vision && !known.vision) {
    advice.push(`${config.model.id} does not accept images: set model.vision: false and ocr.adapter: deepseek, or use deepseek-flash`)
  }
  if (!config.model.vision && config.ocr.adapter === 'none') {
    advice.push('model.vision is false but no OCR adapter is configured (ocr.adapter: deepseek or command)')
  }
  return advice
}

export interface ServerConfig extends ServerConfigFile {
  home: string
  dshHome: string
  jobsRoot: string
  reposRoot: string
  domainPacksDir: string
  coursesDir: string
  /** Secrets entered in the GUI (API key); owner-only file in the Corrector home. */
  secretsFile: string
}

function expand(path: string, home: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return resolve(homedir(), path.slice(2))
  return resolve(home, path)
}

/** Load the config. `CORRECTOR_HOME` overrides ~/.corrector (tests, portable setups). */
export async function loadConfig(home = process.env.CORRECTOR_HOME ?? join(homedir(), '.corrector')): Promise<ServerConfig> {
  const file = join(home, 'config.yaml')
  const raw = existsSync(file) ? (parseYaml(await readFile(file, 'utf8')) ?? {}) : {}
  const parsed = ServerConfigSchema.safeParse(raw)
  if (!parsed.success) throw new Error(`invalid ${file}: ${parsed.error.message}`)
  const c = parsed.data
  const config: ServerConfig = {
    ...c,
    // The DeepSeek provider's own default is 'high' too; pin it so a provider change cannot lower it silently.
    model: { ...c.model, reasoningEffort: c.model.reasoningEffort ?? 'high' },
    home,
    dshHome: expand(c.dshHome ?? 'dsh-home', home),
    jobsRoot: expand(c.jobsRoot ?? 'jobs', home),
    reposRoot: expand(c.reposRoot ?? 'repos', home),
    domainPacksDir: expand(c.domainPacksDir ?? 'domain-packs', home),
    coursesDir: expand(c.coursesDir ?? 'courses', home),
    secretsFile: join(home, 'secrets.json'),
  }
  for (const dir of [config.jobsRoot, config.reposRoot, config.dshHome]) await mkdir(dir, { recursive: true })
  return config
}
