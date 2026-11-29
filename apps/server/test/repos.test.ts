import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RepoAccessError, RepoCache } from '../src/repos/cache.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

/** A repository with two commits (tag v1 on the first) and a bare copy to clone from. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corrector-repos-'))
  const repo = join(root, 'course')
  mkdirSync(repo)
  writeFileSync(join(repo, 'sheet.md'), 'v1')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'one')
  git(repo, 'tag', 'v1')
  writeFileSync(join(repo, 'sheet.md'), 'v2')
  git(repo, 'commit', '-q', '-am', 'two')
  const bare = join(root, 'remote.git')
  git(root, 'clone', '-q', '--bare', repo, bare)
  // A gh that is installed but not logged in.
  const fakeGh = join(root, 'fake-gh.cjs')
  writeFileSync(fakeGh, "process.stderr.write('To get started with GitHub CLI, please run:  gh auth login\\n'); process.exit(4)\n")
  return { root, repo, bare, gh: [process.execPath, fakeGh] }
}

describe('RepoCache', () => {
  it('falls back to plain git when gh cannot clone', async () => {
    const { root, bare, gh } = setup()
    const repos = new RepoCache({ reposRoot: join(root, 'cache'), git: ['git'], gh, cloneUrl: () => bare })
    const snap = await repos.snapshot({ kind: 'github', owner: 'course', repo: 'physik' }, 'job1')
    expect(snap.commitSha).toBe(git(bare, 'rev-parse', 'main'))
    expect(existsSync(join(snap.worktreePath, 'sheet.md'))).toBe(true)
  })

  it('explains both failures when neither gh nor git can clone', async () => {
    const { root, gh } = setup()
    const repos = new RepoCache({ reposRoot: join(root, 'cache'), git: ['git'], gh, cloneUrl: () => join(root, 'missing.git') })
    const error = await repos.snapshot({ kind: 'github', owner: 'course', repo: 'physik' }, 'job1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RepoAccessError)
    expect((error as Error).message).toMatch(/cannot clone course\/physik \(gh: .*gh auth login.*; git: .*\)\. Run `gh auth login`/)
    expect(existsSync(join(root, 'cache', 'course', 'physik'))).toBe(false)
  })

  it('pins a local repository to the requested ref', async () => {
    const { root, repo } = setup()
    const repos = new RepoCache({ reposRoot: join(root, 'cache'), git: ['git'], gh: ['gh'] })
    const first = git(repo, 'rev-parse', 'v1')
    expect((await repos.snapshot({ kind: 'local', path: repo, ref: 'v1' }, 'job1')).commitSha).toBe(first)
    expect((await repos.resolve({ kind: 'local', path: repo, ref: 'main~1' })).commitSha).toBe(first)
    expect((await repos.resolve({ kind: 'local', path: repo })).commitSha).toBe(git(repo, 'rev-parse', 'HEAD'))
    await expect(repos.resolve({ kind: 'local', path: repo, ref: 'no-such-branch' })).rejects.toThrow(/cannot resolve ref 'no-such-branch'/)
  })

  it('refuses a ref for a directory that is not a git repository', async () => {
    const { root } = setup()
    const plain = join(root, 'plain')
    mkdirSync(plain)
    const repos = new RepoCache({ reposRoot: join(root, 'cache'), git: ['git'], gh: ['gh'] })
    await expect(repos.snapshot({ kind: 'local', path: plain, ref: 'main' }, 'job1')).rejects.toThrow(/not a git repository/)
    expect((await repos.snapshot({ kind: 'local', path: plain }, 'job1')).commitSha).toBe('local')
  })
})
