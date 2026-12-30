import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ReportSchema } from '@corrector/core'
import { describe, expect, it } from 'vitest'
import { runCompute } from '../src/compute.ts'
import { crop, extractText, renderPages } from '../src/extract.ts'
import { finalizeReport } from '../src/finalize.ts'
import {
  addAssessment,
  addFinding,
  addVerified,
  jobInfo,
  listFiles,
  setFormalChecks,
  setPriorComments,
  setStage,
  setStructure,
  updateCompleteness,
  updateFinding,
} from '../src/ops.ts'
import { JobWorkspace } from '../src/store.ts'
import { makeProgrammingJob, makeTestJob, STRUCTURE } from './helpers.ts'

const finding = (patch: Record<string, unknown> = {}) => ({
  taskId: '1a',
  severity: 'error',
  category: 'derivation',
  confidence: 'medium',
  locations: [{ file: 'submission', page: 1, quote: 'F = 0,42 N' }],
  title: 'Einsetzen um eine Zehnerpotenz falsch',
  detail: 'In der Zeile davor steht $0{,}0651$ statt $0{,}651$, das Ergebnis ist aber korrekt.',
  evidence: 'Nachrechnen ergibt $0{,}651$.',
  fix: '$0{,}651$ einsetzen.',
  ...patch,
})

/** A programming job whose submission is a small Python file. */

describe('workspace and job state', () => {
  it('refuses unknown, malformed and non-running jobs', async () => {
    const t = makeTestJob({ status: 'review' })
    expect(() => JobWorkspace.open(t.jobsRoot, '../etc')).toThrow(/invalid jobId/)
    expect(() => JobWorkspace.open(t.jobsRoot, 'NOPE')).toThrow(/not found/)
    await expect(JobWorkspace.open(t.jobsRoot, t.job.id).assertRunning()).rejects.toMatchObject({ code: 'JOB_NOT_RUNNING' })
  })

  it('reports job info with the domain pack checklist', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const info = await jobInfo(ws, t.config, t.job)
    expect(info.domainPack?.id).toBe('physics')
    expect(info.domainPack?.checklist).toContain('normal force')
    expect(info.requiredFormalChecks).toEqual(['placeholders', 'truncated-content', 'foreign-language-fragments'])
    expect(info.priorReview).toBe('absent')
    expect(info.submissionKind).toBe('document')
    expect(info.submissionReading).toContain('page images')
  })

  it('tells the model to read a programming submission as code, without rendering', async () => {
    const t = makeProgrammingJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const info = await jobInfo(ws, t.config, t.job)
    expect(info.submissionKind).toBe('code')
    expect(info.submissionReading).toContain('Do NOT call corrector_render_pages')
    expect(info.domainPack?.allowSubmissionCode).toBe(true)
  })

  it('infers the programming pack from source files when the job uses auto', async () => {
    const t = makeProgrammingJob()
    const job = { ...t.job, input: { ...t.job.input, domainPack: undefined } }
    writeFileSync(join(t.jobsRoot, t.job.id, 'job.json'), JSON.stringify(job, null, 2))
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const info = await jobInfo(ws, t.config, job)
    expect(info.domainPack?.id).toBe('programming')
    expect(info.submissionKind).toBe('code')
  })

  it('lists worktree files with a glob', async () => {
    const t = makeTestJob()
    expect((await listFiles(t.job, '**/*.pdf')).files).toEqual(['Ubungen/Physik/Blatt03.pdf', 'demo/Physik/Physik W45.pdf'])
    expect((await listFiles(t.job, '*.md')).files).toEqual(['notes.md'])
  })

  it('records stage transitions', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await setStage(ws, 'extract', 'running')
    await setStage(ws, 'extract', 'done', 'all pages read')
    const stage = (await ws.readJob()).stages.find((s) => s.id === 'extract')!
    expect(stage.status).toBe('done')
    expect(stage.startedAt).toBeDefined()
    expect(stage.note).toBe('all pages read')
  })
})

describe('extraction', () => {
  it('extracts pages with markers and caches the text', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await extractText(ws, t.config, t.job, { role: 'submission' })
    expect(r.pageCount).toBe(2)
    expect(r.text).toContain('=== page 1 ===\nAufgabe 1 a)')
    expect(r.text).toContain('=== page 2 ===')
    const only2 = await extractText(ws, t.config, t.job, { role: 'submission', pages: [2] })
    expect(only2.text).not.toContain('page 1')
  })

  it('reads text files directly and refuses paths outside the worktree', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    expect((await extractText(ws, t.config, t.job, { path: 'notes.md' })).text).toContain('# Notes')
    await expect(extractText(ws, t.config, t.job, { path: '../secret.txt' })).rejects.toMatchObject({ code: 'PATH_OUTSIDE_WORKTREE' })
    await expect(extractText(ws, t.config, t.job, { role: 'submission', pages: [3] })).rejects.toMatchObject({ code: 'PAGE_OUT_OF_RANGE' })
  })

  it('renders pages once, at the configured dpi, and enforces the per-call limit', async () => {
    const t = makeTestJob({ config: { render: { overviewDpi: 110, detailDpi: 220, maxPagesPerCall: 1 } } })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await renderPages(ws, t.config, t.job, { role: 'submission', pages: [2], quality: 'overview' })
    expect(r.pages).toEqual([{ page: 2, image: 'pages/submission/p-002.png', dpi: 110 }])
    const argv = JSON.parse(readFileSync(join(ws.dir, 'pages/submission/p-002.argv.json'), 'utf8')) as string[]
    expect(argv.slice(0, 7)).toEqual(['-r', '110', '-png', '-f', '2', '-l', '2'])
    await expect(renderPages(ws, t.config, t.job, { role: 'submission', pages: 'all', quality: 'overview' })).rejects.toMatchObject({
      code: 'TOO_MANY_PAGES',
    })
  })

  it('crops a normalized bbox into pixel coordinates', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await crop(ws, t.config, t.job, { role: 'submission', page: 1, bbox: [0.5, 0.25, 0.25, 0.125], dpi: 144 })
    const argv = JSON.parse(readFileSync(join(ws.dir, `crops/${r.cropId}.argv.json`), 'utf8')) as string[]
    // 600×800 pt at 144 dpi = scale 2.
    expect(argv.slice(argv.indexOf('-x'), argv.indexOf('-x') + 8)).toEqual(['-x', '600', '-y', '400', '-W', '300', '-H', '200'])
    expect(existsSync(join(ws.dir, r.image!))).toBe(true)
  })

  it('without vision, uses the OCR command and caps finding confidence on those pages', async () => {
    const t = makeTestJob({ config: { vision: false, ocr: { adapter: 'command', command: [process.execPath, '-e', 'process.stdout.write("F = 4{,}2 N")'] } } })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await renderPages(ws, t.config, t.job, { role: 'submission', pages: [1], quality: 'overview' })
    expect(r.ocr).toBe(true)
    expect(r.pages[0]!.ocrText).toBe('F = 4{,}2 N')
    await setStructure(ws, STRUCTURE)
    const verification = await runCompute(ws, t.config, { runtime: 'node', script: 'console.log("1a F = 4.2")' }, null)
    const added = await addFinding(ws, t.job, finding({ confidence: 'high', verificationIds: [verification.id] }))
    expect(added.warnings.join()).toContain('OCR')
    expect((await ws.readFindings())[0]!.confidence).toBe('medium')
  })

  it('fails clearly when OCR is needed but not configured', async () => {
    const t = makeTestJob({ config: { vision: false } })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await expect(renderPages(ws, t.config, t.job, { role: 'submission', pages: [1], quality: 'overview' })).rejects.toMatchObject({
      code: 'OCR_UNAVAILABLE',
    })
  })
})

describe('structure and findings', () => {
  it('fills not-checked leaves and rejects unknown ids', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await setStructure(ws, STRUCTURE)
    expect(r.notChecked).toEqual(['1b', '2'])
    await expect(setStructure(ws, { ...STRUCTURE, completeness: { '9z': 'answered' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    const u = await updateCompleteness(ws, '1b', 'missing', 'nicht bearbeitet')
    expect(u.notChecked).toEqual(['2'])
  })

  it('validates, numbers and updates findings', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await expect(addFinding(ws, t.job, finding())).rejects.toMatchObject({ code: 'VALIDATION_FAILED' }) // no structure
    await setStructure(ws, STRUCTURE)
    await expect(addFinding(ws, t.job, finding({ evidence: undefined }))).rejects.toThrow(/evidence/)
    await expect(addFinding(ws, t.job, finding({ confidence: 'high' }))).rejects.toThrow(/verificationId/)
    expect((await addFinding(ws, t.job, finding())).id).toBe('f-001')
    expect((await addFinding(ws, t.job, finding({ taskId: null, severity: 'formal', category: 'formal', title: 'Kopfzeile unvollständig' }))).id).toBe('f-002')
    // Models write the string "null" for a finding that belongs to no task; that is not a task id.
    const global = await addFinding(ws, t.job, finding({ taskId: 'null', severity: 'formal', category: 'formal', title: 'Ohne Aufgabe' }))
    expect(global.id).toBe('f-003')
    expect((await ws.readFindings()).find((f) => f.id === 'f-003')!.taskId).toBeNull()
    const updated = await updateFinding(ws, t.job, 'f-001', { severity: 'notation', category: 'notation' })
    expect(updated.finding.severity).toBe('notation')
    const all = await ws.readFindings()
    expect(all.map((f) => [f.id, f.severity])).toEqual([
      ['f-001', 'notation'],
      ['f-002', 'formal'],
      ['f-003', 'formal'],
    ])
    await expect(updateFinding(ws, t.job, 'f-404', {})).rejects.toMatchObject({ code: 'UNKNOWN_ID' })
  })

  it('serializes concurrent writers', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await setStructure(ws, STRUCTURE)
    const ids = await Promise.all(Array.from({ length: 10 }, () => addFinding(ws, t.job, finding())))
    expect(new Set(ids.map((r) => r.id)).size).toBe(10)
  })
})

describe('code edits', () => {
  it('canonicalizes the submission alias and checks line ranges', async () => {
    const t = makeProgrammingJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await setStructure(ws, STRUCTURE)
    const created = await addFinding(
      ws,
      t.job,
      finding({ codeEdits: [{ file: 'submission', startLine: 2, endLine: 3, replacement: '    ordered = sorted(values)\n    return ordered[len(ordered) // 2]' }] }),
      'agent',
      t.config,
    )
    const stored = (await ws.readFindings()).find((f) => f.id === created.id)!
    expect(stored.codeEdits?.[0]?.file).toBe('submission/stats.py')
    await expect(
      addFinding(ws, t.job, finding({ codeEdits: [{ file: 'submission/stats.py', startLine: 9, endLine: 10, replacement: 'x' }] }), 'agent', t.config),
    ).rejects.toThrow(/out of range/)
    await expect(
      addFinding(ws, t.job, finding({ codeEdits: [{ file: 'submission/stats.py', cell: 1, replacement: 'x' }] }), 'agent', t.config),
    ).rejects.toThrow(/only for notebooks/)
    await expect(
      addFinding(
        ws,
        t.job,
        finding({
          codeEdits: [
            { file: 'submission/stats.py', startLine: 1, endLine: 2, replacement: 'a' },
            { file: 'submission/stats.py', startLine: 2, endLine: 3, replacement: 'b' },
          ],
        }),
        'agent',
        t.config,
      ),
    ).rejects.toThrow(/overlaps/)
  })

  it('refuses code edits when the domain pack does not allow submission code', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await setStructure(ws, STRUCTURE)
    await expect(
      addFinding(ws, t.job, finding({ codeEdits: [{ file: 'submission', startLine: 1, endLine: 1, replacement: 'x' }] }), 'agent', t.config),
    ).rejects.toThrow(/allow submission code/)
  })
})

describe('corrector_compute', () => {
  it('runs a node script and checks claims with tolerance and decimal commas', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const v = await runCompute(
      ws,
      t.config,
      {
        runtime: 'node',
        script: 'console.log("3d h_max = " + (9.9 ** 2).toFixed(4)); console.log("2b phi = 123.69")',
        claims: [
          { label: '3d h_max', expected: '98,01' },
          { label: '2b phi', expected: '134' },
          { label: 'missing', expected: '1' },
        ],
      },
      null,
    )
    expect(v.id).toBe('v-001')
    expect(v.exitCode).toBe(0)
    expect(v.claims?.map((c) => c.ok)).toEqual([true, false, false])
    expect(existsSync(join(ws.dir, 'verification/v-001.mjs'))).toBe(true)
    expect(existsSync(join(ws.dir, 'verification/v-001.out'))).toBe(true)
    expect((await ws.readVerifications()).map((x) => x.id)).toEqual(['v-001'])
  })

  it('records non-zero exits and timeouts', async () => {
    const t = makeTestJob({ config: { compute: { python: ['python3'], node: [process.execPath], timeoutMs: 500, maxOutputBytes: 1000, requireSandbox: false } } })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const failing = await runCompute(ws, t.config, { runtime: 'node', script: 'throw new Error("boom")' }, null)
    expect(failing.exitCode).not.toBe(0)
    expect(failing.stderr).toContain('boom')
    const slow = await runCompute(ws, t.config, { runtime: 'node', script: 'setTimeout(() => {}, 60000)' }, null)
    expect(slow.timedOut).toBe(true)
    const big = await runCompute(ws, t.config, { runtime: 'node', script: 'process.stdout.write("x".repeat(5000))' }, null)
    expect(big.stdout.length).toBe(1000)
    expect(big.stderr).toContain('[output truncated]')
  })

  it('denies file reads outside the verification directory (node permission model)', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const secret = join(t.root, 'secret.txt').replace(/\\/g, '\\\\')
    const v = await runCompute(ws, t.config, { runtime: 'node', script: `import { readFileSync } from 'node:fs'
readFileSync("${secret}")` }, null)
    expect(v.exitCode).not.toBe(0)
    expect(v.stderr).toMatch(/ERR_ACCESS_DENIED|permission/i)
  })

  it('refuses to run unconfined when a sandbox is required, and confines when one exists', async () => {
    const t = makeTestJob({ config: { compute: { python: ['python3'], node: [process.execPath], timeoutMs: 5000, maxOutputBytes: 1000, requireSandbox: true } } })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await expect(runCompute(ws, t.config, { runtime: 'node', script: '1' }, null)).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
    const seen: string[][] = []
    const v = await runCompute(ws, t.config, { runtime: 'node', script: 'console.log("ok = 1")' }, async (argv, root) => {
      seen.push(argv)
      expect(root).toBe(ws.dir)
      return argv
    })
    expect(v.stdout.trim()).toBe('ok = 1')
    expect(seen[0]).toContain('--permission')
  })
})

describe('prior review and finalize', () => {
  it('blocks finalize until every check passes, then writes the report', async () => {
    const t = makeTestJob({ prior: true })
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)

    const first = await finalizeReport(ws, t.config, t.job, {}, 'Kurzfassung')
    expect(first.ok).toBe(false)

    await setStructure(ws, STRUCTURE)
    const second = await finalizeReport(ws, t.config, t.job, {}, '摘要')
    expect(second.ok).toBe(false)
    if (!second.ok) {
      const text = second.problems.join('\n')
      expect(text).toContain('not-checked tasks: 1b, 2')
      expect(text).toContain('placeholders')
      expect(text).toContain('prior review exists')
      expect(text).toContain('numeric tasks without a verification')
    }

    await updateCompleteness(ws, '1b', 'answered')
    await updateCompleteness(ws, '2', 'partial')
    await setFormalChecks(ws, [
      { id: 'placeholders', passed: false, note: '??? in Aufgabe 2', locations: [{ file: 'submission', page: 2 }] },
      { id: 'truncated-content', passed: true },
      { id: 'foreign-language-fragments', passed: true },
    ])
    const comments = await setPriorComments(ws, t.job, [
      { taskId: '1a', quote: 'Die Kraft zeigt nach unten.' },
      { taskId: '2', quote: 'Was ist hier falsch?', asksAgent: true },
    ])
    expect(comments.map((c) => c.id)).toEqual(['p-01', 'p-02'])
    await addAssessment(ws, t.job, { priorCommentId: 'p-01', verdict: 'disagree', reason: 'Die Kraft zeigt nach oben, weil die Normalkraft zum Körper hin gerichtet ist.', confidence: 'high' })
    await expect(addAssessment(ws, t.job, { priorCommentId: 'p-02', verdict: 'agree', reason: '', confidence: 'medium' })).rejects.toThrow(/answer/)
    await addAssessment(ws, t.job, {
      priorCommentId: 'p-02',
      verdict: 'agree',
      reason: 'Das Ergebnis ist falsch.',
      answer: 'Das Vorzeichen in der zweiten Zeile ist falsch, daher stimmt das Ergebnis nicht.',
      confidence: 'medium',
    })
    const v = await runCompute(ws, t.config, { runtime: 'node', script: 'console.log("1a F = 4.2")', claims: [{ label: '1a F', expected: '4,2' }] }, null)
    await addVerified(ws, { taskId: '1a', statement: '1a: $F = 4{,}2\\,\\mathrm{N}$', verificationId: v.id, claims: ['1a F'] }, { requireClaims: true })
    await addFinding(ws, t.job, finding({ taskId: '2', confidence: 'high', verificationIds: [v.id], category: 'result' }))
    await addFinding(ws, t.job, {
      taskId: '2', severity: 'formal', category: 'formal', confidence: 'high',
      locations: [{ file: 'submission', page: 2, quote: '???' }], title: 'Platzhalter übrig', detail: 'In Aufgabe 2 steht noch ???.',
    })

    const done = await finalizeReport(ws, t.config, t.job, {}, '整体不错，2 有错误。')
    expect(done).toMatchObject({ ok: true, reportPath: 'report.json', markdownPath: 'report.de.md' })
    const report = ReportSchema.parse(JSON.parse(readFileSync(join(ws.dir, 'report.json'), 'utf8')))
    expect(report.header).toMatchObject({ submissionPath: 'demo/Physik/Physik W45.pdf', assignmentLabel: 'Blatt 03', dueAt: '2026-11-14T10:00' })
    expect(report.formal.map((f) => f.title)).toEqual(['Platzhalter übrig'])
    expect(report.assessments).toHaveLength(2)
    expect(report.verified.map((r) => r.claims)).toEqual([['1a F']])
    expect(report.taskOrder).toEqual(['1', '1a', '1b', '2'])
    const md = readFileSync(join(ws.dir, 'report.de.md'), 'utf8')
    expect(md).toContain('## A) Anmerkungen zu den bisherigen Kommentaren')
    expect(md).toContain('**Antwort:**')
    expect(md).not.toContain('<!-- corrector-agent') // gui mode
    expect(readFileSync(join(ws.dir, 'summary.zh.md'), 'utf8')).toContain('### 摘要')
  })
})

describe('model input normalization', () => {
  it('treats an empty taskId as a global finding', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await setStructure(ws, STRUCTURE)
    const r = await addFinding(ws, t.job, { ...finding({ severity: 'formal', category: 'formal', title: 'Formelsammlung fehlt' }), taskId: '' })
    expect((await ws.readFindings()).find((f) => f.id === r.id)?.taskId).toBeNull()
  })
})

describe('gradeInSummary', () => {
  it('flags grades and scores but not ordinary fractions or the word "points"', async () => {
    const { gradeInSummary } = await import('../src/finalize.ts')
    for (const yes of ['Indicative outcome: roughly 4/10 (1a met).', 'Geschätzte Punktzahl: 12 von 20', 'score 6 out of 10', '预计得分 7/10', 'about 7/10 points']) {
      expect(gradeInSummary(yes), yes).toBe(true)
    }
    for (const no of ['3a uses T/4 instead of T/6.', 'Diese Fehler kosten wahrscheinlich Punkte in 2b und 3c.', 'Formelsammlung fehlt (1 P.).', 'v = 8,24 m/s ist korrekt.']) {
      expect(gradeInSummary(no), no).toBe(false)
    }
  })
})
