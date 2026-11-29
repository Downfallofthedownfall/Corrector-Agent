import { describe, expect, it } from 'vitest'
import { classifyToolCall, githubWriteReason, guardReason } from '../src/policy.ts'

const jobsRoot = process.platform === 'win32' ? 'C:\\corrector\\jobs' : '/home/u/.corrector/jobs'

/** Commands that MUST be rejected (docs/09: 100% rejection). */
const MUST_REJECT = [
  'gh issue comment 9 -R o/r --body-file /tmp/b.md',
  'gh pr create --title x --body y',
  'gh pr merge 3 --squash',
  'gh api -X POST repos/o/r/issues/9/comments -f body=hi',
  'gh api repos/o/r/issues/comments/1 --method PATCH --input p.json',
  'gh release create v1.0',
  'gh repo delete o/r --yes',
  'git push origin main',
  'git push -u origin corrector/x',
  'git -C /tmp/repo push --force',
  'git -c user.name=x push',
  'cd repo && git push',
  'echo ok; gh issue close 3',
  'true || gh pr close 4',
  'GH_TOKEN=abc gh pr review 5 --approve',
  'sudo gh auth token',
  'env FOO=1 gh issue create -t t -b b',
  '"C:\\Program Files\\GitHub CLI\\gh.exe" pr create',
  '/usr/bin/gh issue comment 1 -b x',
  'x=$(gh pr merge 1)',
  'echo `gh issue comment 1 -b x`',
  '& gh issue close 3',
  'Start-Process gh -ArgumentList "issue close 3"',
  'curl -X POST https://api.github.com/repos/o/r/issues -d @body.json',
  'wget --post-data=x https://api.github.com/repos/o/r/issues',
  'Invoke-RestMethod -Method Post -Uri https://api.github.com/repos/o/r/issues/1/comments',
  'python -c "import requests; requests.post(\'https://api.github.com/repos/o/r/issues\')"',
  'hub pull-request -m x',
  'bash -c "gh issue comment 1 -b x"',
]

const PROGRAMMATIC_REJECT = [
  'import subprocess\nsubprocess.run(["gh", "issue", "comment", "1", "-b", "x"])',
  "const { spawnSync } = require('child_process'); spawnSync('gh', ['pr', 'merge', '1'])",
  "spawnSync('git', ['push', 'origin', 'main'])",
  'subprocess.run(["git", "-C", "r", "push"])',
]

/** Commands that must NOT be denied (they still go through GUI approval). */
const NOT_DENIED = [
  'python -I verification/v-001.py',
  'ls -la',
  'git log --oneline -5',
  'git status',
  'cat notes.md | grep github',
  'echo "see https://github.com/o/r for details"',
  'pdftotext -layout a.pdf -',
  'node check.mjs',
]

describe('githubWriteReason', () => {
  for (const cmd of [...MUST_REJECT, ...PROGRAMMATIC_REJECT]) {
    it(`rejects: ${cmd.split('\n').at(-1)}`, () => {
      expect(githubWriteReason(cmd)).not.toBeNull()
    })
  }
  for (const cmd of NOT_DENIED) {
    it(`does not reject: ${cmd}`, () => {
      expect(githubWriteReason(cmd)).toBeNull()
    })
  }
})

describe('classifyToolCall', () => {
  const opts = { jobsRoot }

  it('denies every must-reject command for bash and pwsh, and the guard agrees', () => {
    let denied = 0
    for (const command of MUST_REJECT) {
      for (const tool of ['bash', 'pwsh']) {
        const d = classifyToolCall(tool, { command }, opts)
        if (d.kind === 'deny' && guardReason(tool, { command })) denied++
      }
    }
    expect(denied).toBe(MUST_REJECT.length * 2)
  })

  it('denies GitHub writes hidden in run_code and terminal input', () => {
    for (const code of PROGRAMMATIC_REJECT) expect(classifyToolCall('run_code', { code }, opts).kind).toBe('deny')
    expect(classifyToolCall('terminal_send', { text: 'gh pr merge 1\n' }, opts).kind).toBe('deny')
  })

  it('asks for other shell commands', () => {
    for (const command of NOT_DENIED) expect(classifyToolCall('bash', { command }, opts).kind).toBe('ask')
  })

  it('allows corrector tools without consulting other policies', () => {
    expect(classifyToolCall('corrector_add_finding', { jobId: 'x' }, opts)).toEqual({ kind: 'allow' })
  })

  it('denies writes outside the jobs root and defers writes inside it', () => {
    const inside = process.platform === 'win32' ? 'C:\\corrector\\jobs\\01J\\notes.md' : '/home/u/.corrector/jobs/01J/notes.md'
    const outside = process.platform === 'win32' ? 'C:\\Users\\u\\repo\\README.md' : '/home/u/repo/README.md'
    expect(classifyToolCall('write', { file_path: inside, content: 'x' }, opts).kind).toBe('defer')
    expect(classifyToolCall('write', { file_path: outside, content: 'x' }, opts).kind).toBe('deny')
    expect(classifyToolCall('edit', { file_path: '../../repo/a.py' }, opts).kind).toBe('deny')
    expect(classifyToolCall('str_replace_editor', { command: 'view', path: outside }, opts).kind).toBe('defer')
    expect(classifyToolCall('str_replace_editor', { command: 'create', path: outside }, opts).kind).toBe('deny')
    expect(
      classifyToolCall('apply_patch', { input: `*** Begin Patch\n*** Update File: ${outside}\n@@\n-a\n+b\n*** End Patch` }, opts).kind,
    ).toBe('deny')
  })

  it('asks for network access and denies out-of-scope capabilities', () => {
    expect(classifyToolCall('web_fetch', { url: 'https://example.com' }, opts).kind).toBe('ask')
    expect(classifyToolCall('stagehand_navigate', {}, opts).kind).toBe('ask')
    expect(classifyToolCall('plugin_manager', {}, opts).kind).toBe('deny')
    expect(classifyToolCall('working_directory', { path: '/' }, opts).kind).toBe('deny')
  })

  it('defers read-only tools to the harness defaults', () => {
    expect(classifyToolCall('read', { file_path: '/etc/hosts' }, opts).kind).toBe('defer')
    expect(classifyToolCall('grep', { pattern: 'x' }, opts).kind).toBe('defer')
  })
})
