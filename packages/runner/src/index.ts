/**
 * Safe execution of external commands (gh, git, pdftoppm, pdftotext, python3).
 *
 * - argv arrays only: never a shell, never a concatenated command string
 * - a timeout that kills the whole process tree
 * - an environment allowlist (tokens are not forwarded unless asked for)
 * - capped stdout/stderr capture
 * - one structured log entry per run, with secrets redacted
 */
import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'

/** Variables every child gets when present in the parent environment. */
export const DEFAULT_ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  // gh reads its own login state from its config dir; never GH_TOKEN by default.
  'GH_CONFIG_DIR',
  'GH_HOST',
  'GIT_CONFIG_GLOBAL',
  'SSH_AUTH_SOCK',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
]

export interface RunLogEntry {
  argv: string[]
  cwd: string | undefined
  exitCode: number | null
  signal: string | null
  durationMs: number
  timedOut: boolean
  truncated: boolean
  error?: string
}

export type RunLogger = (entry: RunLogEntry) => void

export interface RunOptions {
  /** Program and arguments. argv[0] is resolved through PATH; no shell is involved. */
  argv: readonly string[]
  cwd?: string
  /** Hard deadline; the process tree is killed when it elapses. Default 60 s. */
  timeoutMs?: number
  /** Names copied from the parent env in addition to the default allowlist. */
  envAllowlist?: readonly string[]
  /** Replace the default allowlist instead of extending it. */
  replaceEnvAllowlist?: boolean
  /** Explicit variables for the child (override inherited ones). */
  env?: Record<string, string>
  /** Written to stdin, which is then closed. */
  input?: string | Uint8Array
  /** Per-stream capture cap in bytes. Default 10 MiB. */
  maxOutputBytes?: number
  signal?: AbortSignal
  logger?: RunLogger
  /** Strings to mask in the log entry (e.g. temp file contents are never logged anyway). */
  redact?: readonly string[]
}

export interface RunResult {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  /** Raw stdout bytes (for binary output such as PNG). */
  stdoutBytes: Uint8Array
  durationMs: number
  timedOut: boolean
  /** stdout or stderr hit `maxOutputBytes`. */
  truncated: boolean
}

export class CommandError extends Error {
  readonly result: RunResult | undefined
  readonly argv: readonly string[]
  constructor(message: string, argv: readonly string[], result?: RunResult, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CommandError'
    this.argv = argv
    this.result = result
  }
}

/** Build the child environment from the allowlist (case-insensitive on Windows). */
export function buildEnv(
  parent: NodeJS.ProcessEnv,
  allowlist: readonly string[],
  extra: Record<string, string> = {},
): Record<string, string> {
  const wanted = new Set(allowlist.map((n) => (process.platform === 'win32' ? n.toUpperCase() : n)))
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue
    const key = process.platform === 'win32' ? name.toUpperCase() : name
    if (wanted.has(key)) env[name] = value
  }
  return { ...env, ...extra }
}

function redactArgv(argv: readonly string[], redact: readonly string[]): string[] {
  if (redact.length === 0) return [...argv]
  return argv.map((arg) => redact.reduce((acc, secret) => (secret ? acc.split(secret).join('***') : acc), arg))
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    // Already gone.
  }
}

/**
 * Run a command and capture its output. Resolves with the result regardless of
 * the exit code; rejects only when the process cannot be started or is aborted.
 */
export function run(opts: RunOptions): Promise<RunResult> {
  const argv = [...opts.argv]
  if (argv.length === 0 || !argv[0]) return Promise.reject(new CommandError('empty argv', argv))
  for (const arg of argv) {
    if (typeof arg !== 'string') return Promise.reject(new CommandError('argv must contain only strings', argv))
    if (arg.includes('\0')) return Promise.reject(new CommandError('argv must not contain NUL bytes', argv))
  }
  const timeoutMs = opts.timeoutMs ?? 60_000
  const maxBytes = opts.maxOutputBytes ?? 10 * 1024 * 1024
  const allowlist = opts.replaceEnvAllowlist
    ? (opts.envAllowlist ?? [])
    : [...DEFAULT_ENV_ALLOWLIST, ...(opts.envAllowlist ?? [])]
  const env = buildEnv(process.env, allowlist, opts.env)
  const log = (entry: RunLogEntry) => opts.logger?.({ ...entry, argv: redactArgv(entry.argv, opts.redact ?? []) })

  return new Promise<RunResult>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new CommandError('aborted before start', argv, undefined, { cause: opts.signal.reason }))
      return
    }
    const started = performance.now()
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: opts.cwd,
      env,
      shell: false,
      windowsHide: true,
      // Own process group on POSIX so a timeout can kill grandchildren too.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let truncated = false
    let timedOut = false
    let settled = false

    const collect = (chunks: Buffer[], size: () => number, add: (n: number) => void) => (chunk: Buffer) => {
      const room = maxBytes - size()
      if (room <= 0) {
        truncated = true
        return
      }
      const piece = chunk.length > room ? chunk.subarray(0, room) : chunk
      if (piece.length < chunk.length) truncated = true
      chunks.push(piece)
      add(piece.length)
    }
    child.stdout.on('data', collect(out, () => outBytes, (n) => (outBytes += n)))
    child.stderr.on('data', collect(err, () => errBytes, (n) => (errBytes += n)))

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid)
    }, timeoutMs)
    const onAbort = () => killTree(child.pid)
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      const durationMs = Math.round(performance.now() - started)
      const stdoutBytes = Buffer.concat(out)
      const result: RunResult = {
        exitCode,
        signal,
        stdout: stdoutBytes.toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        stdoutBytes: new Uint8Array(stdoutBytes.buffer, stdoutBytes.byteOffset, stdoutBytes.byteLength),
        durationMs,
        timedOut,
        truncated,
      }
      log({
        argv,
        cwd: opts.cwd,
        exitCode,
        signal,
        durationMs,
        timedOut,
        truncated,
        ...(error ? { error: error.message } : {}),
      })
      if (error) reject(new CommandError(`failed to start ${argv[0]}: ${error.message}`, argv, result, { cause: error }))
      else if (opts.signal?.aborted && !timedOut) {
        reject(new CommandError('aborted', argv, result, { cause: opts.signal.reason }))
      } else resolve(result)
    }

    child.on('error', (error) => finish(null, null, error))
    child.on('close', (code, signal) => finish(code, signal))

    child.stdin.on('error', () => {
      // EPIPE when the child exits before reading stdin; the exit code tells the story.
    })
    if (opts.input !== undefined) child.stdin.end(opts.input)
    else child.stdin.end()
  })
}

/** Like {@link run}, but rejects with {@link CommandError} on timeout or non-zero exit. */
export async function runChecked(opts: RunOptions): Promise<RunResult> {
  const result = await run(opts)
  if (result.timedOut) {
    throw new CommandError(`${opts.argv[0]} timed out after ${opts.timeoutMs ?? 60_000} ms`, opts.argv, result)
  }
  if (result.exitCode !== 0) {
    const tail = result.stderr.trim().split('\n').slice(-5).join('\n')
    throw new CommandError(`${opts.argv[0]} exited with ${result.exitCode}${tail ? `: ${tail}` : ''}`, opts.argv, result)
  }
  return result
}

/** Locate an executable on PATH without a shell. Returns null when absent. */
export async function which(command: string): Promise<string | null> {
  const finder = process.platform === 'win32' ? 'where' : 'which'
  try {
    const result = await run({ argv: [finder, command], timeoutMs: 10_000 })
    if (result.exitCode !== 0) return null
    return result.stdout.split(/\r?\n/).find((l) => l.trim())?.trim() ?? null
  } catch {
    return null
  }
}

/** First line of `<command> <versionFlag>`, or null when unavailable. */
export async function toolVersion(command: string, versionArgs: readonly string[] = ['--version']): Promise<string | null> {
  try {
    const result = await run({ argv: [command, ...versionArgs], timeoutMs: 15_000 })
    const text = `${result.stdout}\n${result.stderr}`.trim()
    if (result.exitCode !== 0 && !text) return null
    return text.split(/\r?\n/)[0]?.trim() ?? null
  } catch {
    return null
  }
}

export { type FileLockOptions, withFileLock } from './lock.ts'
