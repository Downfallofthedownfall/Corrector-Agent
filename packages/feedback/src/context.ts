import type { Job } from '@corrector/core'
import { run } from '@corrector/runner'

export interface ExecResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Runs one command (argv array, never a shell). Injected so tests can stub gh/git. */
export type Exec = (argv: readonly string[], opts?: { cwd?: string }) => Promise<ExecResult>

export interface PublishContext {
  job: Job
  exec: Exec
  /** argv prefix for the GitHub CLI. */
  gh: readonly string[]
  /** argv prefix for git. */
  git: readonly string[]
  /** Clone of the repository (repo cache); required for new review PRs. */
  repoDir?: string | undefined
  now?: (() => Date) | undefined
}

export type PublishErrorCode =
  | 'GH_AUTH'
  | 'NOT_GITHUB'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'PLAN_MISMATCH'
  | 'BRANCH_EXISTS'
  | 'BASE_MOVED'
  | 'UNSAFE_BRANCH'
  | 'NO_REPO_CACHE'
  | 'STEP_FAILED'
  | 'INVALID_OUTPUT'
  | 'NOTHING_TO_REVERT'

export class PublishError extends Error {
  readonly code: PublishErrorCode
  /** Records of steps that succeeded before the failure (partial success). */
  readonly records: import('@corrector/core').PublishRecord[]
  constructor(message: string, code: PublishErrorCode, records: import('@corrector/core').PublishRecord[] = [], options?: ErrorOptions) {
    super(message, options)
    this.name = 'PublishError'
    this.code = code
    this.records = records
  }
}

/** Environment the publisher's gh/git may use (its own login state, or a token the user exported). */
const PUBLISHER_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GIT_ASKPASS', 'SSH_ASKPASS']

export function defaultExec(timeoutMs = 120_000): Exec {
  return async (argv, opts) => {
    const r = await run({
      argv,
      timeoutMs,
      envAllowlist: PUBLISHER_ENV,
      env: { GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
    return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut }
  }
}

/** Classify a failed gh/git call into a stable error. */
export function failure(argv: readonly string[], r: ExecResult, records: import('@corrector/core').PublishRecord[] = []): PublishError {
  const tail = r.stderr.trim().split('\n').slice(-4).join('\n') || `exit ${r.exitCode}`
  const text = `${argv.slice(0, 4).join(' ')} …: ${r.timedOut ? 'timed out' : tail}`
  if (/HTTP 401|not logged in|authentication|gh auth login/i.test(r.stderr)) return new PublishError(text, 'GH_AUTH', records)
  if (/HTTP 403|permission|forbidden|Resource not accessible/i.test(r.stderr)) return new PublishError(text, 'FORBIDDEN', records)
  if (/HTTP 404|not found|Could not resolve/i.test(r.stderr)) return new PublishError(text, 'NOT_FOUND', records)
  return new PublishError(text, 'STEP_FAILED', records)
}

export async function execOk(ctx: PublishContext, argv: readonly string[], cwd?: string): Promise<string> {
  const r = await ctx.exec(argv, cwd ? { cwd } : undefined)
  if (r.exitCode !== 0 || r.timedOut) throw failure(argv, r)
  return r.stdout
}

export function githubRepo(ctx: PublishContext): { owner: string; repo: string; slug: string } {
  const ref = ctx.job.input.repo
  if (ref.kind !== 'github') throw new PublishError('issue and PR feedback need a GitHub repository', 'NOT_GITHUB')
  return { owner: ref.owner, repo: ref.repo, slug: `${ref.owner}/${ref.repo}` }
}

/** `gh auth status`: fail before planning anything when gh is not logged in. */
export async function assertGhAuth(ctx: PublishContext): Promise<void> {
  const argv = [...ctx.gh, 'auth', 'status']
  const r = await ctx.exec(argv)
  if (r.exitCode !== 0) {
    throw new PublishError('GitHub CLI is not logged in: run `gh auth login`', 'GH_AUTH')
  }
}
