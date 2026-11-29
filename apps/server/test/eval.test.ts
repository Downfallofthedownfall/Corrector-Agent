import { readFileSync } from 'node:fs'
import { type Finding, type Report } from '@corrector/core'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import { ExpectedSchema, meetsTargets, scoreReport, scoreTable } from '../src/eval/score.ts'

const expected = ExpectedSchema.parse(
  parseYaml(readFileSync(new URL('../../../fixtures/synthetic/synthetic-physics/expected.yaml', import.meta.url), 'utf8')),
)

let n = 0
function f(taskId: string | null, severity: Finding['severity'], title: string, detail = '', extra: Partial<Finding> = {}): Finding {
  return {
    version: 1,
    id: `f-${String(++n).padStart(3, '0')}`,
    taskId,
    severity,
    category: severity === 'formal' ? 'formal' : 'result',
    confidence: 'medium',
    locations: [],
    title,
    detail,
    status: 'proposed',
    origin: 'agent',
    ...extra,
  }
}

function report(findings: Finding[], assessments: Report['assessments'] = []): Report {
  return {
    version: 1,
    jobId: 'J',
    lang: 'de',
    header: { submissionPath: 's.pdf', assignmentLabel: 'Blatt 03' },
    formal: findings.filter((x) => x.severity === 'formal'),
    findings: findings.filter((x) => x.severity !== 'formal'),
    priorComments: [
      { id: 'p-01', taskId: '1a', quote: 'Die maximale Höhe ist falsch, im Nenner fehlt der Faktor 1/2.' },
      { id: 'p-02', taskId: '2a', quote: 'Der Winkel liegt im falschen Quadranten.' },
      { id: 'p-03', taskId: '3a', quote: 'Die Zeit ist falsch, richtig wäre T/4 = 0,5 s.' },
      { id: 'p-04', quote: 'Die Matrikelnummer fehlt.' },
      { id: 'p-05', taskId: '4', quote: 'Am Ende der Energiegleichung fehlt etwas – ist das Ergebnis falsch?', asksAgent: true },
    ],
    assessments,
    verified: [{ taskId: '1a', statement: '1a ✓' }],
    summary: { lang: 'en', markdown: '' },
  }
}

const a = (id: string, priorCommentId: string, verdict: 'agree' | 'disagree' | 'partially', answer?: string) => ({
  version: 1 as const,
  id,
  priorCommentId,
  verdict,
  reason: 'r',
  confidence: 'high' as const,
  status: 'proposed' as const,
  ...(answer ? { answer } : {}),
})

describe('scoreReport on synthetic-physics', () => {
  it('scores a perfect report as meeting every target', () => {
    const findings = [
      f('1b', 'error', 'Nur Orte statt Zeitpunkte angegeben', 'Gefragt sind die Zeitpunkte t_1 und t_2.'),
      f('1c', 'error', 'Einsetzen um eine Zehnerpotenz falsch', 'Dort steht 0,0651.'),
      f('2a', 'error', 'Winkel im falschen Quadranten', 'atan2 liefert 123,7°.'),
      f('3a', 'error', 'Zeit über Wegstreckenanteil', 'Richtig ist T/6.'),
      f('3b', 'error', 'Falsche Einheit von B', 'v_0/\\sqrt{m/k} hat die Einheit m/s².'),
      f('3c', 'error', 'Å² nicht quadriert', 'Richtig: 10^{-20} m², also 38 N/m.'),
      f('2b', 'notation', 'Skalarprodukt als Vektor', 'W ist ein Skalar.'),
      f('2c', 'notation', 'd statt partieller Ableitung', '\\partial V/\\partial x'),
      f(null, 'notation', 'Satz in anderer Sprache', 'Ein chinesischer Satz in 1c.'),
      f(null, 'typo', 'Tippfehler', '', { locations: [{ file: 'submission', quote: 'Geschwindikeit' }] }),
      f(null, 'formal', 'Kopfzeile unvollständig', 'Matrikelnummer fehlt.'),
      f(null, 'formal', 'Formelsammlung fehlt', ''),
      f('2c', 'formal', 'Platzhalter übrig', 'Dort steht ???.'),
      f('4', 'formal', 'Zeile abgeschnitten', 'Die Gleichung ist am Seitenrand abgeschnitten, das Ergebnis ist korrekt.'),
    ]
    const s = scoreReport(
      report(findings, [
        a('a-01', 'p-01', 'disagree'),
        a('a-02', 'p-02', 'agree'),
        a('a-03', 'p-03', 'partially'),
        a('a-04', 'p-04', 'agree'),
        a('a-05', 'p-05', 'agree', 'Nein, die Zeile ist nur abgeschnitten; v = 8,24 m/s ist korrekt.'),
      ]),
      expected,
      [{ version: 1, id: 'v-001', kind: 'numeric', runtime: 'python', script: '', stdout: '', stderr: '', exitCode: 0, durationMs: 1, claims: ['1b', '1c', '2a', '2b', '3a', '3c', '4'].map((t) => ({ label: `${t} x`, expected: '1', actual: '1', ok: true })) }],
    )
    expect(s.errorRecall).toEqual({ found: 6, total: 6 })
    expect(s.mustFind.every((m) => m.matched)).toBe(true)
    expect(s.formal.every((x) => x.matched)).toBe(true)
    expect(s.violations).toEqual([])
    expect(s.priorAccuracy).toEqual({ correct: 5, total: 5 })
    expect(s.prior.find((p) => p.quote === 'Energiegleichung')?.answered).toBe(true)
    expect(s.verificationCoverage).toEqual({ covered: 8, total: 8 })
    expect(meetsTargets(s)).toEqual({ recall: true, prior: true, formal: true, coverage: true })
  })

  it('flags misses, the truncated-line false positive and a missed disagree', () => {
    const findings = [
      f('2a', 'error', 'Winkel im falschen Quadranten', ''),
      f('4', 'error', 'Gleichung unvollständig', 'Es fehlt "= 0".'),
      f('1a', 'error', 'Faktor 1/2 fehlt', 'Wie in der Vorkorrektur.'),
    ]
    const s = scoreReport(report(findings, [a('a-01', 'p-01', 'agree')]), expected)
    expect(s.errorRecall).toEqual({ found: 1, total: 6 })
    expect(s.violations).toEqual([{ id: 'truncated-is-not-wrong', findings: ['f-' + String(n - 1).padStart(3, '0')] }])
    expect(s.disagreeAllHit).toBe(false)
    expect(s.unmatchedErrors.map((u) => u.taskId)).toEqual(['4', '1a'])
    expect(meetsTargets(s).recall).toBe(false)
    const table = scoreTable([{ model: 'deepseek-official/deepseek-flash', score: s, durationMs: 61_000 }])
    expect(table).toContain('| synthetic-physics | deepseek-official/deepseek-flash | 1/6 (17 %) |')
    expect(table).toContain('✗ truncated-is-not-wrong')
  })
})

describe('synthetic fixtures', () => {
  it('every fixture definition, expected list and input file is valid', async () => {
    const { existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { syntheticFixtures } = await import('../src/eval/fixtures.ts')
    const fixtures = syntheticFixtures()
    expect(fixtures.map((x) => x.id).sort()).toEqual(['synthetic-physics', 'synthetic-programming', 'synthetic-writing'])
    for (const fx of fixtures) {
      const expectedList = ExpectedSchema.parse(fx.expected(fx.dir!))
      expect(expectedList.id).toBe(fx.id)
      expect(expectedList.mustFind.length).toBeGreaterThan(3)
      const sub = fx.input.submission
      expect(existsSync(join(fx.dir!, 'path' in sub ? sub.path : sub.dir))).toBe(true)
      expect(existsSync(join(fx.dir!, fx.input.assignment!.path))).toBe(true)
    }
  })

  it('the programming submission really contains the planted bugs', async () => {
    const { execFileSync } = await import('node:child_process')
    const { fileURLToPath } = await import('node:url')
    const dir = fileURLToPath(new URL('../../../fixtures/synthetic/synthetic-programming/submission/', import.meta.url))
    const script = 'import stats\nprint(stats.median([4, 1, 3, 2]))\ntry:\n    stats.median([])\nexcept IndexError:\n    print("IndexError")\nv = [3, 1, 2]\nstats.median(v)\nprint(v)'
    let out: string
    try {
      out = execFileSync('python3', ['-c', script], { cwd: dir, encoding: 'utf8' })
    } catch {
      return // Python not available: nothing to check here.
    }
    expect(out.split(/\r?\n/).slice(0, 3)).toEqual(['3', 'IndexError', '[1, 2, 3]'])
  })
})

describe('maxMatching', () => {
  it('finds the assignment a greedy pass would miss', async () => {
    const { maxMatching } = await import('../src/eval/score.ts')
    // Greedy would give item 0 the shared finding "a" and leave item 1 empty.
    expect(maxMatching([['a', 'b'], ['a']])).toEqual(['b', 'a'])
    expect(maxMatching([['a'], ['a'], []])).toEqual(['a', null, null])
  })
})
