/**
 * Local, disposable copies: uploaded inputs, repository checkouts/worktrees and
 * per-job extraction/rendering caches. Reports, exports, verifications, settings
 * and API keys are _not_ cache and are never removed here.
 */
import { existsSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ServerConfig } from './config.ts'
import type { JobStore } from './jobs/store.ts'
import type { RepoCache } from './repos/cache.ts'

const ACTIVE_STATUSES = new Set(['queued', 'running', 'awaiting-input', 'publishing'])
const JOB_CACHE_DIRS = ['text', 'pages', 'crops', 'ocr']
const JOB_CACHE_FILES = ['ocr-pages.json']

export interface CacheDeps {
  config: ServerConfig
  store: JobStore
  repos: RepoCache
}

export interface CacheUsage {
  bytes: number
  files: number
  activeJobs: number
  parts: { uploads: number; repositories: number; derived: number }
}

export interface CacheCleared {
  freedBytes: number
  freedFiles: number
  jobs: number
}

export class CacheError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.name = 'CacheError'
    this.code = code
  }
}

interface Usage {
  bytes: number
  files: number
}

async function pathUsage(path: string): Promise<Usage> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { bytes: 0, files: 0 }
    throw error
  }
  if (info.isFile()) return { bytes: info.size, files: 1 }
  if (!info.isDirectory()) return { bytes: 0, files: 0 }
  let bytes = 0
  let files = 0
  for (const entry of await readdir(path, { withFileTypes: true })) {
    // Do not follow links: a cache entry must not lead outside its own directory.
    if (entry.isSymbolicLink()) continue
    const part = await pathUsage(join(path, entry.name))
    bytes += part.bytes
    files += part.files
  }
  return { bytes, files }
}

/** GitHub clones under reposRoot/<owner>/<repo>; the underscore folders have their own roles. */
async function cachedRepos(reposRoot: string): Promise<string[]> {
  if (!existsSync(reposRoot)) return []
  const out: string[] = []
  for (const owner of await readdir(reposRoot, { withFileTypes: true })) {
    if (!owner.isDirectory() || owner.name.startsWith('_') || owner.name.startsWith('.')) continue
    const ownerDir = join(reposRoot, owner.name)
    for (const repo of await readdir(ownerDir, { withFileTypes: true })) {
      if (!repo.isDirectory()) continue
      const dir = join(ownerDir, repo.name)
      if (existsSync(join(dir, '.git')) || existsSync(join(dir, 'HEAD'))) out.push(dir)
    }
  }
  return out
}

export async function cacheUsage(deps: CacheDeps): Promise<CacheUsage> {
  const { config, store } = deps
  const uploads = await pathUsage(join(config.reposRoot, '_uploads'))
  const localWorktrees = await pathUsage(join(config.reposRoot, '_local-worktrees'))
  let repositoryBytes = localWorktrees.bytes
  let repositoryFiles = localWorktrees.files
  for (const dir of await cachedRepos(config.reposRoot)) {
    const part = await pathUsage(dir)
    repositoryBytes += part.bytes
    repositoryFiles += part.files
  }

  let derivedBytes = 0
  let derivedFiles = 0
  const jobs = await store.list()
  for (const job of jobs) {
    const dir = store.dir(job.id)
    for (const name of [...JOB_CACHE_DIRS, ...JOB_CACHE_FILES]) {
      const part = await pathUsage(join(dir, name))
      derivedBytes += part.bytes
      derivedFiles += part.files
    }
  }
  return {
    bytes: uploads.bytes + repositoryBytes + derivedBytes,
    files: uploads.files + repositoryFiles + derivedFiles,
    activeJobs: jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).length,
    parts: { uploads: uploads.bytes, repositories: repositoryBytes, derived: derivedBytes },
  }
}

/**
 * Remove all disposable local copies. Job records, reports, exports, verification
 * files, settings and secrets stay. Jobs that lose their input snapshot cannot be
 * run again until their inputs are supplied again.
 */
export async function clearCache(deps: CacheDeps): Promise<CacheCleared> {
  const { config, store, repos } = deps
  const jobs = await store.list()
  if (jobs.some((job) => ACTIVE_STATUSES.has(job.status))) {
    throw new CacheError('finish or cancel running jobs before clearing the cache', 'JOBS_RUNNING')
  }
  const before = await cacheUsage(deps)

  for (const job of jobs) {
    const dir = store.dir(job.id)
    for (const name of JOB_CACHE_DIRS) await rm(join(dir, name), { recursive: true, force: true })
    for (const name of JOB_CACHE_FILES) await rm(join(dir, name), { force: true })

    const worktree = job.snapshot.worktreePath
    if (!worktree) continue
    if (job.snapshot.commitSha === 'upload') {
      await rm(worktree, { recursive: true, force: true })
    } else if (job.snapshot.commitSha !== 'local') {
      const ref = job.input.repo
      const gitDir = ref.kind === 'github' ? repos.cloneDir(ref.owner, ref.repo) : ref.kind === 'local' ? resolve(ref.path) : undefined
      // A plain local directory (commitSha 'local') is the user's source, never cache.
      if (gitDir && existsSync(worktree)) await repos.removeWorktree(gitDir, worktree).catch(() => undefined)
    }
  }

  await rm(join(config.reposRoot, '_uploads'), { recursive: true, force: true })
  await rm(join(config.reposRoot, '_local-worktrees'), { recursive: true, force: true })
  for (const dir of await cachedRepos(config.reposRoot)) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  if (existsSync(config.reposRoot)) {
    for (const owner of await readdir(config.reposRoot, { withFileTypes: true })) {
      if (!owner.isDirectory() || owner.name.startsWith('_') || owner.name.startsWith('.')) continue
      const ownerDir = join(config.reposRoot, owner.name)
      if ((await readdir(ownerDir)).length === 0) await rm(ownerDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  const after = await cacheUsage(deps)
  return {
    freedBytes: Math.max(0, before.bytes - after.bytes),
    freedFiles: Math.max(0, before.files - after.files),
    jobs: jobs.length,
  }
}
