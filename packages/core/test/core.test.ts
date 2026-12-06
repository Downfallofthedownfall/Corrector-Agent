import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  detectLang,
  FindingFieldsSchema,
  formatDecimal,
  formatDue,
  JobInputSchema,
  leafTaskIds,
  matchPathTemplate,
  naturalCompare,
  neutralizeMentions,
  nextId,
  resolveAssignmentCandidates,
  sha256Hex,
  StructureSchema,
  t,
  validateAssessment,
  validateFinding,
  type FindingFields,
} from '../src/index.ts'

describe('sha256Hex', () => {
  it('matches node:crypto', () => {
    for (const text of ['', 'abc', 'ä€😀', 'x'.repeat(1000), 'y'.repeat(55), 'z'.repeat(56), 'w'.repeat(64)]) {
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
    }
  })

  it('canonicalJson sorts keys and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: [1, { d: undefined, c: 'x' }] })).toBe('{"a":[1,{"c":"x"}],"b":1}')
  })
})

describe('i18n', () => {
  it('formats the due date per language without timezone shifts', () => {
    expect(formatDue('2026-11-14T10:00:00+01:00', 'de')).toBe('14.11.2026, 10:00 Uhr')
    expect(formatDue('2026-11-14T10:00', 'zh')).toBe('2026年11月14日 10:00')
    expect(formatDue('2026-11-14', 'en')).toBe('2026-11-14')
    expect(formatDue('next Friday', 'en')).toBe('next Friday')
  })

  it('uses a decimal comma for German', () => {
    expect(formatDecimal(0.65, 'de')).toBe('0,65')
    expect(formatDecimal(0.65, 'de', { math: true })).toBe('0{,}65')
    expect(formatDecimal(0.65, 'en')).toBe('0.65')
  })

  it('substitutes variables', () => {
    expect(t('en', 'issue.title', { stem: 'Physik W45', assignment: 'Blatt 03' })).toBe('Review: Physik W45 (Blatt 03)')
  })
})

describe('markdown helpers', () => {
  it('natural-sorts task ids', () => {
    expect(['10', '2b', '2a', '1', '3c(ii)', '3c(i)', '2'].sort(naturalCompare)).toEqual([
      '1', '2', '2a', '2b', '3c(i)', '3c(ii)', '10',
    ])
  })

  it('neutralizes mentions but not emails, code or comments', () => {
    const input = 'Hi @alice and @org/team, mail bob@example.com.\n```\n@incode\n```\n`@inline` <!-- @hidden -->'
    const { text, mentions } = neutralizeMentions(input)
    expect(mentions).toEqual(['@alice', '@org/team'])
    expect(text).toContain('Hi `@alice` and `@org/team`, mail bob@example.com.')
    expect(text).toContain('\n@incode\n')
    expect(text).toContain('`@inline` <!-- @hidden -->')
  })
})

describe('schemas', () => {
  it('fills job option defaults', () => {
    const input = JobInputSchema.parse({
      repo: { kind: 'github', owner: 'o', repo: 'r' },
      submission: { path: 'a.pdf' },
      reportLang: 'de',
      summaryLang: 'zh',
      feedback: { mode: 'gui' },
    })
    expect(input.options).toEqual({
      mentionUsers: false,
      footer: true,
      minConfidenceToPublish: 'medium',
      includeTypos: true,
    })
  })

  it('rejects an invalid owner name', () => {
    const result = JobInputSchema.safeParse({
      repo: { kind: 'github', owner: '-x;rm', repo: 'r' },
      submission: { path: 'a.pdf' },
      reportLang: 'de',
      summaryLang: 'de',
      feedback: { mode: 'gui' },
    })
    expect(result.success).toBe(false)
  })

  it('parses a nested structure', () => {
    const s = StructureSchema.parse({
      version: 1,
      assignment: {
        label: 'Blatt 03',
        tasks: [
          { id: '1', kind: 'task', required: true, children: [{ id: '1a', kind: 'task', required: true }] },
          { id: 'F', kind: 'formal', required: true },
        ],
      },
      locations: {},
      completeness: { '1a': 'answered', F: 'missing' },
      formalChecks: [],
    })
    expect(leafTaskIds(s.assignment.tasks)).toEqual(['1a', 'F'])
  })

  it('limits finding titles to 80 characters', () => {
    expect(FindingFieldsSchema.safeParse(baseFinding({ title: 'x'.repeat(81) })).success).toBe(false)
  })
})

function baseFinding(patch: Partial<FindingFields> = {}): FindingFields {
  return {
    taskId: '2b',
    severity: 'notation',
    category: 'notation',
    confidence: 'medium',
    locations: [{ file: 'submission', page: 3 }],
    title: 'Skalarprodukt als Vektor geschrieben',
    detail: 'Das Ergebnis ist ein Skalar und kein Vektor, das muss man hier beachten.',
    ...patch,
  }
}

describe('validateFinding', () => {
  const ctx = { taskIds: new Set(['2a', '2b']), verificationIds: new Set(['v-001']), reportLang: 'de' as const }

  it('accepts a valid finding', () => {
    expect(validateFinding(baseFinding(), ctx)).toEqual({ errors: [], warnings: [] })
  })

  it('requires evidence and fix (or a reason) for errors', () => {
    const r = validateFinding(baseFinding({ severity: 'error', category: 'result' }), ctx)
    expect(r.errors).toHaveLength(2)
    const ok = validateFinding(
      baseFinding({ severity: 'error', category: 'result', evidence: 'x', noFixReason: 'Aufgabe unklar' }),
      ctx,
    )
    expect(ok.errors).toEqual([])
  })

  it('requires a verification for high confidence, except objective categories', () => {
    expect(validateFinding(baseFinding({ confidence: 'high' }), ctx).errors).toHaveLength(1)
    expect(validateFinding(baseFinding({ confidence: 'high', verificationIds: ['v-001'] }), ctx).errors).toEqual([])
    expect(validateFinding(baseFinding({ confidence: 'high', category: 'completeness' }), ctx).errors).toEqual([])
    expect(validateFinding(baseFinding({ verificationIds: ['v-404'] }), ctx).errors[0]).toContain('v-404')
  })

  it('checks task ids against the structure', () => {
    expect(validateFinding(baseFinding({ taskId: '9z' }), ctx).errors[0]).toContain('9z')
    expect(validateFinding(baseFinding({ taskId: null }), { ...ctx, taskIds: null }).errors).toEqual([])
    expect(validateFinding(baseFinding(), { ...ctx, taskIds: null }).errors[0]).toContain('corrector_set_structure')
  })

  it('warns (only) on a language mismatch', () => {
    const r = validateFinding(
      baseFinding({ title: 'Dot product written as a vector', detail: 'The result is a scalar and not a vector, so this is wrong.' }),
      ctx,
    )
    expect(r.errors).toEqual([])
    expect(r.warnings).toHaveLength(1)
  })

  it('warns, without blocking, when a finding is written out at length', () => {
    const r = validateFinding(baseFinding({ detail: 'x'.repeat(420), evidence: 'e'.repeat(300), fix: 'f'.repeat(220) }), ctx)
    expect(r.errors).toEqual([])
    expect(r.warnings).toHaveLength(3)
    expect(r.warnings[0]).toContain('detail is 420 characters')
  })
})

describe('validateAssessment', () => {
  const ctx = {
    priorComments: new Map([
      ['p-01', { id: 'p-01', quote: 'falsch' }],
      ['p-02', { id: 'p-02', quote: 'Was ist hier falsch?', asksAgent: true }],
    ]),
    verificationIds: new Set<string>(),
    reportLang: 'de' as const,
  }
  it('requires reasons for disagreement and answers for questions', () => {
    expect(
      validateAssessment({ priorCommentId: 'p-01', verdict: 'disagree', reason: '', confidence: 'high' }, ctx).errors,
    ).toHaveLength(1)
    expect(
      validateAssessment({ priorCommentId: 'p-02', verdict: 'agree', reason: '', confidence: 'high' }, ctx).errors,
    ).toHaveLength(1)
    expect(
      validateAssessment({ priorCommentId: 'p-09', verdict: 'agree', reason: '', confidence: 'high' }, ctx).errors,
    ).toHaveLength(1)
  })
})

describe('detectLang', () => {
  it('guesses de / en / zh and abstains on short text', () => {
    expect(detectLang('Die Normalkraft zeigt nicht nach unten, sondern ist auf den Körper gerichtet.')).toBe('de')
    expect(detectLang('The normal force is not pointing down, it is directed at the body.')).toBe('en')
    expect(detectLang('法向力垂直于接触面，指向被研究的物体。')).toBe('zh')
    expect(detectLang('ok')).toBeNull()
    expect(detectLang('$$\\int_0^1 x\\,dx = \\frac12$$')).toBeNull()
  })
})

describe('ids', () => {
  it('continues after the highest id', () => {
    expect(nextId('finding', [])).toBe('f-001')
    expect(nextId('finding', ['f-001', 'f-010', 'x-99'])).toBe('f-011')
    expect(nextId('assessment', ['a-01'])).toBe('a-02')
  })
})

describe('path rules', () => {
  const rules = {
    submission: '{student}/{subject}/{subject} W{week}.pdf',
    assignment: 'Ubungen/{subjectDir}/*Blatt{sheet:02d}.pdf',
    weekToSheet: { 45: 3, 46: 4 },
  }
  const files = [
    'Ubungen/Physik I/Blatt03.pdf',
    'Ubungen/Physik I/Loesung_Blatt03.pdf',
    'Ubungen/Physik I/Blatt04.pdf',
    'Ubungen/Mathe/Blatt03.tex',
  ]

  it('captures variables and enforces repeated names', () => {
    expect(matchPathTemplate(rules.submission, 'anna/Physik/Physik W45.pdf')).toEqual({
      student: 'anna',
      subject: 'Physik',
      week: '45',
    })
    expect(matchPathTemplate(rules.submission, 'anna/Physik/Mathe W45.pdf')).toBeNull()
  })

  it('maps week to sheet explicitly and reports ambiguity', () => {
    const r = resolveAssignmentCandidates('anna/Physik/Physik W45.pdf', rules, files)
    expect(r.vars.sheet).toBe('3')
    expect(r.candidates.map((c) => c.path)).toEqual(['Ubungen/Physik I/Blatt03.pdf', 'Ubungen/Physik I/Loesung_Blatt03.pdf'])
    expect(r.needsConfirmation).toBe(true)
  })

  it('needs confirmation when the week is not mapped', () => {
    const r = resolveAssignmentCandidates('anna/Physik/Physik W47.pdf', rules, files)
    expect(r.problems.some((p) => p.includes('weekToSheet'))).toBe(true)
    expect(r.needsConfirmation).toBe(true)
  })

  it('resolves a unique candidate', () => {
    const r = resolveAssignmentCandidates('anna/Physik/Physik W46.pdf', rules, files)
    expect(r.candidates.map((c) => c.path)).toEqual(['Ubungen/Physik I/Blatt04.pdf'])
    expect(r.needsConfirmation).toBe(false)
  })
})
