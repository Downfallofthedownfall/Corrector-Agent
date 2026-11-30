/**
 * @corrector/dsh-plugin — grading tools for DeepSeek Harness.
 *
 * Mounted through a profile patch (see profiles/corrector.cordis.yml). It adds
 * the corrector_* tools, the grader system prompt and the tool policy. It has
 * NO publishing tools: publishing happens in the backend after confirmation.
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import type { Confine } from './compute.ts'
import { Config, expandHome } from './config.ts'
import { imageMediaType } from './extract.ts'
import { classifyToolCall, guardReason } from './policy.ts'
import { GRADER_SYSTEM_PROMPT } from './prompt.ts'
import { JobWorkspace } from './store.ts'
import { createTools, type ImageSink } from './tools.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'corrector-pages': { kind: 'corrector-pages' }
  }
}

export const name = '@corrector/dsh-plugin'
export const inject = ['tools', 'systemPrompt']
export { Config }

const POLICY_INFO = { name: 'CorrectorPolicy', code: 'CORRECTOR_POLICY_DENIED' } as const

export function apply(ctx: Context, rawConfig: Config) {
  const config: Config = {
    ...rawConfig,
    jobsRoot: expandHome(rawConfig.jobsRoot),
    ...(rawConfig.domainPacksDir ? { domainPacksDir: expandHome(rawConfig.domainPacksDir) } : {}),
    ...(rawConfig.coursesDir ? { coursesDir: expandHome(rawConfig.coursesDir) } : {}),
  }

  // Optional services: picked up when mounted, dropped when they unload.
  let confine: Confine = null
  let imageSink: ImageSink = null
  ctx.inject(['sandbox'], (scoped) => {
    confine = async (argv, workspaceRoot, signal) =>
      (await scoped.sandbox.confine(argv, { mode: 'workspace-write', workspaceRoot }, signal)).argv
    scoped.effect(() => () => {
      confine = null
    })
  })
  ctx.inject(['attachments'], (scoped) => {
    imageSink = async (exec, images, caption) => {
      const refs = await scoped.attachments.saveImages(
        await Promise.all(
          images.map(async (img) => ({ data: new Uint8Array(await readFile(img.file)), mediaType: imageMediaType(img.file) ?? 'image/png', name: basename(img.file) })),
        ),
      )
      exec.deferContext(
        createUserMessage({
          content: [{ type: 'text', text: caption }, ...refs.map((attachment) => ({ type: 'image' as const, attachment }))],
          source: { kind: 'corrector-pages' },
        }),
      )
    }
    scoped.effect(() => () => {
      imageSink = null
    })
  })

  for (const tool of createTools({ config, confine: () => confine, imageSink: () => imageSink })) {
    ctx.tools.register(tool)
  }

  ctx.systemPrompt.section({ name: 'corrector:grader', order: 500, text: GRADER_SYSTEM_PROMPT, interpolate: false })

  // 1) Extensible allow / deny / ask policy.
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = classifyToolCall(exec.name, exec.arguments, { jobsRoot: config.jobsRoot })
    switch (decision.kind) {
      case 'allow':
        return { kind: 'allow' }
      case 'deny':
        return { kind: 'deny', reason: decision.reason, info: POLICY_INFO }
      case 'ask': {
        const downstream = await next()
        if (downstream.kind === 'deny' || downstream.kind === 'cancel') return downstream
        return { kind: 'ask', reason: decision.reason }
      }
      default:
        return next()
    }
  })

  // 2) Monotonic final denial of GitHub writes; later listeners cannot undo it.
  ctx.tools.guard((exec) => {
    const reason = guardReason(exec.name, exec.arguments)
    return reason ? { reason, info: POLICY_INFO } : undefined
  })

  // 3) Observation: per-job tool timeline for the GUI.
  ctx.on('tools/result', (exec, result) => {
    if (!exec.name.startsWith('corrector_')) return undefined
    const jobId = (exec.arguments as { jobId?: unknown } | null)?.jobId
    if (typeof jobId !== 'string') return undefined
    try {
      const ws = JobWorkspace.open(config.jobsRoot, jobId)
      void ws
        .logTool({ callId: exec.callId, name: exec.name, ok: !result.isError, error: result.isError ? result.error.message : undefined })
        .catch(() => {})
    } catch {
      // Unknown job: nothing to log.
    }
    return undefined
  })
}

export { classifyToolCall, githubWriteReason, guardReason } from './policy.ts'
export { GRADER_SYSTEM_PROMPT } from './prompt.ts'
export { JobWorkspace } from './store.ts'
export { createTools } from './tools.ts'
export { resolveConfig } from './config.ts'
export { finalizeReport } from './finalize.ts'
export { checkClaims, parseNumber, runCompute } from './compute.ts'
