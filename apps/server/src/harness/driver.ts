/**
 * Harness driver — the only server module that talks to DeepSeek Harness
 * (AGENTS.md rule 4). One dsh session per job; the session works in the job
 * directory, so dsh's workspace-write boundary is the job directory.
 */
import { existsSync } from 'node:fs'
import { readFile, realpath, rm, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { type Job, RUNNABLE_STATUSES, type ServerEventBody } from '@corrector/core'
import { DeepSeekHarness, type HarnessNotification, type HarnessSession, type SdkPromptContentBlock } from '@deepseek-ai/dsh-sdk-client'
import type { SdkUserQuestionRequest, SdkUserQuestionResult } from '@deepseek-ai/dsh-sdk-protocol'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { ServerConfig } from '../config.ts'
import type { JobStore } from '../jobs/store.ts'
import { SecretStore } from '../secrets.ts'
import { pluginEntry, writePatch } from './patch.ts'
import { CONTINUE_PROMPT, kickoffPrompt, queuedImagesPrompt } from './prompt.ts'

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled'

export interface ApprovalRequest {
  sessionId: string
  toolName: string
  callId?: string
  reason?: string
}

export interface DriverHooks {
  onEvent?: (event: ServerEventBody) => void
  /** GUI / terminal approval; the hook announces the request itself. Default: reject (fail closed). */
  onApproval?: (request: ApprovalRequest) => Promise<ApprovalOutcome>
  /** Answers ask_user_question. Default: cancelled. */
  onQuestion?: (request: SdkUserQuestionRequest, signal: AbortSignal) => Promise<SdkUserQuestionResult>
}

export interface RunJobOptions {
  /** Extra turns (continue / queued images) after the kickoff before giving up. */
  maxExtraTurns?: number
  /** Cancels the run: the dsh runtime is closed and the job becomes 'cancelled'. */
  signal?: AbortSignal
}

export interface RunJobResult {
  finished: boolean
  sessionId: string
  turns: number
  finalResponse: string
}

/** Tokens the agent must never see: GitHub access stays with the publisher. */
const STRIPPED_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']

export function childEnv(entry: string, parent: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent, ...extra }
  for (const key of Object.keys(env)) if (STRIPPED_ENV.includes(key.toUpperCase())) delete env[key]
  if (entry.endsWith('.ts')) {
    // Development: load workspace packages from source inside the dsh process.
    env.NODE_OPTIONS = [parent.NODE_OPTIONS, '--conditions=@corrector/source'].filter(Boolean).join(' ')
  }
  return env
}

/**
 * The API key entered in the GUI, exported to the dsh process under the names
 * the DeepSeek provider and the OCR adapter read (default DEEPSEEK_API_KEY).
 */
export async function keyEnv(config: ServerConfig): Promise<Record<string, string>> {
  const effective = await new SecretStore(config.secretsFile).effectiveDeepseekKey()
  if (!effective || effective.source !== 'gui') return {}
  return { DEEPSEEK_API_KEY: effective.key, [config.ocr.deepseek.apiKeyEnv]: effective.key }
}

function preview(value: unknown, max = 200): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Map SDK notifications to GUI events (docs/07 WebSocket protocol). */
export function notificationToEvents(n: HarnessNotification, started: Map<string, number>): ServerEventBody[] {
  if (n.method !== 'session.event') return []
  const event = (n.params as { event?: { type?: string; data?: Record<string, unknown> } }).event
  const data = event?.data ?? {}
  switch (event?.type) {
    case 'tool/call': {
      const callId = String(data.callId)
      started.set(callId, Date.now())
      return [{ type: 'tool.call', callId, name: String(data.name), argsPreview: preview(data.arguments) }]
    }
    case 'tool/result': {
      const message = data.message as { toolCallId?: string; isError?: boolean; content?: { type: string; text?: string }[] } | undefined
      const callId = String(message?.toolCallId ?? '')
      const text = (message?.content ?? []).map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('')
      const t0 = started.get(callId)
      started.delete(callId)
      return [
        {
          type: 'tool.result',
          callId,
          name: '',
          ok: !message?.isError,
          preview: preview(text),
          durationMs: t0 ? Date.now() - t0 : 0,
        },
      ]
    }
    case 'step/start':
      // The model began a step: it may think for a minute before its first tool call,
      // so the GUI needs this to show that something is happening.
      return [{ type: 'agent.step', step: Number(data.step ?? 0) }]
    case 'turn/end':
      return [{ type: 'agent.turn.done', finishReason: String(data.reason ?? '') }]
    default:
      return []
  }
}

async function reportWrittenAfter(dir: string, since: number): Promise<boolean> {
  const file = join(dir, 'report.json')
  if (!existsSync(file)) return false
  return (await stat(file)).mtimeMs >= since
}

type QueuedImageType = 'image/png' | 'image/jpeg' | 'image/webp'
const QUEUED_IMAGE_TYPES: Record<string, QueuedImageType> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

/**
 * A queued image file, or null when it is not an image inside the job directory.
 * pending-images.json lives in the agent-writable job directory, so its paths are untrusted.
 */
async function queuedImageFile(dir: string, file: unknown): Promise<{ path: string; mimeType: QueuedImageType } | null> {
  if (typeof file !== 'string' || !file) return null
  const mimeType = QUEUED_IMAGE_TYPES[extname(file).toLowerCase()]
  if (!mimeType) return null
  try {
    const root = await realpath(dir)
    const target = await realpath(resolve(root, file))
    const rel = relative(root, target)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    return { path: target, mimeType }
  } catch {
    return null
  }
}

/** Images the plugin queued because no attachment service was available (docs/05 route 2). */
export async function takeQueuedImages(dir: string): Promise<SdkPromptContentBlock[] | null> {
  const file = join(dir, 'pending-images.json')
  if (!existsSync(file)) return null
  let queued: unknown
  try {
    queued = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    queued = []
  }
  await rm(file, { force: true })
  const images: { path: string; mimeType: QueuedImageType; label: string }[] = []
  for (const q of Array.isArray(queued) ? (queued as { file?: unknown; label?: unknown }[]) : []) {
    const image = await queuedImageFile(dir, q?.file)
    if (image) images.push({ ...image, label: typeof q.label === 'string' ? q.label : 'image' })
  }
  if (images.length === 0) return null
  const blocks: SdkPromptContentBlock[] = [{ type: 'text', text: queuedImagesPrompt(images.map((q) => q.label)) }]
  for (const q of images) {
    const data = (await readFile(q.path)).toString('base64')
    blocks.push({ type: 'image', data, mimeType: q.mimeType, name: q.label })
  }
  return blocks
}

export async function runJob(
  deps: { config: ServerConfig; store: JobStore },
  jobId: string,
  hooks: DriverHooks = {},
  opts: RunJobOptions = {},
): Promise<RunJobResult> {
  const { config, store } = deps
  const emit = (e: ServerEventBody) => hooks.onEvent?.(e)
  let job: Job = await store.get(jobId)
  if (!RUNNABLE_STATUSES.has(job.status)) {
    throw new Error(`job ${jobId} is '${job.status}' and cannot be started`)
  }
  const jobDir = store.dir(jobId)
  const entry = pluginEntry()
  const patch = await writePatch(config)
  const startedAt = Date.now()

  job = await store.setStatus(jobId, 'running')
  emit({ type: 'job.status', status: 'running' })

  const harness = new DeepSeekHarness({
    profile: 'sdk',
    dshHome: config.dshHome,
    patches: [patch],
    cwd: jobDir,
    provider: config.model.provider,
    model: config.model.id,
    ...(config.model.reasoningEffort ? { reasoningEffort: ReasoningEffortId(config.model.reasoningEffort) } : {}),
    ...(config.model.maxTokens ? { maxTokens: config.model.maxTokens } : {}),
    approvalRequests: true,
    env: childEnv(entry, process.env, await keyEnv(config)),
    initializeTimeoutMs: 60_000,
    onUserQuestion: async (request, { signal }) => (hooks.onQuestion ? hooks.onQuestion(request, signal) : { cancelled: true }),
  })

  const onAbort = () => void harness.close()
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (opts.signal?.aborted) throw new Error('cancelled before start')
    harness.client.start()
    harness.client.onRequest(async (method, params) => {
      if (method !== 'approval/request') throw new Error(`unsupported request ${method}`)
      const request = params as unknown as ApprovalRequest
      const outcome = hooks.onApproval ? await hooks.onApproval(request) : 'rejected'
      return { outcome }
    })
    await harness.start()

    let session: HarnessSession
    if (job.dsh?.sessionId) session = await harness.resumeSession(job.dsh.sessionId)
    else {
      session = harness.session()
      await session.setWorkingDirectory(jobDir)
      job = await store.update(jobId, (j) => ({ ...j, dsh: { sessionId: session.id, provider: config.model.provider, model: config.model.id } }))
    }

    const started = new Map<string, number>()
    const onNotification = (n: HarnessNotification) => {
      for (const e of notificationToEvents(n, started)) emit(e)
    }

    let input: string | SdkPromptContentBlock[] = job.dsh && job.stages.some((s) => s.status !== 'pending' && s.id !== 'intake') ? CONTINUE_PROMPT : kickoffPrompt(job)
    let turns = 0
    let finalResponse = ''
    const maxExtra = opts.maxExtraTurns ?? 3
    for (;;) {
      const result = await session.run(input, { onNotification })
      turns++
      finalResponse = result.finalResponse
      if (await reportWrittenAfter(jobDir, startedAt)) break
      if (turns > maxExtra) break
      input = (await takeQueuedImages(jobDir)) ?? CONTINUE_PROMPT
    }

    const finished = await reportWrittenAfter(jobDir, startedAt)
    await store.setStatus(jobId, finished ? 'review' : 'failed', finished ? undefined : { code: 'NOT_FINALIZED', message: 'the agent stopped before corrector_finalize_report succeeded' })
    emit({ type: 'job.status', status: finished ? 'review' : 'failed' })
    if (finished) emit({ type: 'report.ready', reportPath: 'report.json' })
    return { finished, sessionId: session.id, turns, finalResponse }
  } catch (error) {
    if (opts.signal?.aborted) {
      await store.setStatus(jobId, 'cancelled')
      emit({ type: 'job.status', status: 'cancelled' })
      return { finished: false, sessionId: (await store.get(jobId)).dsh?.sessionId ?? '', turns: 0, finalResponse: '' }
    }
    const message = error instanceof Error ? error.message : String(error)
    await store.setStatus(jobId, 'failed', { code: 'HARNESS_ERROR', message })
    emit({ type: 'error', code: 'HARNESS_ERROR', message })
    throw error
  } finally {
    opts.signal?.removeEventListener('abort', onAbort)
    await harness.close()
  }
}
