/**
 * Repository cache: partial clones under reposRoot/<owner>/<repo>, one pinned
 * detached worktree per job outside the job directory. All commands go through
 * @corrector/runner (argv arrays, timeouts) — never a shell string.
 */
import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RepoRef } from '@corrector/core'
import { type RunLogger, runChecked } from '@corrector/runner'

export interface RepoCacheOptions {
  reposRoot: string
  git: string[]
  gh: string[]
  logger?: RunLogger
}

export interface ResolvedRepo {
  /** Directory of the cached clone (or the local repository). */
  gitDir: string
  commitSha: string
  /** Detached worktree pinned to commitSha. */
  worktreePath: string
}

const SHA = /^[0-9a-f]{40}$/

export class RepoCache {
  private readonly opts: RepoCacheOptions

  constructor(opts: RepoCacheOptions) {
    this.opts = opts
  }

  private git(args: string[], timeoutMs = 300_000) {
    const [bin, ...pre] = this.opts.git
    return runChecked({ argv: [bin!, ...pre, ...args], timeoutMs, logger: this.opts.logger, env: { GIT_TERMINAL_PROMPT: '0' } })
  }

  private gh(args: string[], timeoutMs = 300_000) {
    const [bin, ...pre] = this.opts.gh
    return runChecked({ argv: [bin!, ...pre, ...args], timeoutMs, logger: this.opts.logger, env: { GIT_TERMINAL_PROMPT: '0' } })
  }

  cloneDir(owner: string, repo: string): string {
    return join(this.opts.reposRoot, owner, repo)
  }

  /** Clone (once, blob-less) and fetch the latest state — submissions are often pushed minutes before grading. */
  async ensureClone(owner: string, repo: string): Promise<string> {
    const dir = this.cloneDir(owner, repo)
    if (!existsSync(join(dir, '.git')) && !existsSync(join(dir, 'HEAD'))) {
      await mkdir(join(this.opts.reposRoot, owner), { recursive: true })
      // gh handles authentication from its own login state.
      await this.gh(['repo', 'clone', `${owner}/${repo}`, dir, '--', '--filter=blob:none', '--no-checkout'])
    }
    await this.git(['-C', dir, 'fetch', '--prune', 'origin'])
    return dir
  }

  async defaultBranch(gitDir: string): Promise<string> {
    try {
      await this.git(['-C', gitDir, 'remote', 'set-head', 'origin', '--auto'], 120_000)
    } catch {
      // Offline or no permission: fall back to the existing symbolic ref.
    }
    const r = await this.git(['-C', gitDir, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
    return r.stdout.trim().replace(/^origin\//, '')
  }

  async resolveRef(gitDir: string, ref: string | undefined, remote: boolean): Promise<string> {
    const target = ref ?? (remote ? `origin/${await this.defaultBranch(gitDir)}` : 'HEAD')
    const candidates = remote && ref && !SHA.test(ref) ? [`origin/${ref}`, ref] : [target]
    for (const candidate of candidates) {
      try {
        const r = await this.git(['-C', gitDir, 'rev-parse', '--verify', '--end-of-options', `${candidate}^{commit}`], 60_000)
        const sha = r.stdout.trim()
        if (SHA.test(sha)) return sha
      } catch {
        // Try the next candidate.
      }
    }
    throw new Error(`cannot resolve ref '${ref ?? target}'`)
  }

  /** Create the pinned worktree for a job (idempotent). */
  async addWorktree(gitDir: string, commitSha: string, path: string): Promise<void> {
    if (existsSync(path)) return
    await mkdir(resolve(path, '..'), { recursive: true })
    await this.git(['-C', gitDir, 'worktree', 'add', '--detach', path, commitSha])
  }

  async removeWorktree(gitDir: string, path: string): Promise<void> {
    try {
      await this.git(['-C', gitDir, 'worktree', 'remove', '--force', path])
    } catch {
      await rm(path, { recursive: true, force: true })
      await this.git(['-C', gitDir, 'worktree', 'prune']).catch(() => undefined)
    }
  }

  /** Fetch + resolve + pin. Local repositories get a worktree too when they are git repositories. */
  async snapshot(ref: RepoRef, jobId: string): Promise<ResolvedRepo> {
    if (ref.kind === 'github') {
      const gitDir = await this.ensureClone(ref.owner, ref.repo)
      const commitSha = await this.resolveRef(gitDir, ref.ref, true)
      const worktreePath = join(gitDir, 'worktrees', jobId)
      await this.addWorktree(gitDir, commitSha, worktreePath)
      return { gitDir, commitSha, worktreePath }
    }
    const gitDir = resolve(ref.path)
    if (!existsSync(join(gitDir, '.git'))) {
      // Not a git repository: grade the directory as it is.
      return { gitDir, commitSha: 'local', worktreePath: gitDir }
    }
    const commitSha = await this.resolveRef(gitDir, undefined, false)
    const worktreePath = join(this.opts.reposRoot, '_local-worktrees', jobId)
    await this.addWorktree(gitDir, commitSha, worktreePath)
    return { gitDir, commitSha, worktreePath }
  }

  /** Files of the repository at a commit (for path rules and the GUI file browser). */
  async listFiles(gitDir: string, commitSha: string): Promise<string[]> {
    const r = await this.git(['-C', gitDir, 'ls-tree', '-r', '--name-only', '-z', commitSha])
    return r.stdout.split('\0').filter(Boolean)
  }
}
