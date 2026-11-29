/**
 * Tool policy for grading sessions (docs/05 "策略钩子", docs/08 "审批策略").
 * Pure classification lives here so it can be tested without a harness.
 */
import { isAbsolute, resolve } from 'node:path'
import { isInside } from './store.ts'

export type PolicyDecision =
  | { kind: 'allow' }
  /** No opinion: let the rest of the pre-execute waterfall decide. */
  | { kind: 'defer' }
  | { kind: 'ask'; reason: string }
  | { kind: 'deny'; reason: string }

/** Tools that execute commands or code; their text is scanned for GitHub writes. */
const COMMAND_TOOLS: Record<string, readonly string[]> = {
  bash: ['command'],
  pwsh: ['command'],
  terminal_send: ['text'],
  terminal_open: ['command'],
  run_code: ['code'],
}

/** Tools that write files, with the argument(s) carrying the target path. */
const WRITE_TOOLS: Record<string, readonly string[]> = {
  write: ['file_path'],
  edit: ['file_path'],
  str_replace_editor: ['path'],
  office_convert: ['output_path', 'outputPath'],
}

const NETWORK_TOOLS = new Set(['web_fetch', 'web_search'])
const NETWORK_PREFIXES = ['stagehand_']

/** Capabilities a grading session never needs and that have side effects outside the job. */
const DENIED_TOOLS: Record<string, string> = {
  plugin_manager: 'installing plugins is not allowed during grading',
  plugin_market: 'installing plugins is not allowed during grading',
  schedule_create: 'scheduling tasks is not allowed during grading',
  schedule_edit: 'scheduling tasks is not allowed during grading',
  create_worktree: 'creating worktrees is not allowed during grading',
  working_directory: 'the working directory is fixed to the job directory',
}

const GITHUB_REASON = 'Writing to GitHub is reserved for the Corrector publisher after human confirmation in the GUI.'

/** Split shell text into command segments (on ; & | newlines, backticks and $( ). */
function segments(text: string): string[] {
  return text
    .split(/\r?\n|;|&&|\|\||\||&|`|\$\(|\(|\)/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Drop wrappers that precede the real program: env assignments, sudo, time, &, Start-Process … */
function stripPrefixes(segment: string): string {
  let s = segment
  for (let i = 0; i < 8; i++) {
    const before = s
    s = s
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '')
      .replace(/^(?:sudo|time|exec|command|nohup|env|xargs|builtin|call|start|cmd\s+\/c|Start-Process(?:\s+-FilePath)?|Invoke-Expression|iex|powershell(?:\.exe)?\s+-c(?:ommand)?|pwsh(?:\.exe)?\s+-c(?:ommand)?|bash\s+-c|sh\s+-c)\s+/i, '')
      .replace(/^&\s*/, '')
    if (s === before) break
  }
  return s
}

/** Program and remaining arguments of a segment, or a nested command line (`bash -c "…"`). */
function programOf(segment: string): { program: string; rest: string } | { nested: string } {
  const s = stripPrefixes(segment)
  const quoted = /^"([^"]*)"(.*)$|^'([^']*)'(.*)$/s.exec(s)
  let first: string
  let rest: string
  if (quoted) {
    first = quoted[1] ?? quoted[3] ?? ''
    rest = quoted[2] ?? quoted[4] ?? ''
    // A quoted string that is itself a command line rather than a program path.
    if (!rest.trim() && /\s/.test(first) && !/^(?:[A-Za-z]:[\\/]|[\\/])/.test(first)) return { nested: first }
  } else {
    const m = /^(\S*)(.*)$/s.exec(s)
    first = m?.[1] ?? ''
    rest = m?.[2] ?? ''
  }
  const base = first.split(/[\\/]/).pop() ?? ''
  return { program: base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ''), rest }
}

/**
 * Returns a denial reason when text (a shell command or code) could write to
 * GitHub: any `gh` invocation, `git push`, `hub` writes, or direct GitHub API
 * access. Conservative on purpose: the agent never needs GitHub.
 */
export function githubWriteReason(text: string): string | null {
  if (/\b(?:api|uploads)\.github\.com\b/i.test(text)) return `${GITHUB_REASON} (direct GitHub API access)`
  // Programmatic invocations such as subprocess.run(["gh", "issue", ...]) or spawn('git', ['push']).
  if (/["']gh(?:\.exe)?["']\s*,\s*\[?\s*["'][a-z-]+["']/i.test(text)) return `${GITHUB_REASON} (gh invocation)`
  if (/["']git(?:\.exe)?["']\s*,\s*\[?\s*(?:["'][^"']*["']\s*,\s*)*["']push["']/i.test(text)) return `${GITHUB_REASON} (git push)`
  for (const segment of segments(text)) {
    const target = programOf(segment)
    if ('nested' in target) {
      const nested = githubWriteReason(target.nested)
      if (nested) return nested
      continue
    }
    const program = target.program
    if (program === 'gh' || program === 'hub') return `${GITHUB_REASON} (${program} CLI)`
    if (program === 'git') {
      // Skip global options (-C dir, -c k=v, --git-dir=…) to find the subcommand.
      const sub = target.rest.replace(/^(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+/, '').split(/\s+/)[0]
      if (sub?.toLowerCase() === 'push' || sub?.toLowerCase() === 'send-email') return `${GITHUB_REASON} (git ${sub})`
    }
  }
  return null
}

function stringArgs(args: unknown, keys: readonly string[]): string[] {
  if (!args || typeof args !== 'object') return []
  const record = args as Record<string, unknown>
  return keys.flatMap((k) => {
    const v = record[k]
    if (typeof v === 'string') return [v]
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
    return []
  })
}

/** File paths touched by an apply_patch input. */
function patchPaths(input: string): string[] {
  return [...input.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$|^\*\*\* Move to:\s*(.+)$/gm)].map((m) => (m[1] ?? m[2] ?? '').trim())
}

function writeOutsideJobs(paths: string[], jobsRoot: string): string | null {
  for (const p of paths) {
    if (!p) continue
    if (isAbsolute(p)) {
      if (!isInside(resolve(jobsRoot), resolve(p))) return p
    } else if (p.split(/[\\/]/).includes('..')) return p
  }
  return null
}

export interface PolicyOptions {
  /** Absolute jobs root; file writes must stay below it. */
  jobsRoot: string
}

export function classifyToolCall(name: string, args: unknown, opts: PolicyOptions): PolicyDecision {
  if (name.startsWith('corrector_')) return { kind: 'allow' }
  if (DENIED_TOOLS[name]) return { kind: 'deny', reason: DENIED_TOOLS[name] }

  const commandKeys = COMMAND_TOOLS[name]
  if (commandKeys) {
    for (const text of stringArgs(args, commandKeys)) {
      const reason = githubWriteReason(text)
      if (reason) return { kind: 'deny', reason }
    }
    return { kind: 'ask', reason: `Run ${name} during grading` }
  }

  const writeKeys = WRITE_TOOLS[name]
  if (writeKeys || name === 'apply_patch') {
    if (name === 'str_replace_editor' && (args as { command?: unknown } | null)?.command === 'view') return { kind: 'defer' }
    const paths = name === 'apply_patch' ? stringArgs(args, ['input']).flatMap(patchPaths) : stringArgs(args, writeKeys ?? [])
    const outside = writeOutsideJobs(paths, opts.jobsRoot)
    if (outside) return { kind: 'deny', reason: `Writing outside the job directory is not allowed (${outside})` }
    return { kind: 'defer' }
  }

  if (NETWORK_TOOLS.has(name) || NETWORK_PREFIXES.some((p) => name.startsWith(p))) {
    return { kind: 'ask', reason: `Network access (${name}) during grading` }
  }
  return { kind: 'defer' }
}

/** Monotonic final guard: GitHub writes from any command-executing tool. */
export function guardReason(name: string, args: unknown): string | null {
  if (name.startsWith('corrector_')) return null
  const keys = COMMAND_TOOLS[name] ?? ['command', 'cmd', 'script', 'code']
  for (const text of stringArgs(args, keys)) {
    const reason = githubWriteReason(text)
    if (reason) return reason
  }
  return null
}
