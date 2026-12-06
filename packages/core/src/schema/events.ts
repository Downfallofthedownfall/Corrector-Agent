import type { Assessment, Finding } from './finding.ts'
import type { JobStatus, PublishRecord, StageState } from './job.ts'
import type { Structure } from './structure.ts'

/** Events pushed over `/api/jobs/:id/events`, without the envelope fields. */
export type ServerEventBody =
  | { type: 'job.status'; status: JobStatus }
  | { type: 'stage'; stage: StageState }
  | { type: 'agent.text.delta'; text: string }
  /** The model started generating a step (a long think, before any tool call). */
  | { type: 'agent.step'; step: number }
  | { type: 'agent.turn.done'; finishReason: string }
  | { type: 'tool.call'; callId: string; name: string; argsPreview: string }
  | { type: 'tool.result'; callId: string; name: string; ok: boolean; preview: string; durationMs: number }
  | { type: 'page.rendered'; role: string; page: number; url: string }
  | { type: 'finding.added' | 'finding.updated'; finding: Finding }
  | { type: 'assessment.added'; assessment: Assessment }
  | { type: 'structure.updated'; structure: Structure }
  | { type: 'approval.request'; requestId: string; tool: string; params: unknown; reason?: string }
  | { type: 'question.request'; requestId: string; questions: unknown[] }
  /** An approval or question was answered, cancelled or timed out. */
  | { type: 'request.resolved'; requestId: string }
  | { type: 'report.ready'; reportPath: string }
  | { type: 'publish.progress'; step: number; total: number; description: string }
  | { type: 'publish.done'; records: PublishRecord[] }
  | { type: 'error'; code: string; message: string }

/** Every event carries `at` and a per-job monotonically increasing `seq`. */
export type ServerEvent = ServerEventBody & { at: string; seq: number }
