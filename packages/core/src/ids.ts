/** Sequential, human-friendly ids: f-001, v-001, a-01, p-01. */
export const ID_PREFIX = {
  finding: { prefix: 'f', width: 3 },
  verification: { prefix: 'v', width: 3 },
  assessment: { prefix: 'a', width: 2 },
  priorComment: { prefix: 'p', width: 2 },
} as const

export type IdKind = keyof typeof ID_PREFIX

export function formatId(kind: IdKind, n: number): string {
  const { prefix, width } = ID_PREFIX[kind]
  return `${prefix}-${String(n).padStart(width, '0')}`
}

/** Next id after the highest existing one of the same kind. */
export function nextId(kind: IdKind, existing: Iterable<string>): string {
  const { prefix } = ID_PREFIX[kind]
  let max = 0
  for (const id of existing) {
    const m = new RegExp(`^${prefix}-(\\d+)$`).exec(id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return formatId(kind, max + 1)
}
