/**
 * Per-job event stream for /api/jobs/:id/events. Every event gets `at` and a
 * per-job monotonically increasing `seq`; events are appended to
 * jobs/<id>/events.jsonl so a reconnect with ?since=<seq> can replay them.
 */
import { existsSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ServerEvent, ServerEventBody } from '@corrector/core'
import type { JobStore } from '../jobs/store.ts'

type Listener = (event: ServerEvent) => void

interface Channel {
  seq: number
  listeners: Set<Listener>
  ready: Promise<void>
  /** Serializes appends so the file order matches seq. */
  tail: Promise<void>
}

export class EventHub {
  private readonly channels = new Map<string, Channel>()
  private readonly store: JobStore

  constructor(store: JobStore) {
    this.store = store
  }

  private file(jobId: string): string {
    return join(this.store.dir(jobId), 'events.jsonl')
  }

  private channel(jobId: string): Channel {
    let ch = this.channels.get(jobId)
    if (!ch) {
      const created: Channel = { seq: 0, listeners: new Set(), ready: Promise.resolve(), tail: Promise.resolve() }
      created.ready = (async () => {
        const file = this.file(jobId)
        if (existsSync(file)) {
          const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
          const last = lines.at(-1)
          if (last) created.seq = (JSON.parse(last) as ServerEvent).seq
        }
      })()
      this.channels.set(jobId, created)
      ch = created
    }
    return ch
  }

  async emit(jobId: string, body: ServerEventBody): Promise<ServerEvent> {
    const ch = this.channel(jobId)
    await ch.ready
    const event = { ...body, at: new Date().toISOString(), seq: ++ch.seq } as ServerEvent
    ch.tail = ch.tail.then(() => appendFile(this.file(jobId), `${JSON.stringify(event)}\n`, 'utf8')).catch(() => undefined)
    for (const listener of ch.listeners) {
      try {
        listener(event)
      } catch {
        // A broken subscriber must not stop the others.
      }
    }
    return event
  }

  /** Replay events after `since`, then deliver live ones. Returns the unsubscribe function. */
  async subscribe(jobId: string, since: number, listener: Listener): Promise<() => void> {
    const ch = this.channel(jobId)
    await ch.ready
    await ch.tail
    const buffered: ServerEvent[] = []
    let replaying = true
    const wrapped: Listener = (e) => (replaying ? buffered.push(e) : listener(e))
    ch.listeners.add(wrapped)
    const file = this.file(jobId)
    let last = since
    if (existsSync(file)) {
      for (const line of (await readFile(file, 'utf8')).split('\n')) {
        if (!line) continue
        const event = JSON.parse(line) as ServerEvent
        if (event.seq > since) {
          listener(event)
          last = event.seq
        }
      }
    }
    replaying = false
    for (const e of buffered) if (e.seq > last) listener(e)
    return () => ch.listeners.delete(wrapped)
  }

  forget(jobId: string): void {
    this.channels.delete(jobId)
  }
}
