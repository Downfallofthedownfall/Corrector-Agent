/** Regressions: image submissions, repeated verified results, job.json writes shared with the server. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { VerifiedResult } from '@corrector/core'
import { describe, expect, it } from 'vitest'
import { imageMediaType, renderPages } from '../src/extract.ts'
import { latestVerified } from '../src/finalize.ts'
import { setStage } from '../src/ops.ts'
import { JobWorkspace } from '../src/store.ts'
import { makeTestJob } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

describe('image submissions', () => {
  it('copies the image into the job directory, where the image sink and the driver read it', async () => {
    const t = makeTestJob({ input: { submission: { path: 'photos/IMG-0001.jpg' } } })
    mkdirSync(join(t.worktree, 'photos'), { recursive: true })
    writeFileSync(join(t.worktree, 'photos', 'IMG-0001.jpg'), PNG)
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const r = await renderPages(ws, t.config, t.job, { path: 'photos/IMG-0001.jpg', pages: 'all', quality: 'overview' })
    expect(r).toMatchObject({ pageCount: 1, ocr: false })
    const image = r.pages[0]!.image!
    expect(image).not.toContain('@worktree')
    expect(existsSync(ws.path(image))).toBe(true)
    expect(readFileSync(ws.path(image))).toEqual(PNG)
    expect(imageMediaType(ws.path(image))).toBe('image/jpeg')
    await expect(renderPages(ws, t.config, t.job, { path: 'photos/IMG-0001.jpg', pages: [2], quality: 'overview' })).rejects.toMatchObject({
      code: 'PAGE_OUT_OF_RANGE',
    })
  })

  it('needs OCR for an image when the model has no vision', async () => {
    const t = makeTestJob({ config: { vision: false } })
    writeFileSync(join(t.worktree, 'scan.png'), PNG)
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    await expect(renderPages(ws, t.config, t.job, { path: 'scan.png', pages: [1], quality: 'overview' })).rejects.toMatchObject({ code: 'OCR_UNAVAILABLE' })
  })
})

describe('verified results', () => {
  it('keeps the latest record of the same confirmation and distinct ones side by side', () => {
    const entries: VerifiedResult[] = [
      { taskId: '2a', statement: '2a: $4\\,\\mathrm{m}$', verificationId: 'v-01', claims: ['2a s'] },
      { taskId: '2b', statement: '2b: 3 s', verificationId: 'v-01', claims: ['2b t'] },
      { taskId: '2a', statement: '2a: $4{,}0\\,\\mathrm{m}$', verificationId: 'v-01', claims: ['2a s'] },
      { taskId: '3', statement: '3: plausible' },
    ]
    const kept = latestVerified(entries)
    expect(kept.map((e) => e.statement)).toEqual(['2b: 3 s', '2a: $4{,}0\\,\\mathrm{m}$', '3: plausible'])
  })
})

describe('stage writes', () => {
  it('waits for the job.json lock held by the server', async () => {
    const t = makeTestJob()
    const ws = JobWorkspace.open(t.jobsRoot, t.job.id)
    const lock = join(t.jobsRoot, t.job.id, 'job.json.lock')
    writeFileSync(lock, '1\n')
    let done = false
    const pending = setStage(ws, 'extract', 'running').then(() => {
      done = true
    })
    await new Promise((r) => setTimeout(r, 60))
    expect(done).toBe(false)
    rmSync(lock)
    await pending
    expect((await ws.readJob()).stages.find((s) => s.id === 'extract')?.status).toBe('running')
    expect(existsSync(lock)).toBe(false)
  })
})
