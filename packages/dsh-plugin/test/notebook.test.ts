import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractText, renderPages } from '../src/extract.ts'
import { parseNotebook, renderNotebook } from '../src/notebook.ts'
import { submissionKind } from '../src/submission.ts'
import { JobWorkspace } from '../src/store.ts'
import { makeTestJob } from './helpers.ts'

const NOTEBOOK = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: { kernelspec: { name: 'python3', display_name: 'Python 3' } },
  cells: [
    { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['# Statistik\n', '\n', 'Median implementieren.'] },
    {
      cell_type: 'code',
      id: 'c1',
      metadata: {},
      execution_count: 2,
      source: ['def median(values):\n', '    values.sort()\n', '    return values[len(values) // 2]\n'],
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['2\n'] },
        { output_type: 'execute_result', execution_count: 2, data: { 'text/plain': ['2.5'], 'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }, metadata: {} },
        { output_type: 'error', ename: 'IndexError', evalue: 'list index out of range', traceback: ['Traceback (most recent call last):', 'IndexError: list index out of range'] },
      ],
    },
    { cell_type: 'code', id: 'c2', metadata: {}, execution_count: 3, source: ['median([1, 2, 3])\n'], outputs: [] },
  ],
}

describe('Jupyter notebooks are read as text', () => {
  it('renders cells, code, results and image-output metadata without the image bytes', () => {
    const nb = parseNotebook(JSON.stringify(NOTEBOOK), 'demo/nb.ipynb')
    expect(nb.cells).toHaveLength(3)
    expect(nb.cells[1]!.outputs).toHaveLength(3)
    const rendered = renderNotebook(nb, 'demo/nb.ipynb')
    expect(rendered.cellCount).toBe(3)
    expect(rendered.codeCells).toBe(2)
    expect(rendered.imageOutputs).toBe(1)
    expect(rendered.text).toContain('=== cell 1 (markdown) ===')
    expect(rendered.text).toContain('=== cell 2 (code) ===')
    expect(rendered.text).toContain('def median(values):')
    expect(rendered.text).toContain('--- output (stdout) ---')
    expect(rendered.text).toContain('2.5')
    expect(rendered.text).toContain('IndexError')
    expect(rendered.text).toContain('[image/png output:')
    expect(rendered.text).not.toContain('iVBORw0KGgo')
  })

  it('reads nbformat 3 worksheets and rejects a broken notebook', () => {
    const v3 = { nbformat: 3, worksheets: [{ cells: [{ cell_type: 'heading', source: 'Titel' }, { cell_type: 'code', source: '1 + 1' }] }] }
    expect(parseNotebook(JSON.stringify(v3), 'old.ipynb').cells.map((c) => c.type)).toEqual(['heading', 'code'])
    expect(() => parseNotebook('{not json', 'broken.ipynb')).toThrow(/readable Jupyter notebook/)
  })

  it('extract_text returns the notebook, and render_pages refuses it', async () => {
    const t = makeTestJob()
    mkdirSync(join(t.worktree, 'demo'), { recursive: true })
    writeFileSync(join(t.worktree, 'demo', 'nb.ipynb'), JSON.stringify(NOTEBOOK))
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await extractText(ws, t.config, t.job, { path: 'demo/nb.ipynb' })
    expect(r).toMatchObject({ kind: 'notebook', cellCount: 3, pageCount: null, lineCount: null })
    expect(r.text).toContain('=== cell 2 (code) ===')
    await expect(renderPages(ws, t.config, t.job, { path: 'demo/nb.ipynb', pages: [1], quality: 'overview' })).rejects.toMatchObject({
      code: 'VISION_NOT_NEEDED',
    })
  })

  it('numbers lines of a source file for line-based findings and code edits', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await extractText(ws, t.config, t.job, { path: 'notes.md', lineNumbers: true })
    expect(r).toMatchObject({ kind: 'text', lineCount: 2 })
    expect(r.text.split('\n')[0]).toBe('1\t# Notes')
  })
})

describe('submission kinds', () => {
  it('tells notebooks, code, documents and images apart', () => {
    expect(submissionKind([{ path: 'submission/nb.ipynb' }])).toBe('notebook')
    expect(submissionKind([{ path: 'submission/nb.ipynb' }, { path: 'submission/scan.png' }])).toBe('mixed')
    expect(submissionKind([{ path: 'submission/stats.py' }, { path: 'submission/test_stats.py' }], { allowSubmissionCode: true })).toBe('code')
    expect(submissionKind([{ path: 'Abgabe.pdf' }])).toBe('document')
    expect(submissionKind([{ path: 'essay.md' }])).toBe('document')
    expect(submissionKind([{ path: 'scan.png' }])).toBe('image')
    expect(submissionKind([{ path: 'Abgabe.pdf' }, { path: 'scan.png' }])).toBe('mixed')
  })
})
