/**
 * Repository cache: partial clones under reposRoot/<owner>/<repo>, one pinned
 * detached worktree per job outside the job directory. All commands go through
 * @corrector/runner (argv arrays, timeouts) — never a shell string.
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RepoRef } from '@corrector/core'
import { type RunLogger, runChecked } from '@corrector/runner'

export interface RepoCacheOptions {
  reposRoot: string
  git: string[]
  gh: string[]
  logger?: RunLogger
  /** URL for the plain-git fallback clone (default https://github.com/<owner>/<repo>.git). */
  cloneUrl?: (owner: string, repo: string) => string
}

/** A repository could not be cloned, resolved or pinned. */
export class RepoAccessError extends Error {
  readonly code: string
  constructor(message: string, code = 'REPO_ACCESS') {
    super(message)
    this.name = 'RepoAccessError'
    this.code = code
  }
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return (text.split(/\r?\n/).find((l) => l.trim()) ?? text).trim().slice(0, 200)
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
  /** Clone/fetch in progress per clone directory: concurrent callers share it. */
  private readonly syncing = new Map<string, Promise<string>>()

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

  /**
   * Clone (once, blob-less) and fetch the latest state — submissions are often pushed minutes
   * before grading. Concurrent calls for one repository share a single clone/fetch: two clones
   * into the same directory would delete each other's work, and parallel fetches fight over
   * ref locks.
   */
  ensureClone(owner: string, repo: string): Promise<string> {
    const dir = this.cloneDir(owner, repo)
    const running = this.syncing.get(dir)
    if (running) return running
    const sync = (async () => {
      if (!existsSync(join(dir, '.git')) && !existsSync(join(dir, 'HEAD'))) {
        await mkdir(join(this.opts.reposRoot, owner), { recursive: true })
        await this.cloneInto(owner, repo, dir)
      }
      await this.git(['-C', dir, 'fetch', '--prune', 'origin'])
      return dir
    })().finally(() => this.syncing.delete(dir))
    this.syncing.set(dir, sync)
    return sync
  }

  /**
   * gh first (its login covers private repositories), then plain git, which works with a git
   * credential helper, for public repositories and behind credential-injecting proxies.
   */
  private async cloneInto(owner: string, repo: string, dir: string): Promise<void> {
    const attempts: string[] = []
    try {
      await this.gh(['repo', 'clone', `${owner}/${repo}`, dir, '--', '--filter=blob:none', '--no-checkout'])
      return
    } catch (error) {
      attempts.push(`gh: ${firstLine(error)}`)
      // The directory is ours (inside reposRoot) and holds no usable clone.
      await rm(dir, { recursive: true, force: true })
    }
    const url = this.opts.cloneUrl?.(owner, repo) ?? `https://github.com/${owner}/${repo}.git`
    try {
      await this.git(['clone', '--filter=blob:none', '--no-checkout', '--', url, dir])
      return
    } catch (error) {
      attempts.push(`git: ${firstLine(error)}`)
      await rm(dir, { recursive: true, force: true })
    }
    throw new RepoAccessError(
      `cannot clone ${owner}/${repo} (${attempts.join('; ')}). ` +
        'Run `gh auth login` (and `gh auth setup-git`), or check that this account can read the repository.',
    )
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
    if (ref.kind === 'upload') throw new RepoAccessError('uploaded files are not a repository', 'INVALID_INPUT')
    const gitDir = resolve(ref.path)
    if (!existsSync(join(gitDir, '.git'))) {
      if (ref.ref) throw new RepoAccessError(`ref '${ref.ref}' given, but ${gitDir} is not a git repository`, 'INVALID_INPUT')
      // Not a git repository: grade the directory as it is.
      return { gitDir, commitSha: 'local', worktreePath: gitDir }
    }
    const commitSha = await this.resolveRef(gitDir, ref.ref, false)
    const worktreePath = join(this.opts.reposRoot, '_local-worktrees', jobId)
    await this.addWorktree(gitDir, commitSha, worktreePath)
    return { gitDir, commitSha, worktreePath }
  }

  /** Resolve a repository to a commit without creating a worktree (file browser, path rules). */
  async resolve(ref: RepoRef): Promise<{ gitDir: string; commitSha: string }> {
    if (ref.kind === 'github') {
      const gitDir = await this.ensureClone(ref.owner, ref.repo)
      return { gitDir, commitSha: await this.resolveRef(gitDir, ref.ref, true) }
    }
    if (ref.kind === 'upload') throw new RepoAccessError('uploaded files are not a repository', 'INVALID_INPUT')
    const gitDir = resolve(ref.path)
    if (!existsSync(join(gitDir, '.git'))) {
      if (ref.ref) throw new RepoAccessError(`ref '${ref.ref}' given, but ${gitDir} is not a git repository`, 'INVALID_INPUT')
      return { gitDir, commitSha: 'local' }
    }
    return { gitDir, commitSha: await this.resolveRef(gitDir, ref.ref, false) }
  }

  /** One directory level of the repository at a commit. */
  async listTree(gitDir: string, commitSha: string, path = ''): Promise<{ name: string; path: string; type: 'file' | 'dir' }[]> {
    const clean = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (clean.split('/').includes('..')) throw new Error('invalid path')
    if (commitSha === 'local') {
      const entries = await readdir(join(gitDir, clean), { withFileTypes: true })
      return entries
        .filter((e) => e.name !== '.git' && (e.isFile() || e.isDirectory()))
        .map((e) => ({ name: e.name, path: clean ? `${clean}/${e.name}` : e.name, type: e.isDirectory() ? ('dir' as const) : ('file' as const) }))
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
    }
    const r = await this.git(['-C', gitDir, 'ls-tree', '-z', clean ? `${commitSha}:${clean}` : commitSha])
    return r.stdout
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [meta, name = ''] = line.split('\t')
        const type = meta?.split(' ')[1] === 'tree' ? ('dir' as const) : ('file' as const)
        return { name, path: clean ? `${clean}/${name}` : name, type }
      })
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
  }

  /** Files of the repository at a commit (for path rules and the GUI file browser). */
  async listFiles(gitDir: string, commitSha: string): Promise<string[]> {
    if (commitSha === 'local') {
      const out: string[] = []
      const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          if (e.name === '.git' || e.name === 'node_modules') continue
          if (e.isDirectory()) await walk(join(dir, e.name), `${prefix}${e.name}/`)
          else if (e.isFile()) out.push(`${prefix}${e.name}`)
        }
      }
      await walk(gitDir, '')
      return out.sort()
    }
    const r = await this.git(['-C', gitDir, 'ls-tree', '-r', '--name-only', '-z', commitSha])
    return r.stdout.split('\0').filter(Boolean)
  }
}
