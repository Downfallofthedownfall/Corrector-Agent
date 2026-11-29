import { createRequire } from 'node:module'
import { run, toolVersion } from '@corrector/runner'
import type { ServerConfig } from './config.ts'

export interface ToolHealth {
  name: string
  ok: boolean
  version: string | null
  hint?: string
}

const HINTS: Record<string, string> = {
  gh: 'Install GitHub CLI and run `gh auth login`.',
  git: 'Install git.',
  pdftoppm: 'Install Poppler (pdftoppm/pdftotext), e.g. `winget install oschwartz10612.Poppler` or `apt install poppler-utils`.',
  pdftotext: 'Install Poppler (pdftoppm/pdftotext).',
  python3: 'Install Python 3 (numpy, sympy recommended).',
}

/** Availability of the external tools (GET /api/health, `corrector doctor`). */
export async function checkHealth(config: ServerConfig): Promise<ToolHealth[]> {
  const probes: [string, string[], string[]][] = [
    ['gh', config.binaries.gh, ['--version']],
    ['git', config.binaries.git, ['--version']],
    ['pdftoppm', config.binaries.pdftoppm, ['-v']],
    ['pdftotext', config.binaries.pdftotext, ['-v']],
    ['python3', config.compute.python, ['--version']],
  ]
  const results = await Promise.all(
    probes.map(async ([name, argv, flags]): Promise<ToolHealth> => {
      const [bin, ...pre] = argv
      if (name === 'pdftoppm' || name === 'pdftotext') {
        // xpdf ships tools with the same names (e.g. Git for Windows) but lacks -bbox-layout.
        const r = await run({ argv: [bin!, ...pre, ...flags], timeoutMs: 15_000 }).catch(() => null)
        const text = r ? `${r.stdout}\n${r.stderr}`.trim() : ''
        if (!text) return { name, ok: false, version: null, hint: HINTS[name]! }
        const version = text.split(/\r?\n/)[0]!.trim()
        if (!/poppler/i.test(text)) return { name, ok: false, version, hint: `not Poppler (xpdf?). ${HINTS[name]}` }
        return { name, ok: true, version }
      }
      const version = await toolVersion(bin!, [...pre, ...flags])
      return { name, ok: version !== null, version, ...(version === null && HINTS[name] ? { hint: HINTS[name] } : {}) }
    }),
  )
  let dshVersion: string | null = null
  try {
    const require = createRequire(import.meta.url)
    const pkg = require.resolve('@deepseek-ai/dsh-sdk-client/package.json')
    dshVersion = (createRequire(pkg)('@deepseek-ai/dsh/package.json') as { version: string }).version
  } catch {
    dshVersion = null
  }
  results.push({ name: 'dsh', ok: dshVersion !== null, version: dshVersion, ...(dshVersion ? {} : { hint: 'Run pnpm install.' }) })
  return results
}
