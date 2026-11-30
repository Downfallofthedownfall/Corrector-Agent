import { describe, expect, it } from 'vitest'
import { isSameOrigin } from '../src/urls.ts'

describe('isSameOrigin', () => {
  const app = 'http://127.0.0.1:4317/'

  it('accepts pages of the local server', () => {
    expect(isSameOrigin('http://127.0.0.1:4317/', app)).toBe(true)
    expect(isSameOrigin('http://127.0.0.1:4317/#/jobs/01JDEMO000000000000000000A/report', app)).toBe(true)
  })

  it('rejects look-alike URLs that share the prefix', () => {
    expect(isSameOrigin('http://127.0.0.1:4317@phish.example/', app)).toBe(false)
    expect(isSameOrigin('http://127.0.0.1:43170/', app)).toBe(false)
    expect(isSameOrigin('http://127.0.0.1:4317.phish.example/', app)).toBe(false)
    expect(isSameOrigin('https://127.0.0.1:4317/', app)).toBe(false)
    expect(isSameOrigin('not a url', app)).toBe(false)
    expect(isSameOrigin('http://127.0.0.1:4317/', undefined)).toBe(false)
  })
})
