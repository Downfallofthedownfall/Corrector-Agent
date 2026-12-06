import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ReportSchema } from '@corrector/core'
import { describe, expect, it } from 'vitest'
import { claimHoldsStrictly, claimMatches, parseNumber, roundingHalfUnit, runCompute } from '../src/compute.ts'
import { finalizeReport } from '../src/finalize.ts'
import { addFinding, addVerified, setFormalChecks, setStructure, updateCompleteness, verifiedSupportProblem } from '../src/ops.ts'
import { JobWorkspace } from '../src/store.ts'
import { makeTestJob, STRUCTURE } from './helpers.ts'

describe('rounding-aware claims', () => {
  it('parses written numbers', () => {
    expect(parseNumber('4{,}50\\cdot10^8')).toBe(4.5e8)
    expect(parseNumber('−5,98·10^8')).toBe(-5.98e8)
    expect(parseNumber('.5')).toBe(0.5)
    expect(parseNumber('2.92e8')).toBe(2.92e8)
  })

  it('knows the half unit of the last written digit', () => {
    expect(roundingHalfUnit('17')).toBe(0.5)
    expect(roundingHalfUnit('98,01')).toBeCloseTo(0.005, 12)
    expect(roundingHalfUnit('4{,}50\\cdot10^{8}')).toBeCloseTo(0.005e8, 0)
    expect(roundingHalfUnit('4.5e15')).toBeCloseTo(0.05e15, 0)
  })

  it('accepts correct roundings and rejects values that are off (ub06 4a regression)', () => {
    // Earth, per kg: exact E_kin = 4.449e8 J/kg, L = 4.4746e15 m^2/s. The submission rounded
    // omega to 2e-7 first and wrote 4.50e8 (1.1 % off) and 4.5e15 (a correct rounding).
    expect(claimMatches('4{,}50\\cdot10^8', '444933333.33')).toBe(false)
    expect(claimMatches('4,5·10^15', '4474594953736035.5')).toBe(true)
    expect(claimMatches('17', '17.1675')).toBe(true)
    expect(claimMatches('98,01', '98.0102')).toBe(true)
    expect(claimMatches('134', '123.69')).toBe(false)
    expect(claimMatches('1,443', '1.4430')).toBe(true)
  })

  it('ignores a loosened custom tolerance when re-checking', () => {
    expect(claimMatches('4.50e8', '4.449e8', 0.05)).toBe(true)
    expect(claimHoldsStrictly({ expected: '4.50e8', actual: '4.449e8' })).toBe(false)
  })
})

async function preparedJob() {
  const t = makeTestJob()
  const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
  await setStructure(ws, STRUCTURE)
  const v = await runCompute(
    ws,
    t.config,
    {
      runtime: 'node',
      script: 'console.log("1a Ekin = " + 0.5 * (1.988708868e-7 ** 2) * (150e9 ** 2)); console.log("1a L = 4474594953736035.5")',
      claims: [
        { label: '1a Ekin', expected: '4{,}50\\cdot10^8', tolerance: 0.05 },
        { label: '1a L', expected: '4,5·10^15' },
      ],
    },
    null,
  )
  return { t, ws, v }
}

describe('corrector_add_verified', () => {
  it('requires a verification with passing claims in numeric packs', async () => {
    const { ws, v } = await preparedJob()
    const base = { taskId: '1a', statement: '1a: $L_E = 4{,}5\\cdot10^{15}\\,\\mathrm{m^2/s}$' }
    await expect(addVerified(ws, base, { requireClaims: true })).rejects.toThrow(/verificationId/)
    await expect(addVerified(ws, { ...base, verificationId: v.id }, { requireClaims: true })).rejects.toThrow(/Available: 1a Ekin, 1a L/)
    await expect(addVerified(ws, { ...base, verificationId: v.id, claims: ['nope'] }, { requireClaims: true })).rejects.toThrow(/no claim 'nope'/)
    // Passed with the model's 5 % tolerance, but not under the default rule.
    await expect(
      addVerified(ws, { ...base, statement: '1a: $E_{kin} = 4{,}50\\cdot10^8$', verificationId: v.id, claims: ['1a Ekin'] }, { requireClaims: true }),
    ).rejects.toThrow(/does not confirm the submission's value.*finding/)
    const ok = await addVerified(ws, { ...base, verificationId: v.id, claims: ['1a L'] }, { requireClaims: true })
    expect(ok).toEqual({ ok: true, warnings: [] })
    expect(await ws.readVerified()).toHaveLength(1)
  })

  it('warns when the statement does not show the confirmed value', async () => {
    const { ws, v } = await preparedJob()
    const r = await addVerified(ws, { taskId: '1a', statement: '1a: Drehimpuls korrekt', verificationId: v.id, claims: ['1a L'] }, { requireClaims: true })
    expect(r.warnings).toEqual(["the statement does not show the confirmed value 4,5·10^15 of '1a L'"])
  })

  it('keeps claims optional outside numeric packs but still checks given ones', async () => {
    const { ws, v } = await preparedJob()
    await addVerified(ws, { taskId: '1a', statement: '1a: Argument schlüssig' })
    await expect(addVerified(ws, { taskId: '1a', statement: 'x', verificationId: v.id, claims: ['1a Ekin'] })).rejects.toThrow(/does not confirm/)
  })

  it('reports problems as text for a failed run', () => {
    const failed = { version: 1, id: 'v-009', kind: 'numeric', runtime: 'python', script: '', stdout: '', stderr: 'boom', exitCode: 1, durationMs: 1 } as const
    expect(verifiedSupportProblem({ taskId: '1a', statement: 's', verificationId: 'v-009', claims: ['a'] }, [failed], true)).toMatch(/did not run cleanly/)
  })
})

describe('corrector_finalize_report', () => {
  it('stores findings in task order, whatever order the model added them', async () => {
    const { t, ws, v } = await preparedJob()
    for (const id of ['1a', '1b', '2']) await updateCompleteness(ws, id, 'answered')
    await setFormalChecks(ws, [{ id: 'placeholders', passed: true }, { id: 'truncated-content', passed: true }, { id: 'foreign-language-fragments', passed: true }])
    await runCompute(ws, t.config, { runtime: 'node', script: 'console.log("2 x = 1")', claims: [{ label: '2 x', expected: '1' }] }, null)
    await addVerified(ws, { taskId: '1a', statement: '1a: $L = 4{,}5\\cdot10^{15}$', verificationId: v.id, claims: ['1a L'] }, { requireClaims: true })
    const finding = (taskId: string, title: string) => ({
      taskId,
      severity: 'error',
      category: 'derivation',
      confidence: 'medium',
      locations: [{ file: 'submission', page: 1, quote: 'F = 0,42 N' }],
      title,
      detail: 'Nachrechnen ergibt etwas anderes.',
      evidence: 'Nachrechnen ergibt $0{,}651$.',
      fix: '$0{,}651$ einsetzen.',
    })
    // Added in verification order, not in the order of the sheet.
    for (const [id, title] of [['2', 'zwei'], ['1b', 'eins b'], ['1a', 'eins a']] as const) await addFinding(ws, t.job, finding(id, title))
    const done = await finalizeReport(ws, t.config, t.job, {}, '摘要')
    expect(done.ok ? [] : done.problems).toEqual([])
    const report = ReportSchema.parse(JSON.parse(readFileSync(join(ws.dir, 'report.json'), 'utf8')))
    expect(report.findings.map((f) => f.taskId)).toEqual(['1a', '1b', '2'])
    expect(report.verified.map((r) => r.taskId)).toEqual(['1a'])
  })

  it('leaves unsupported verified results out of the report with a warning', async () => {
    const { t, ws, v } = await preparedJob()
    for (const id of ['1a', '1b', '2']) await updateCompleteness(ws, id, 'answered')
    await setFormalChecks(ws, [{ id: 'placeholders', passed: true }, { id: 'truncated-content', passed: true }, { id: 'foreign-language-fragments', passed: true }])
    await runCompute(ws, t.config, { runtime: 'node', script: 'console.log("2 x = 1")', claims: [{ label: '2 x', expected: '1' }] }, null)
    // Written directly, as an older version of the tool allowed: no claims.
    await ws.appendVerified({ taskId: '1a', statement: '1a: $E_{kin} = 4{,}50\\cdot10^8$', verificationId: v.id })
    await addVerified(ws, { taskId: '1a', statement: '1a: $L = 4{,}5\\cdot10^{15}$', verificationId: v.id, claims: ['1a L'] }, { requireClaims: true })
    const done = await finalizeReport(ws, t.config, t.job, {}, '摘要')
    expect(done.ok ? [] : done.problems).toEqual([])
    if (!done.ok) return
    expect(done.warnings.some((w) => w.startsWith('verified result for 1a left out of the report'))).toBe(true)
    const report = ReportSchema.parse(JSON.parse(readFileSync(join(ws.dir, 'report.json'), 'utf8')))
    expect(report.verified.map((r) => r.statement)).toEqual(['1a: $L = 4{,}5\\cdot10^{15}$'])
  })
})
