import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import { childEnv, notificationToEvents } from '../src/harness/driver.ts'
import { patchYaml, pluginEntry } from '../src/harness/patch.ts'
import { kickoffPrompt } from '../src/harness/prompt.ts'
import { loadConfig } from '../src/config.ts'
import { intake, intakeUpload } from '../src/intake.ts'
import { JobStore } from '../src/jobs/store.ts'
import { RepoCache } from '../src/repos/cache.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corrector-server-'))
  const home = join(root, 'home')
  const repo = join(root, 'course-repo')
  mkdirSync(join(repo, 'anna', 'Physik'), { recursive: true })
  mkdirSync(join(repo, 'Ubungen', 'Physik'), { recursive: true })
  writeFileSync(join(repo, 'anna', 'Physik', 'Physik W45.pdf'), '%PDF-1.4 submission')
  writeFileSync(join(repo, 'Ubungen', 'Physik', 'Blatt03.pdf'), '%PDF-1.4 assignment')
  git(repo, 'init', '-q')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  return { root, home, repo }
}

describe('config', () => {
  it('fills defaults under CORRECTOR_HOME and reads config.yaml', async () => {
    const { home } = setup()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'config.yaml'), 'model: { id: deepseek-v4-pro, vision: false }\ndefaults: { reportLang: de, summaryLang: zh }\n')
    const config = await loadConfig(home)
    expect(config.model).toMatchObject({ provider: 'deepseek-official', id: 'deepseek-v4-pro', vision: false, reasoningEffort: 'high' })
    expect(config.jobsRoot).toBe(join(home, 'jobs'))
    expect(existsSync(config.dshHome)).toBe(true)
    expect(config.defaults.summaryLang).toBe('zh')
    // An explicit effort wins over the default.
    writeFileSync(join(home, 'config.yaml'), 'model: { reasoningEffort: low }\n')
    expect((await loadConfig(home)).model.reasoningEffort).toBe('low')
  })
})

describe('intake with a local git repository', () => {
  it('pins a worktree to the commit, hashes inputs and stores a draft job', async () => {
    const { home, repo } = setup()
    const config = await loadConfig(home)
    const store = new JobStore(config.jobsRoot)
    const repos = new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] })
    const head = git(repo, 'rev-parse', 'HEAD')

    const job = await intake(
      { config, store, repos },
      {
        repo: { kind: 'local', path: repo },
        submission: { path: 'anna/Physik/Physik W45.pdf' },
        assignment: { path: 'Ubungen/Physik/Blatt03.pdf' },
        priorReview: { kind: 'text', body: '1a) Vorzeichen falsch?' },
        reportLang: 'de',
        summaryLang: 'zh',
        feedback: { mode: 'gui' },
      },
    )
    expect(job.status).toBe('draft')
    expect(job.snapshot.commitSha).toBe(head)
    expect(job.snapshot.files.map((f) => [f.role, f.path])).toEqual([
      ['submission', 'anna/Physik/Physik W45.pdf'],
      ['assignment', 'Ubungen/Physik/Blatt03.pdf'],
    ])
    expect(job.snapshot.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(job.snapshot.priorReview?.body).toBe('1a) Vorzeichen falsch?')
    expect(job.stages.find((s) => s.id === 'intake')?.status).toBe('done')
    // The worktree is a pinned checkout outside the job directory.
    expect(job.snapshot.worktreePath.startsWith(config.jobsRoot)).toBe(false)
    expect(git(job.snapshot.worktreePath, 'rev-parse', 'HEAD')).toBe(head)

    // Later commits do not change the job's snapshot.
    writeFileSync(join(repo, 'anna', 'Physik', 'Physik W45.pdf'), '%PDF-1.4 changed')
    git(repo, 'commit', '-q', '-am', 'change')
    expect(readFileSync(join(job.snapshot.worktreePath, 'anna', 'Physik', 'Physik W45.pdf'), 'utf8')).toBe('%PDF-1.4 submission')

    expect((await store.list()).map((j) => j.id)).toEqual([job.id])
    expect(kickoffPrompt(job)).toContain(`Grade job ${job.id}.`)
    expect(kickoffPrompt(job)).toContain('Prior review: present.')
  })

  it('fails clearly on missing inputs and on a missing assignment', async () => {
    const { home, repo } = setup()
    const config = await loadConfig(home)
    const deps = { config, store: new JobStore(config.jobsRoot), repos: new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] }) }
    const base = { repo: { kind: 'local' as const, path: repo }, reportLang: 'de' as const, summaryLang: 'de' as const, feedback: { mode: 'gui' as const } }
    await expect(intake(deps, { ...base, submission: { path: 'nope.pdf' }, assignment: { path: 'Ubungen/Physik/Blatt03.pdf' } })).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' })
    await expect(intake(deps, { ...base, submission: { path: 'anna/Physik/Physik W45.pdf' } })).rejects.toMatchObject({ code: 'ASSIGNMENT_REQUIRED' })
  })
})

describe('intake with uploaded files', () => {
  const bytes = (text: string) => new TextEncoder().encode(text)

  it('snapshots the assignment and submission outside the job directory', async () => {
    const { home } = setup()
    const config = await loadConfig(home)
    const store = new JobStore(config.jobsRoot)
    const repos = new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] })
    const job = await intakeUpload(
      { config, store, repos },
      {
        repo: { kind: 'upload' },
        submission: { dir: 'submission' },
        assignment: { path: 'assignment/placeholder' },
        reportLang: 'de',
        summaryLang: 'zh',
        feedback: { mode: 'gui' },
      },
      {
        submission: [
          { path: 'src/main.py', data: bytes('print(1)\n') },
          { path: 'test_main.py', data: bytes('assert 1\n') },
        ],
        assignment: { path: 'Blatt 03.pdf', data: bytes('%PDF-1.4 assignment') },
      },
    )
    expect(job.status).toBe('draft')
    expect(job.snapshot.commitSha).toBe('upload')
    expect(job.input.repo).toEqual({ kind: 'upload' })
    expect(job.input.submission).toEqual({ dir: 'submission' })
    expect(job.input.assignment).toEqual({ path: 'assignment/Blatt 03.pdf' })
    expect(job.snapshot.files.map((f) => [f.role, f.path])).toEqual([
      ['submission', 'submission/src/main.py'],
      ['submission', 'submission/test_main.py'],
      ['assignment', 'assignment/Blatt 03.pdf'],
    ])
    expect(job.snapshot.files.find((f) => f.role === 'assignment')!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(job.snapshot.worktreePath.startsWith(config.jobsRoot)).toBe(false)
    expect(job.snapshot.worktreePath.startsWith(config.reposRoot)).toBe(true)
    expect(readFileSync(join(job.snapshot.worktreePath, 'submission', 'src', 'main.py'), 'utf8')).toBe('print(1)\n')
    expect(readFileSync(join(job.snapshot.worktreePath, 'assignment', 'Blatt 03.pdf'), 'utf8')).toBe('%PDF-1.4 assignment')
    expect(kickoffPrompt(job)).toContain(`Grade job ${job.id}.`)
  })

  it('rejects unsafe or duplicate paths and empty uploads', async () => {
    const { home } = setup()
    const config = await loadConfig(home)
    const deps = { config, store: new JobStore(config.jobsRoot), repos: new RepoCache({ reposRoot: config.reposRoot, git: ['git'], gh: ['gh'] }) }
    const base = {
      repo: { kind: 'upload' as const },
      submission: { dir: 'submission' },
      assignment: { path: 'assignment/placeholder' },
      reportLang: 'de' as const,
      summaryLang: 'de' as const,
      feedback: { mode: 'gui' as const },
    }
    const assignment = { path: 'task.pdf', data: bytes('task') }
    await expect(intakeUpload(deps, base, { submission: [], assignment })).rejects.toMatchObject({ code: 'UPLOAD_EMPTY' })
    await expect(
      intakeUpload(deps, base, { submission: [{ path: '../secret.pdf', data: bytes('x') }], assignment }),
    ).rejects.toMatchObject({ code: 'UPLOAD_INVALID' })
    await expect(
      intakeUpload(deps, base, {
        submission: [
          { path: 'same.py', data: bytes('a') },
          { path: 'same.py', data: bytes('b') },
        ],
        assignment,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD_DUPLICATE' })
    await expect(intake(deps, base)).rejects.toMatchObject({ code: 'UPLOAD_REQUIRED' })
  })
})

describe('job store', () => {
  it('rejects malformed ids and updates status', async () => {
    const { home } = setup()
    const config = await loadConfig(home)
    const store = new JobStore(config.jobsRoot)
    expect(() => store.dir('../x')).toThrow(/invalid job id/)
    expect(store.newId()).toMatch(/^[0-9A-Z]{26}$/)
  })
})

describe('harness integration helpers', () => {
  it('generates a patch that mounts the plugin by absolute path with its config', async () => {
    const { home } = setup()
    const config = await loadConfig(home)
    const yaml = patchYaml(config, '/abs/packages/dsh-plugin/dist/index.js')
    const patch = parseYaml(yaml) as { insert: { id: string; name: string; config: Record<string, unknown> }[] }[]
    const entry = patch[0]!.insert[0]!
    expect(entry.id).toBe('corrector')
    expect(entry.name).toBe('/abs/packages/dsh-plugin/dist/index.js')
    expect(entry.config).toMatchObject({ jobsRoot: config.jobsRoot, vision: true })
    expect(pluginEntry().replace(/\\/g, '/')).toMatch(/packages\/dsh-plugin\/(src\/index\.ts|dist\/index\.js)$/)
  })

  it('strips GitHub tokens from the dsh environment and loads sources in development', () => {
    const env = childEnv('/x/src/index.ts', { PATH: '/bin', GH_TOKEN: 'a', github_token: 'b', DEEPSEEK_API_KEY: 'k', NODE_OPTIONS: '--max-old-space-size=4096' })
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.github_token).toBeUndefined()
    expect(env.DEEPSEEK_API_KEY).toBe('k')
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=4096 --conditions=@corrector/source')
    expect(childEnv('/x/dist/index.js', { PATH: '/bin' }).NODE_OPTIONS).toBeUndefined()
  })

  it('maps session events to GUI events', () => {
    const started = new Map<string, number>()
    const call = notificationToEvents(
      { method: 'session.event', params: { sessionId: 's', event: { type: 'tool/call', data: { callId: 'c1', name: 'corrector_job_info', arguments: '{"jobId":"J"}' } } } },
      started,
    )
    expect(call).toEqual([{ type: 'tool.call', callId: 'c1', name: 'corrector_job_info', argsPreview: '{"jobId":"J"}' }])
    const result = notificationToEvents(
      {
        method: 'session.event',
        params: { sessionId: 's', event: { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'Error: x' }] } } } },
      },
      started,
    )
    expect(result[0]).toMatchObject({ type: 'tool.result', callId: 'c1', ok: false, preview: 'Error: x' })
    expect(notificationToEvents({ method: 'session.status', params: {} }, started)).toEqual([])
  })
})

describe('model advice (DeepSeek models, 2026-11)', () => {
  it('flags text-only models with vision on, retired aliases and missing OCR', async () => {
    const { modelAdvice } = await import('../src/config.ts')
    const ocr = { adapter: 'none' as const, command: [], deepseek: { baseUrl: 'https://api.deepseek.com', purpose: 'rich_layout_recognition' as const, apiKeyEnv: 'DEEPSEEK_API_KEY', timeoutMs: 1 } }
    expect(modelAdvice({ model: { provider: 'deepseek-official', id: 'deepseek-flash', vision: true }, ocr })).toEqual([])
    expect(modelAdvice({ model: { provider: 'deepseek-official', id: 'deepseek-v4-pro', vision: true }, ocr })[0]).toContain('does not accept images')
    expect(modelAdvice({ model: { provider: 'deepseek-official', id: 'deepseek-v4-flash', vision: true }, ocr })[0]).toContain('retired alias')
    expect(modelAdvice({ model: { provider: 'deepseek-official', id: 'deepseek-v4-pro', vision: false }, ocr })[0]).toContain('no OCR adapter')
    expect(modelAdvice({ model: { provider: 'deepseek-official', id: 'deepseek-v4-pro', vision: false }, ocr: { ...ocr, adapter: 'deepseek' } })).toEqual([])
  })

  it('passes the OCR adapter and concurrency through to the plugin patch', async () => {
    const { home } = setup()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'config.yaml'), 'model: { id: deepseek-v4-pro, vision: false }\nocr: { adapter: deepseek }\nconcurrency: 2\n')
    const config = await loadConfig(home)
    const entry = (parseYaml(patchYaml(config, '/p.js')) as { insert: { config: { ocr: { adapter: string; deepseek: { apiKeyEnv: string } }; concurrency: number } }[] }[])[0]!.insert[0]!
    expect(entry.config.ocr.adapter).toBe('deepseek')
    expect(entry.config.ocr.deepseek.apiKeyEnv).toBe('DEEPSEEK_API_KEY')
    expect(entry.config.concurrency).toBe(2)
  })
})
