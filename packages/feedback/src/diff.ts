/** Right-side line numbers a review comment may target, parsed from a unified diff patch. */
export function commentableLines(patch: string | undefined): Set<number> {
  const lines = new Set<number>()
  if (!patch) return lines
  let right = 0
  let inHunk = false
  for (const line of patch.split('\n')) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      right = Number(header[1])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('+') || line.startsWith(' ')) {
      lines.add(right)
      right++
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file"
    }
    // '-' lines exist only on the left side.
  }
  return lines
}
