import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { checkPackPythonModules } from '../src/health.ts'

describe('doctor: Python modules of domain packs', () => {
  it('flags packs whose modules are missing, as optional checks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'corrector-health-'))
    // Stand-in interpreter: reports "sympy" and "pytest" as missing, whatever is asked.
    const fake = join(root, 'fake-python.cjs')
    writeFileSync(fake, 'process.stdout.write("sympy,pytest\\n")\n')
    const config = await loadConfig(join(root, 'home'))
    config.compute.python = [process.execPath, fake]

    const checks = await checkPackPythonModules(config)
    const byName = Object.fromEntries(checks.map((c) => [c.name, c]))
    expect(byName['python:physics']).toMatchObject({ ok: false, optional: true, version: 'numpy, sympy, scipy' })
    expect(byName['python:physics']!.hint).toMatch(/missing sympy: .*pip install sympy/)
    expect(byName['python:programming']!.hint).toMatch(/missing pytest/)
    expect(checks.every((c) => c.optional)).toBe(true)
  })

  it('skips the check when the interpreter cannot run', async () => {
    const config = await loadConfig(join(mkdtempSync(join(tmpdir(), 'corrector-health-')), 'home'))
    config.compute.python = ['/nonexistent/python3']
    expect(await checkPackPythonModules(config)).toEqual([])
  })
})
