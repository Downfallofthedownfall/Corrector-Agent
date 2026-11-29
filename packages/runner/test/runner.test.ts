import { describe, expect, it } from 'vitest'
import { buildEnv, CommandError, run, runChecked, type RunLogEntry } from '../src/index.ts'

const node = process.execPath

describe('run', () => {
  it('passes arguments verbatim without a shell', async () => {
    const tricky = ['a b', '"quoted"', '$(echo pwned)', '; rm -rf /', '&& calc', '%PATH%', '`id`']
    const r = await run({ argv: [node, '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...tricky] })
    expect(r.exitCode).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(tricky)
  })

  it('writes input to stdin', async () => {
    const r = await run({
      argv: [node, '-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(s.toUpperCase()))'],
      input: 'hello',
    })
    expect(r.stdout).toBe('HELLO')
  })

  it('reports non-zero exit codes without throwing; runChecked throws', async () => {
    const argv = [node, '-e', 'process.stderr.write("boom"); process.exit(3)']
    const r = await run({ argv })
    expect(r.exitCode).toBe(3)
    expect(r.stderr).toBe('boom')
    await expect(runChecked({ argv })).rejects.toThrow(/exited with 3: boom/)
  })

  it('kills the process on timeout', async () => {
    const r = await run({ argv: [node, '-e', 'setTimeout(() => {}, 60000)'], timeoutMs: 300 })
    expect(r.timedOut).toBe(true)
    expect(r.durationMs).toBeLessThan(10_000)
  })

  it('caps captured output', async () => {
    const r = await run({ argv: [node, '-e', 'process.stdout.write("x".repeat(100000))'], maxOutputBytes: 1000 })
    expect(r.stdout.length).toBe(1000)
    expect(r.truncated).toBe(true)
  })

  it('does not forward variables outside the allowlist', async () => {
    process.env.CORRECTOR_TEST_SECRET = 'top-secret'
    process.env.GH_TOKEN_FAKE_FOR_TEST = 'ghp_fake'
    try {
      const script = 'process.stdout.write(JSON.stringify([process.env.CORRECTOR_TEST_SECRET ?? null, process.env.GH_TOKEN_FAKE_FOR_TEST ?? null, process.env.EXTRA ?? null]))'
      const r = await run({ argv: [node, '-e', script], env: { EXTRA: 'yes' } })
      expect(JSON.parse(r.stdout)).toEqual([null, null, 'yes'])
      const allowed = await run({ argv: [node, '-e', script], envAllowlist: ['CORRECTOR_TEST_SECRET'] })
      expect(JSON.parse(allowed.stdout)[0]).toBe('top-secret')
    } finally {
      delete process.env.CORRECTOR_TEST_SECRET
      delete process.env.GH_TOKEN_FAKE_FOR_TEST
    }
  })

  it('logs one redacted entry per run', async () => {
    const entries: RunLogEntry[] = []
    await run({ argv: [node, '-e', '0', 'token=abc123'], logger: (e) => entries.push(e), redact: ['abc123'] })
    expect(entries).toHaveLength(1)
    expect(entries[0]!.argv.at(-1)).toBe('token=***')
    expect(entries[0]!.exitCode).toBe(0)
  })

  it('rejects when the program does not exist', async () => {
    await expect(run({ argv: ['corrector-definitely-missing-binary'] })).rejects.toBeInstanceOf(CommandError)
  })

  it('rejects empty argv and NUL bytes', async () => {
    await expect(run({ argv: [] })).rejects.toThrow(/empty argv/)
    await expect(run({ argv: [node, 'a\0b'] })).rejects.toThrow(/NUL/)
  })

  it('honours an abort signal', async () => {
    const controller = new AbortController()
    const pending = run({ argv: [node, '-e', 'setTimeout(() => {}, 60000)'], signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    await expect(pending).rejects.toThrow(/aborted/)
  })
})

describe('buildEnv', () => {
  it('matches names case-insensitively on Windows only', () => {
    const env = buildEnv({ Path: '/bin', SECRET: 'x' }, ['PATH'])
    if (process.platform === 'win32') expect(env).toEqual({ Path: '/bin' })
    else expect(env).toEqual({})
  })
})
