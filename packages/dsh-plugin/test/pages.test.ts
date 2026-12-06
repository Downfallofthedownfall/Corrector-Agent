import { describe, expect, it } from 'vitest'
import { parsePagesInput } from '../src/extract.ts'

describe('parsePagesInput', () => {
  it('accepts the page selections models actually send', () => {
    expect(parsePagesInput([1, 2, 3])).toEqual([1, 2, 3])
    expect(parsePagesInput(3)).toEqual([3])
    expect(parsePagesInput(['1'])).toEqual([1])
    expect(parsePagesInput(['1, 2, 3'])).toEqual([1, 2, 3])
    expect(parsePagesInput('1,2,3')).toEqual([1, 2, 3])
    expect(parsePagesInput('1 2 3')).toEqual([1, 2, 3])
    expect(parsePagesInput('1-3')).toEqual([1, 2, 3])
    expect(parsePagesInput('1 - 3')).toEqual([1, 2, 3])
    expect(parsePagesInput('1–2')).toEqual([1, 2])
    expect(parsePagesInput(['1-2', 5])).toEqual([1, 2, 5])
    expect(parsePagesInput(' all ')).toBe('all')
    expect(parsePagesInput(['all'])).toBe('all')
  })

  it('deduplicates and sorts', () => {
    expect(parsePagesInput([3, 1, 2, 2])).toEqual([1, 2, 3])
    expect(parsePagesInput(['3,1-2'])).toEqual([1, 2, 3])
  })

  it('rejects nonsense with a message the model can act on', () => {
    for (const bad of [[], [''], ['x'], ['seite eins'], ['0'], [1.5], ['3-1'], [[]], [null]]) {
      expect(() => parsePagesInput(bad), JSON.stringify(bad)).toThrow(/pages: /)
    }
    expect(() => parsePagesInput([])).toThrow(/no page numbers/)
    expect(() => parsePagesInput(['3-1'])).toThrow(/descending/)
    expect(() => parsePagesInput(['x'])).toThrow(/"x" is not a page number/)
  })
})
