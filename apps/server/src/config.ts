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
      reasoningEffort: z.string().optional(),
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
  ocr: z
    .object({ adapter: z.enum(['none', 'command']).default('none'), command: z.array(z.string()).default([]) })
    .default({ adapter: 'none', command: [] }),
})
export type ServerConfigFile = z.infer<typeof ServerConfigSchema>

export interface ServerConfig extends ServerConfigFile {
  home: string
  dshHome: string
  jobsRoot: string
  reposRoot: string
  domainPacksDir: string
  coursesDir: string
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
    home,
    dshHome: expand(c.dshHome ?? 'dsh-home', home),
    jobsRoot: expand(c.jobsRoot ?? 'jobs', home),
    reposRoot: expand(c.reposRoot ?? 'repos', home),
    domainPacksDir: expand(c.domainPacksDir ?? 'domain-packs', home),
    coursesDir: expand(c.coursesDir ?? 'courses', home),
  }
  for (const dir of [config.jobsRoot, config.reposRoot, config.dshHome]) await mkdir(dir, { recursive: true })
  return config
}
