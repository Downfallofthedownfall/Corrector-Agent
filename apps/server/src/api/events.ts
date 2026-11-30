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

/**
 * Events of an events.jsonl file. Lines that do not parse are skipped: a process killed
 * while appending leaves a torn last line, which must not break the whole stream.
 */
function parseEvents(text: string): ServerEvent[] {
  const events: ServerEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line) as ServerEvent
      if (typeof event?.seq === 'number') events.push(event)
    } catch {
      // Torn line: skipped.
    }
  }
  return events
}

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
        if (!existsSync(file)) return
        const text = await readFile(file, 'utf8')
        created.seq = Math.max(0, ...parseEvents(text).map((e) => e.seq))
        // Terminate a torn last line so the next event starts on a line of its own.
        if (text && !text.endsWith('\n')) await appendFile(file, '\n', 'utf8')
      })().catch(() => undefined)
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
    // Listen (buffering) before waiting for pending appends: an event emitted from here on is
    // buffered, and one emitted before has its append queued on the tail awaited below, so it
    // is in the file. Waiting first would miss an event emitted in between.
    const buffered: ServerEvent[] = []
    let replaying = true
    const wrapped: Listener = (e) => (replaying ? buffered.push(e) : listener(e))
    ch.listeners.add(wrapped)
    try {
      await ch.ready
      await ch.tail
      const file = this.file(jobId)
      let last = since
      if (existsSync(file)) {
        for (const event of parseEvents(await readFile(file, 'utf8'))) {
          if (event.seq > last) {
            listener(event)
            last = event.seq
          }
        }
      }
      replaying = false
      for (const e of buffered) {
        if (e.seq > last) {
          listener(e)
          last = e.seq
        }
      }
    } catch (error) {
      ch.listeners.delete(wrapped)
      throw error
    }
    return () => ch.listeners.delete(wrapped)
  }

  forget(jobId: string): void {
    this.channels.delete(jobId)
  }
}
