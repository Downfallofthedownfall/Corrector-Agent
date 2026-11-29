import { createRequire } from 'node:module'
import { listDomainPacks } from '@corrector/domain-packs'
import { run, toolVersion } from '@corrector/runner'
import { modelAdvice, type ServerConfig } from './config.ts'
import { SecretStore } from './secrets.ts'

export interface ToolHealth {
  name: string
  ok: boolean
  version: string | null
  hint?: string
  /** A failed optional check degrades one feature (e.g. one domain pack) and does not fail `doctor`. */
  optional?: boolean
}

const FIND_MODULES = 'import importlib.util,sys\nprint(",".join(m for m in sys.argv[1:] if importlib.util.find_spec(m) is None))'

/** Python modules each domain pack declares under compute.pythonPackages, checked with the configured interpreter. */
export async function checkPackPythonModules(config: ServerConfig): Promise<ToolHealth[]> {
  const packs = await listDomainPacks({ userDir: config.domainPacksDir }).catch(() => [])
  const wanted = packs.filter((p) => p.manifest.compute.pythonPackages.length > 0)
  if (wanted.length === 0) return []
  const modules = [...new Set(wanted.flatMap((p) => p.manifest.compute.pythonPackages))]
  const [bin, ...pre] = config.compute.python
  const r = await run({ argv: [bin!, ...pre, '-I', '-c', FIND_MODULES, ...modules], timeoutMs: 30_000 }).catch(() => null)
  if (!r || r.exitCode !== 0) return []
  const missing = new Set(r.stdout.trim().split(',').filter(Boolean))
  return wanted.map((p): ToolHealth => {
    const needed = p.manifest.compute.pythonPackages
    const absent = needed.filter((m) => missing.has(m))
    return {
      name: `python:${p.manifest.id}`,
      ok: absent.length === 0,
      version: needed.join(', '),
      optional: true,
      ...(absent.length
        ? { hint: `missing ${absent.join(', ')}: \`${bin} -m pip install ${absent.join(' ')}\` (needed for verification scripts of the ${p.manifest.id} pack)` }
        : {}),
    }
  })
}

const HINTS: Record<string, string> = {
  gh: 'Install GitHub CLI and run `gh auth login`.',
  git: 'Install git.',
  pdftoppm: 'Install Poppler (pdftoppm/pdftotext), e.g. `winget install oschwartz10612.Poppler` or `apt install poppler-utils`.',
  pdftotext: 'Install Poppler (pdftoppm/pdftotext).',
  python3: 'Install Python 3 (numpy, sympy recommended).',
  // Without Poppler, a text-only setup still works: model.vision: false + ocr.adapter: deepseek.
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
  if (results.find((r) => r.name === 'python3')?.ok) results.push(...(await checkPackPythonModules(config)))
  let dshVersion: string | null = null
  try {
    const require = createRequire(import.meta.url)
    const pkg = require.resolve('@deepseek-ai/dsh-sdk-client/package.json')
    dshVersion = (createRequire(pkg)('@deepseek-ai/dsh/package.json') as { version: string }).version
  } catch {
    dshVersion = null
  }
  results.push({ name: 'dsh', ok: dshVersion !== null, version: dshVersion, ...(dshVersion ? {} : { hint: 'Run pnpm install.' }) })

  const advice = modelAdvice(config)
  results.push({
    name: 'model',
    ok: advice.length === 0,
    version: `${config.model.provider}/${config.model.id} (vision: ${config.model.vision})`,
    ...(advice.length ? { hint: advice.join('; ') } : {}),
  })
  const key = await new SecretStore(config.secretsFile).status()
  if (config.model.provider === 'deepseek-official' || config.ocr.adapter === 'deepseek') {
    results.push({
      name: 'deepseek-api-key',
      ok: key.set,
      version: key.set ? `…${key.last4} (${key.source === 'gui' ? 'entered in the GUI' : '$DEEPSEEK_API_KEY'})` : null,
      ...(key.set ? {} : { hint: 'enter it under Settings, or set $DEEPSEEK_API_KEY' }),
    })
  }
  if (config.ocr.adapter === 'deepseek') {
    const keySet = Boolean(process.env[config.ocr.deepseek.apiKeyEnv]) || key.source === 'gui'
    results.push({
      name: 'deepseek-ocr',
      ok: keySet,
      version: config.ocr.deepseek.purpose,
      ...(keySet ? {} : { hint: `set $${config.ocr.deepseek.apiKeyEnv} (DeepSeek OCR API)` }),
    })
    // Without vision, DeepSeek OCR reads the PDFs directly: page rendering is not needed.
    if (!config.model.vision) {
      const ppm = results.find((r) => r.name === 'pdftoppm')
      if (ppm && !ppm.ok) Object.assign(ppm, { ok: true, hint: 'not needed: vision is off and DeepSeek OCR reads the PDFs' })
    }
  }
  return results
}
