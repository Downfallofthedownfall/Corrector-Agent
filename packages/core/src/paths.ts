/**
 * Path rules from a Course Profile, e.g.
 *   submission: '{student}/{subject}/{subject} W{week}.pdf'
 *   assignment: 'Ubungen/{subjectDir}/*Blatt{sheet:02d}.pdf'
 *   weekToSheet: { 45: 3, 46: 4 }
 *
 * `{name}` captures one path segment part (no slash); repeated names must match
 * the same text; `{name:02d}` zero-pads a numeric value; `*` matches within a
 * segment. The week → sheet mapping is explicit — never inferred linearly.
 */
export interface PathRules {
  submission: string
  assignment: string
  weekToSheet?: Record<string, number> | undefined
}

export interface AssignmentCandidate {
  path: string
  /** Human-readable reasons, for the GUI. */
  reasons: string[]
}

export interface AssignmentResolution {
  /** Variables captured from the submission path (plus `sheet` when mapped). */
  vars: Record<string, string>
  candidates: AssignmentCandidate[]
  /** True when the user must choose (zero or several candidates, or no mapping). */
  needsConfirmation: boolean
  problems: string[]
}

const escapeRegex = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

function templateToRegex(template: string, known: Record<string, string> = {}): RegExp {
  const seen = new Set<string>()
  let source = ''
  const token = /\{(\w+)(?::0?(\d+)d)?\}|\*/g
  let last = 0
  for (const m of template.matchAll(token)) {
    source += escapeRegex(template.slice(last, m.index))
    last = m.index + m[0].length
    if (m[0] === '*') {
      source += '[^/]*'
      continue
    }
    const name = m[1]!
    const width = m[2] ? Number(m[2]) : undefined
    const value = known[name]
    if (value !== undefined) {
      const formatted = width !== undefined && /^\d+$/.test(value) ? value.padStart(width, '0') : value
      source += escapeRegex(formatted)
    } else if (seen.has(name)) {
      source += `\\k<${name}>`
    } else {
      seen.add(name)
      source += `(?<${name}>[^/]+?)`
    }
  }
  source += escapeRegex(template.slice(last))
  return new RegExp(`^${source}$`)
}

const normalize = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '')

/** Match a path against a template; returns captured variables or null. */
export function matchPathTemplate(template: string, path: string): Record<string, string> | null {
  const m = templateToRegex(template).exec(normalize(path))
  return m ? { ...m.groups } : null
}

export function resolveAssignmentCandidates(
  submissionPath: string,
  rules: PathRules,
  repoFiles: readonly string[],
): AssignmentResolution {
  const problems: string[] = []
  const vars = matchPathTemplate(rules.submission, submissionPath)
  if (!vars) {
    return {
      vars: {},
      candidates: [],
      needsConfirmation: true,
      problems: [`submission path does not match the rule '${rules.submission}'`],
    }
  }
  const known: Record<string, string> = { ...vars }
  if (vars.week !== undefined) {
    const sheet = rules.weekToSheet?.[String(Number(vars.week))] ?? rules.weekToSheet?.[vars.week]
    if (sheet !== undefined) known.sheet = String(sheet)
    else if (rules.assignment.includes('{sheet')) {
      problems.push(`week ${vars.week} has no entry in weekToSheet; choose the assignment manually`)
    }
  }
  const re = templateToRegex(rules.assignment, known)
  const candidates = repoFiles
    .map(normalize)
    .filter((p) => re.test(p))
    .sort()
    .map((path) => ({
      path,
      reasons: [
        `matches '${rules.assignment}'`,
        ...(known.sheet !== undefined && vars.week !== undefined ? [`W${vars.week} → sheet ${known.sheet} (weekToSheet)`] : []),
      ],
    }))
  if (candidates.length === 0) problems.push('no file matches the assignment rule')
  if (candidates.length > 1) problems.push(`${candidates.length} candidates match; choose one`)
  return {
    vars: known,
    candidates,
    needsConfirmation: candidates.length !== 1 || problems.length > 0,
    problems,
  }
}
