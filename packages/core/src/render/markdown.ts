/** Small Markdown helpers shared by the renderers. */

/** Indent every line after the first so multi-line text stays inside a list item. */
export function indentContinuation(text: string, indent = '  '): string {
  return text
    .trim()
    .split('\n')
    .map((line, i) => (i === 0 || line.length === 0 ? line : indent + line))
    .join('\n')
}

/** Collapse whitespace and cut to `max` characters (with an ellipsis). */
export function oneLine(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max - 1).trimEnd()}…`
}

export function basename(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

export function stem(path: string): string {
  const base = basename(path)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/**
 * Split markdown into segments that are code (fenced blocks, inline code spans,
 * HTML comments) and segments that are prose, so rewrites only touch prose.
 */
export function splitCode(markdown: string): { text: string; code: boolean }[] {
  const out: { text: string; code: boolean }[] = []
  const pattern = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[^\n]*(?=\n|$)|(`+)[^`][\s\S]*?\3|<!--[\s\S]*?-->/g
  let last = 0
  for (const match of markdown.matchAll(pattern)) {
    let start = match.index
    // Keep a leading newline captured by the fence alternative on the prose side.
    if (match[1] === '\n') start += 1
    if (start > last) out.push({ text: markdown.slice(last, start), code: false })
    const end = match.index + match[0].length
    out.push({ text: markdown.slice(start, end), code: true })
    last = end
  }
  if (last < markdown.length) out.push({ text: markdown.slice(last), code: false })
  return out
}

const MENTION = /(?<![\w`/@.-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(\/[A-Za-z0-9_.-]+)?(?![\w-])/g

/**
 * Rewrite `@login` (and `@org/team`) outside code into inline code so GitHub
 * sends no notification. Returns the rewritten text and the affected handles.
 */
export function neutralizeMentions(markdown: string): { text: string; mentions: string[] } {
  const mentions: string[] = []
  const text = splitCode(markdown)
    .map((seg) =>
      seg.code
        ? seg.text
        : seg.text.replace(MENTION, (_m, login: string, team: string | undefined) => {
            const handle = `@${login}${team ?? ''}`
            mentions.push(handle)
            return `\`${handle}\``
          }),
    )
    .join('')
  return { text, mentions: [...new Set(mentions)] }
}

/** Natural-order comparison for task ids such as '2', '2a', '10', '3c(ii)'. */
export function naturalCompare(a: string, b: string): number {
  const ta = a.match(/\d+|\D+/g) ?? []
  const tb = b.match(/\d+|\D+/g) ?? []
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
    const x = ta[i]!
    const y = tb[i]!
    const nx = /^\d/.test(x)
    const ny = /^\d/.test(y)
    if (nx && ny) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return diff
    } else if (x !== y) {
      if (nx !== ny) return nx ? -1 : 1
      return x < y ? -1 : 1
    }
  }
  return ta.length - tb.length
}

/** Comparator for task ids: assignment order first, then natural order; `null` (global) first. */
export function taskComparator(order: readonly string[] | undefined) {
  const index = new Map((order ?? []).map((id, i) => [id, i]))
  return (a: string | null | undefined, b: string | null | undefined): number => {
    if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1
    const ia = index.get(a)
    const ib = index.get(b)
    if (ia !== undefined && ib !== undefined) return ia - ib
    if (ia !== undefined) return -1
    if (ib !== undefined) return 1
    return naturalCompare(a, b)
  }
}
