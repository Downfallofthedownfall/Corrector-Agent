#!/usr/bin/env node
/**
 * Stand-in for the GitHub CLI in the GUI end-to-end test. Reads fake-gh.json
 * (written by serve.ts) next to this file: { remote, state }. Clones come from
 * a local git repository; issue comments live in the state file.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(readFileSync(join(here, 'fake-gh.json'), 'utf8'))
const args = process.argv.slice(2)
const state = existsSync(cfg.state) ? JSON.parse(readFileSync(cfg.state, 'utf8')) : { comments: [], next: 1000 }
const save = () => writeFileSync(cfg.state, JSON.stringify(state, null, 2))
const has = (...words) => words.every((w) => args.includes(w))
const after = (flag) => args[args.indexOf(flag) + 1]

if (has('auth', 'status')) {
  process.stdout.write('Logged in to github.com (fake)\n')
} else if (has('repo', 'clone')) {
  const dir = args[3]
  const extra = args.includes('--') ? args.slice(args.indexOf('--') + 1) : []
  const r = spawnSync('git', ['clone', ...extra, cfg.remote, dir], { stdio: 'inherit' })
  process.exit(r.status ?? 1)
} else if (has('issue', 'view')) {
  const n = Number(args[2])
  process.stdout.write(
    JSON.stringify({
      number: n,
      title: 'Korrektur W45',
      state: 'OPEN',
      url: `https://github.com/course/physik/issues/${n}`,
      body: '1a) Die Kraft zeigt nach unten?',
      comments: state.comments.map((c) => ({ url: `https://github.com/course/physik/issues/${n}#issuecomment-${c.id}`, body: c.body, author: { login: 'corrector' } })),
    }),
  )
} else if (has('issue', 'comment')) {
  const n = Number(args[2])
  const id = state.next++
  state.comments.push({ id, body: readFileSync(after('--body-file'), 'utf8') })
  save()
  process.stdout.write(`https://github.com/course/physik/issues/${n}#issuecomment-${id}\n`)
} else if (has('api', 'PATCH')) {
  const id = Number(/comments\/(\d+)/.exec(args.find((a) => a.includes('/comments/')))[1])
  const c = state.comments.find((x) => x.id === id)
  c.body = JSON.parse(readFileSync(after('--input'), 'utf8')).body
  save()
  process.stdout.write(JSON.stringify({ id, html_url: `https://github.com/course/physik/issues/9#issuecomment-${id}` }))
} else if (has('api', 'DELETE')) {
  const id = Number(/comments\/(\d+)/.exec(args.find((a) => a.includes('/comments/')))[1])
  state.comments = state.comments.filter((x) => x.id !== id)
  save()
} else {
  process.stderr.write(`fake gh: unsupported ${args.join(' ')}\n`)
  process.exit(1)
}
