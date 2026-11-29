import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  detectDomainPack,
  listDomainPacks,
  loadCourseProfile,
  loadDomainPack,
  requiredFormalCheckIds,
} from '../src/index.ts'

describe('built-in domain packs', () => {
  it('lists and validates all four packs', async () => {
    const packs = await listDomainPacks()
    expect(packs.map((p) => p.manifest.id)).toEqual(['math', 'physics', 'programming', 'writing'])
    for (const pack of packs) {
      expect(pack.builtin).toBe(true)
      expect(pack.checklist.length).toBeGreaterThan(50)
    }
  })

  it('loads physics with numeric verification and formal checks', async () => {
    const physics = await loadDomainPack('physics')
    expect(physics.manifest.verification.numeric).toBe(true)
    expect(physics.manifest.allowSubmissionCode).toBe(false)
    expect(physics.errors).toContain('harmonic motion')
    expect(physics.manifest.formalChecks.map((c) => c.id)).toContain('placeholders')
  })

  it('only lets programming run submission code', async () => {
    const packs = await listDomainPacks()
    expect(packs.filter((p) => p.manifest.allowSubmissionCode).map((p) => p.manifest.id)).toEqual(['programming'])
  })

  it('rejects ids that could escape the packs directory', async () => {
    await expect(loadDomainPack('../etc')).rejects.toMatchObject({ code: 'PACK_ID_INVALID' })
    await expect(loadDomainPack('nope')).rejects.toMatchObject({ code: 'PACK_NOT_FOUND' })
  })

  it('detects physics from German keywords', async () => {
    const packs = await listDomainPacks()
    const scores = detectDomainPack(packs, {
      text: 'Aufgabe 2: Berechnen Sie die Kraft und die Energie. Die Schwingung …',
      fileType: 'pdf',
    })
    expect(scores[0]?.id).toBe('physics')
  })
})

describe('user packs and course profiles', () => {
  const root = mkdtempSync(join(tmpdir(), 'corrector-packs-'))

  it('lets a user pack override a built-in pack', async () => {
    const dir = join(root, 'packs', 'physics')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'pack.yaml'),
      'id: physics\nname: { en: Custom }\nreviewDimensions: [result]\nverification: { numeric: false }\n',
    )
    writeFileSync(join(dir, 'checklist.md'), '# custom')
    const pack = await loadDomainPack('physics', { userDir: join(root, 'packs') })
    expect(pack.builtin).toBe(false)
    expect(pack.manifest.verification.numeric).toBe(false)
  })

  it('rejects invalid manifests', async () => {
    const dir = join(root, 'packs', 'broken')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'pack.yaml'), 'id: broken\nname: {}\nreviewDimensions: []\nverification: {}\n')
    await expect(loadDomainPack('broken', { userDir: join(root, 'packs') })).rejects.toMatchObject({
      code: 'PACK_INVALID',
    })
  })

  it('loads a course profile and derives required formal checks', async () => {
    const courses = join(root, 'courses')
    mkdirSync(courses, { recursive: true })
    writeFileSync(
      join(courses, 'physik-1.yaml'),
      [
        'id: physik-1',
        'domainPack: physics',
        'reportLang: de',
        'header: { required: [name, studentId] }',
        'requiredItems:',
        '  - id: formelsammlung',
        "    matchTask: { titleRegex: 'Formelsammlung' }",
        'paths:',
        "  submission: '{student}/{subject}/{subject} W{week}.pdf'",
        "  assignment: 'Ubungen/{subjectDir}/*Blatt{sheet:02d}.pdf'",
        '  weekToSheet: { 45: 3 }',
      ].join('\n'),
    )
    const course = await loadCourseProfile('physik-1', courses)
    expect(course.paths?.weekToSheet).toEqual({ '45': 3 })
    const physics = await loadDomainPack('physics')
    expect(requiredFormalCheckIds(physics.manifest, course)).toEqual([
      'placeholders',
      'truncated-content',
      'foreign-language-fragments',
      'header',
      'required-item:formelsammlung',
    ])
    await expect(loadCourseProfile('../x', courses)).rejects.toMatchObject({ code: 'COURSE_ID_INVALID' })
  })
})
