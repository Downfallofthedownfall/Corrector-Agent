/**
 * In-process assembly as in the dsh tutorial (system-prompt + tools + native
 * executor + this plugin), driving calls through the real tool pipeline.
 */
import { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import * as systemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as nativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as tools from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import * as plugin from '../src/index.ts'
import { makeProgrammingJob, makeTestJob, STRUCTURE } from './helpers.ts'

let root: Context | undefined
afterEach(async () => {
  await root?.fiber.dispose()
  root = undefined
})

async function assemble(config: Record<string, unknown>) {
  root = new Context()
  await root.plugin(systemPrompt.default)
  await root.plugin(tools.default)
  await root.plugin(nativeExecutor)
  await root.plugin(plugin, config as never)
  return root
}

let seq = 0
async function call(ctx: Context, name: string, args: unknown) {
  const result = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: `call-${++seq}` as ToolCallId, name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const r = result.results[0]!.result
  const text = r.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  return { isError: r.isError, text }
}

describe('plugin inside a dsh tool registry', () => {
  it('registers corrector_* tools and the grader prompt section, without publishing tools', async () => {
    const t = makeTestJob()
    const ctx = await assemble({ ...t.config })
    const names = ctx.tools.schemas().map((s) => s.name)
    expect(names.filter((n) => n.startsWith('corrector_')).sort()).toEqual([
      'corrector_add_assessment',
      'corrector_add_finding',
      'corrector_add_verified',
      'corrector_compute',
      'corrector_crop',
      'corrector_extract_text',
      'corrector_finalize_report',
      'corrector_get_prior_review',
      'corrector_job_info',
      'corrector_list_files',
      'corrector_render_pages',
      'corrector_set_formal_checks',
      'corrector_set_prior_comments',
      'corrector_set_structure',
      'corrector_stage',
      'corrector_update_completeness',
      'corrector_update_finding',
    ])
    expect(names.some((n) => /publish|push|pr_|issue|gh_|github/.test(n))).toBe(false)
  })

  it('executes tools through the pipeline with argument validation and stable errors', async () => {
    const t = makeTestJob()
    const ctx = await assemble({ ...t.config })
    const info = await call(ctx, 'corrector_job_info', { jobId: t.job.id })
    expect(info.isError).toBe(false)
    expect(info.text).toContain('"id": "physics"')

    const bad = await call(ctx, 'corrector_job_info', {})
    expect(bad.isError).toBe(true)

    const missing = await call(ctx, 'corrector_job_info', { jobId: 'NOPE' })
    expect(missing).toMatchObject({ isError: true })
    expect(missing.text).toContain('not found')

    expect((await call(ctx, 'corrector_set_structure', { jobId: t.job.id, structure: STRUCTURE })).text).toContain('Not yet checked: 1b, 2')
    const added = await call(ctx, 'corrector_add_finding', {
      jobId: t.job.id,
      taskId: '1a',
      severity: 'notation',
      category: 'notation',
      confidence: 'medium',
      locations: [{ file: 'submission', page: 1 }],
      title: 'Skalarprodukt als Vektor geschrieben',
      detail: 'Das Skalarprodukt ist ein Skalar und kein Vektor.',
    })
    expect(added).toEqual({ isError: false, text: 'f-001 added.' })
  })

  it('accepts comma lists, numeric strings and ranges as page batches', async () => {
    const t = makeTestJob()
    const ctx = await assemble({ ...t.config })
    for (const pages of [['1'], ['1, 2'], [1, 2], '1-2', 1, 'all']) {
      const r = await call(ctx, 'corrector_render_pages', { jobId: t.job.id, role: 'submission', pages, quality: 'overview' })
      expect(r.isError, `${JSON.stringify(pages)}: ${r.text}`).toBe(false)
      expect(r.text).toContain('rendered')
    }
    const bad = await call(ctx, 'corrector_render_pages', { jobId: t.job.id, role: 'submission', pages: ['seite eins'], quality: 'overview' })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('not a page number')
  })

  it('accepts code edits through the tool parameter schema of a programming job', async () => {
    const t = makeProgrammingJob()
    const ctx = await assemble({ ...t.config })
    await call(ctx, 'corrector_set_structure', { jobId: t.job.id, structure: STRUCTURE })
    const args = {
      jobId: t.job.id,
      taskId: '1b',
      severity: 'error',
      category: 'result',
      confidence: 'medium',
      locations: [{ file: 'submission', line: 3 }],
      title: 'Median bei gerader Anzahl falsch',
      detail: 'Bei gerader Länge wird nur das obere mittlere Element zurückgegeben.',
      evidence: 'median([4, 1, 3, 2]) liefert 3 statt 2,5.',
      fix: 'Die beiden mittleren Werte mitteln.',
      codeEdits: [{ file: 'submission/stats.py', startLine: 2, endLine: 3, replacement: '    ordered = sorted(values)\n    return ordered[len(ordered) // 2]' }],
    }
    const added = await call(ctx, 'corrector_add_finding', args)
    expect(added.isError, added.text).toBe(false)
    const bad = await call(ctx, 'corrector_add_finding', { ...args, codeEdits: [{ file: 'submission/stats.py', startLine: 9, endLine: 9, replacement: 'x' }] })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('out of range')
  })

  it('denies GitHub writes before any tool body runs', async () => {
    const t = makeTestJob()
    const ctx = await assemble({ ...t.config })
    let ran = false
    const { defineTool } = tools
    ctx.tools.register(
      defineTool({
        name: 'bash',
        description: 'stub shell',
        parameters: { command: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
        async execute() {
          ran = true
          return 'ran'
        },
      }),
    )
    for (const command of ['gh issue comment 1 -b x', 'git push origin main', 'gh api -X POST repos/o/r/issues']) {
      const r = await call(ctx, 'bash', { command })
      expect(r.isError).toBe(true)
      expect(r.text).toContain('reserved for the Corrector publisher')
    }
    expect(ran).toBe(false)
  })
})
