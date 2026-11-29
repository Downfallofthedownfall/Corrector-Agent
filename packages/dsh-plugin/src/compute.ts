import { mkdir, writeFile } from 'node:fs/promises'
import { nextId, type Verification, type VerificationClaim } from '@corrector/core'
import { run } from '@corrector/runner'
import type { Config } from './config.ts'
import { CorrectorToolError } from './errors.ts'
import type { JobWorkspace } from './store.ts'

/** Wraps argv so it runs confined (e.g. via `ctx.sandbox.confine`). null = no sandbox available. */
export type Confine = ((argv: string[], workspaceRoot: string, signal?: AbortSignal) => Promise<string[]>) | null

export interface ClaimInput {
  label: string
  expected: string
  /** Relative tolerance, default 1e-3. */
  tolerance?: number
}

export interface ComputeInput {
  runtime: 'python' | 'node'
  script: string
  claims?: ClaimInput[]
  kind?: Verification['kind']
}

/** Default relative tolerance of a claim. */
export const DEFAULT_CLAIM_TOLERANCE = 1e-3

/** Bring a written number into plain JS form: decimal comma → point, ×10^n / \cdot10^{n} → e-notation, U+2212 → '-'. */
function normalizeNumberText(text: string): string {
  let s = text.trim().replace(/\\,|\s| | /g, '').replace(/−/g, '-')
  s = s.replace(/\{,\}/g, '.').replace(/^\$|\$$/g, '')
  s = s.replace(/(?:\\cdot|\\times|·|×|\*)10\^\{?([-+]?\d+)\}?/, 'e$1')
  if (/^[-+]?\d+,\d+(e[-+]?\d+)?$/i.test(s)) s = s.replace(',', '.')
  return s
}

const NUMBER = /^[-+]?(?:(\d+)(?:\.(\d*))?|\.(\d+))(e[-+]?\d+)?/i

/** Parse a number written with a decimal comma or point, optionally with ×10^ / e notation. */
export function parseNumber(text: string): number | null {
  const m = NUMBER.exec(normalizeNumberText(text))
  if (!m) return null
  const value = Number(m[0])
  return Number.isFinite(value) ? value : null
}

/**
 * Half a unit in the last written digit: '4.50e8' → 0.005e8, '17' → 0.5, '98,01' → 0.005.
 * A value that is a correct rounding of the exact result lies within this distance of it.
 */
export function roundingHalfUnit(text: string): number | null {
  const m = NUMBER.exec(normalizeNumberText(text))
  if (!m) return null
  const decimals = (m[2] ?? m[3] ?? '').length
  const exponent = m[4] ? Number(m[4].slice(1)) : 0
  return 0.5 * 10 ** (exponent - decimals)
}

/**
 * Does `actual` (computed) confirm `expected` (written in the submission)? Numbers match within the
 * relative tolerance or when `expected` is a correct rounding of `actual`; anything else must be equal text.
 */
export function claimMatches(expected: string, actual: string, tolerance = DEFAULT_CLAIM_TOLERANCE): boolean {
  const e = parseNumber(expected)
  const a = parseNumber(actual)
  if (e !== null && a !== null) {
    const relative = tolerance * Math.max(Math.abs(e), Math.abs(a), 1e-12)
    const rounding = (roundingHalfUnit(expected) ?? 0) * (1 + 1e-9)
    return Math.abs(a - e) <= Math.max(relative, rounding)
  }
  return actual !== '' && actual === expected.trim()
}

/** Re-check a recorded claim with the default tolerance (a looser custom tolerance does not count). */
export function claimHoldsStrictly(claim: Pick<VerificationClaim, 'expected' | 'actual'>): boolean {
  return claimMatches(claim.expected, claim.actual)
}

/** `label = value` / `label: value` lines from stdout (last occurrence wins). */
export function parseOutputValues(stdout: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*([^=:]+?)\s*[=:]\s*(.+?)\s*$/.exec(line)
    if (m) values.set(m[1]!.trim(), m[2]!.trim())
  }
  return values
}

export function checkClaims(stdout: string, claims: readonly ClaimInput[]): VerificationClaim[] {
  const values = parseOutputValues(stdout)
  return claims.map((claim) => {
    const actual = values.get(claim.label) ?? ''
    const ok = claimMatches(claim.expected, actual, claim.tolerance ?? DEFAULT_CLAIM_TOLERANCE)
    return { label: claim.label, expected: claim.expected, actual, ok }
  })
}

/** Environment for scripts: no proxies, no tokens, nothing but what the interpreter needs. */
const COMPUTE_ENV = [
  'PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'HOME', 'USERPROFILE',
  // In the desktop app the "node" runtime is the Electron executable running as Node.
  'ELECTRON_RUN_AS_NODE',
]

export async function runCompute(ws: JobWorkspace, cfg: Config, input: ComputeInput, confine: Confine, signal?: AbortSignal): Promise<Verification> {
  if (!input.script.trim()) throw new CorrectorToolError('script is empty', 'VALIDATION_FAILED')
  if (input.script.length > 100_000) throw new CorrectorToolError('script is too long (max 100 000 chars)', 'VALIDATION_FAILED')
  if (!confine && cfg.compute.requireSandbox) {
    throw new CorrectorToolError(
      'no sandbox backend is available to confine the script; enable the dsh sandbox or set compute.requireSandbox: false',
      'SANDBOX_UNAVAILABLE',
    )
  }

  return ws.withLock(async () => {
    const existing = (await ws.readVerifications()).map((v) => v.id)
    const id = nextId('verification', existing)
    const dir = ws.path('verification')
    await mkdir(dir, { recursive: true })
    const scriptPath = ws.path('verification', `${id}.${input.runtime === 'python' ? 'py' : 'mjs'}`)
    await writeFile(scriptPath, input.script, 'utf8')

    const [bin, ...pre] = input.runtime === 'python' ? cfg.compute.python : cfg.compute.node
    if (!bin) throw new CorrectorToolError(`no ${input.runtime} interpreter configured`, 'COMPUTE_FAILED')
    // Python: isolated mode. Node: permission model, read access to the verification dir only.
    const argv =
      input.runtime === 'python'
        ? [bin, ...pre, '-I', scriptPath]
        : [bin, ...pre, '--permission', `--allow-fs-read=${dir}`, scriptPath]
    const confined = confine ? await confine(argv, ws.dir, signal) : argv

    const result = await run({
      argv: confined,
      cwd: dir,
      timeoutMs: cfg.compute.timeoutMs,
      maxOutputBytes: cfg.compute.maxOutputBytes,
      replaceEnvAllowlist: true,
      envAllowlist: COMPUTE_ENV,
      env: { PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
      signal,
    }).catch((error: unknown) => {
      throw new CorrectorToolError(`could not start ${input.runtime}: ${(error as Error).message}`, 'COMPUTE_FAILED', { cause: error })
    })

    const verification: Verification = {
      version: 1,
      id,
      kind: input.kind ?? 'numeric',
      runtime: input.runtime,
      script: input.script,
      stdout: result.stdout,
      stderr: result.stderr + (result.truncated ? '\n[output truncated]' : ''),
      exitCode: result.exitCode ?? -1,
      durationMs: result.durationMs,
      ...(result.timedOut ? { timedOut: true } : {}),
      ...(input.claims && input.claims.length > 0 ? { claims: checkClaims(result.stdout, input.claims) } : {}),
    }
    await writeFile(ws.path('verification', `${id}.out`), `${result.stdout}${result.stderr ? `\n--- stderr ---\n${result.stderr}` : ''}`, 'utf8')
    await ws.writeVerification(verification)
    return verification
  })
}

export function renderVerificationForModel(v: Verification): string {
  const lines = [`${v.id} (${v.runtime}, exit ${v.exitCode}${v.timedOut ? ', TIMED OUT' : ''}, ${v.durationMs} ms)`]
  if (v.claims?.length) {
    lines.push('claims:')
    for (const c of v.claims) lines.push(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.label}: expected ${c.expected}, got ${c.actual || '(missing)'}`)
  }
  const out = v.stdout.trim()
  if (out) lines.push('stdout:', out.length > 4000 ? `${out.slice(0, 4000)}\n…` : out)
  const err = v.stderr.trim()
  if (err) lines.push('stderr:', err.length > 2000 ? `${err.slice(-2000)}` : err)
  return lines.join('\n')
}
