import { describe, expect, it } from 'vitest'
import { initialLiveState, reduceEvent } from '../src/api/events.ts'

const at = '2026-12-06T21:24:58.000Z'
const ev = (body: Record<string, unknown>, seq: number) => ({ ...body, at, seq }) as Parameters<typeof reduceEvent>[1]

describe('reduceEvent agent steps', () => {
  it('shows the model step while it thinks and clears it when the turn ends', () => {
    const thinking = reduceEvent(initialLiveState, ev({ type: 'agent.step', step: 6 }, 1))
    expect(thinking.step).toEqual({ index: 6, at })
    const done = reduceEvent(thinking, ev({ type: 'agent.turn.done', finishReason: 'stop' }, 2))
    expect(done.step).toBeUndefined()
  })

  it('ignores a replayed event that is not newer', () => {
    const thinking = reduceEvent(initialLiveState, ev({ type: 'agent.step', step: 6 }, 5))
    const replayed = reduceEvent(thinking, ev({ type: 'agent.step', step: 3 }, 5))
    expect(replayed.step?.index).toBe(6)
  })
})
