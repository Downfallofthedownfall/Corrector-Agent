import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const versionOf = (entry: string) => (JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8')) as { version: string }).version

describe('bundled libraries', () => {
  it('use the KaTeX build that rehype-katex renders with', () => {
    const require = createRequire(import.meta.url)
    const own = versionOf(require.resolve('katex'))
    const used = versionOf(createRequire(require.resolve('rehype-katex')).resolve('katex'))
    // 0.19 renamed .accent/.overlay; the 0.16 HTML then renders \vec without its accent
    // positioning (the arrow ends up on the baseline).
    expect(own).toBe(used)
  })
})
