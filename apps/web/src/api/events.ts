import type { Finding, ServerEvent, StageState, Structure } from '@corrector/core'
import { useEffect, useReducer, useRef } from 'react'
import { eventsUrl } from './client.ts'

export interface ToolEntry {
  callId: string
  name: string
  argsPreview: string
  ok?: boolean
  preview?: string
  durationMs?: number
}

export interface OpenRequest {
  kind: 'approval' | 'question'
  requestId: string
  tool?: string
  reason?: string
  params?: unknown
  questions?: unknown[]
}

export interface JobLiveState {
  connected: boolean
  lastSeq: number
  status?: string
  stages: Record<string, StageState>
  text: string
  tools: ToolEntry[]
  findings: Record<string, Finding>
  structure?: Structure
  pages: { role: string; page: number }[]
  requests: Record<string, OpenRequest>
  publishProgress?: { step: number; total: number; description: string }
  /** The model step being generated right now (a long think has no text or tool call yet). */
  step?: { index: number; at: string }
  reportReady: boolean
  errors: { code: string; message: string }[]
}

export const initialLiveState: JobLiveState = { connected: false, lastSeq: 0, stages: {}, text: '', tools: [], findings: {}, pages: [], requests: {}, reportReady: false, errors: [] }

type Action = { type: 'connected'; value: boolean } | { type: 'event'; event: ServerEvent } | { type: 'reset' }

export function reduceEvent(state: JobLiveState, event: ServerEvent): JobLiveState {
  if (event.seq <= state.lastSeq) return state
  const s: JobLiveState = { ...state, lastSeq: event.seq }
  switch (event.type) {
    case 'job.status':
      return { ...s, status: event.status }
    case 'stage':
      return { ...s, stages: { ...s.stages, [event.stage.id]: event.stage } }
    case 'agent.text.delta':
      return { ...s, text: (s.text + event.text).slice(-20_000) }
    case 'agent.step':
      return { ...s, step: { index: event.step, at: event.at } }
    case 'agent.turn.done':
      return { ...s, step: undefined }
    case 'tool.call':
      return { ...s, tools: [...s.tools, { callId: event.callId, name: event.name, argsPreview: event.argsPreview }].slice(-300) }
    case 'tool.result':
      return {
        ...s,
        tools: s.tools.map((t) => (t.callId === event.callId ? { ...t, ok: event.ok, preview: event.preview, durationMs: event.durationMs } : t)),
      }
    case 'finding.added':
    case 'finding.updated':
      return { ...s, findings: { ...s.findings, [event.finding.id]: event.finding } }
    case 'structure.updated':
      return { ...s, structure: event.structure }
    case 'page.rendered':
      return s.pages.some((p) => p.role === event.role && p.page === event.page)
        ? s
        : { ...s, pages: [...s.pages, { role: event.role, page: event.page }].sort((a, b) => a.role.localeCompare(b.role) || a.page - b.page) }
    case 'approval.request':
      return { ...s, requests: { ...s.requests, [event.requestId]: { kind: 'approval', requestId: event.requestId, tool: event.tool, ...(event.reason ? { reason: event.reason } : {}), params: event.params } } }
    case 'question.request':
      return { ...s, requests: { ...s.requests, [event.requestId]: { kind: 'question', requestId: event.requestId, questions: event.questions } } }
    case 'request.resolved': {
      const { [event.requestId]: _gone, ...rest } = s.requests
      return { ...s, requests: rest }
    }
    case 'report.ready':
      return { ...s, reportReady: true }
    case 'publish.progress':
      return { ...s, publishProgress: { step: event.step, total: event.total, description: event.description } }
    case 'publish.done':
      return { ...s, publishProgress: undefined }
    case 'error':
      return { ...s, errors: [...s.errors, { code: event.code, message: event.message }] }
    default:
      return s
  }
}

function reducer(state: JobLiveState, action: Action): JobLiveState {
  if (action.type === 'reset') return initialLiveState
  if (action.type === 'connected') return { ...state, connected: action.value }
  return reduceEvent(state, action.event)
}

/** Live state of one job from /api/jobs/:id/events, reconnecting with ?since=. */
export function useJobEvents(jobId: string | undefined, onEvent?: (e: ServerEvent) => void): JobLiveState {
  const [state, dispatch] = useReducer(reducer, initialLiveState)
  const lastSeq = useRef(0)
  const handler = useRef(onEvent)
  handler.current = onEvent

  useEffect(() => {
    if (!jobId) return
    dispatch({ type: 'reset' })
    lastSeq.current = 0
    let ws: WebSocket | undefined
    let stopped = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = () => {
      ws = new WebSocket(eventsUrl(jobId, lastSeq.current))
      ws.addEventListener('open', () => dispatch({ type: 'connected', value: true }))
      ws.addEventListener('message', (m) => {
        const event = JSON.parse(String(m.data)) as ServerEvent
        if (event.seq <= lastSeq.current) return
        lastSeq.current = event.seq
        dispatch({ type: 'event', event })
        handler.current?.(event)
      })
      ws.addEventListener('close', () => {
        dispatch({ type: 'connected', value: false })
        if (!stopped) retry = setTimeout(connect, 1500)
      })
    }
    connect()
    return () => {
      stopped = true
      if (retry) clearTimeout(retry)
      ws?.close()
    }
  }, [jobId])
  return state
}
