/**
 * Starts the backend for the GUI end-to-end test: a fresh CORRECTOR_HOME, a
 * local git "remote" standing in for course/physik, the fake gh, and the
 * scripted harness instead of dsh. Run with: node --conditions=@corrector/source e2e/serve.ts
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../server/src/api/server.ts'
import { loadConfig } from '../../server/src/config.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'corrector-e2e-'))
const home = join(root, 'home')
const remote = join(root, 'remote')
mkdirSync(join(remote, 'anna', 'Physik'), { recursive: true })
mkdirSync(join(remote, 'Ubungen', 'Physik'), { recursive: true })
writeFileSync(join(remote, 'anna', 'Physik', 'Physik W45.pdf'), '%PDF-1.4 synthetic submission')
writeFileSync(join(remote, 'Ubungen', 'Physik', 'Blatt03.pdf'), '%PDF-1.4 synthetic assignment')
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...args], { cwd: remote })
git('init', '-q', '-b', 'main')
git('add', '.')
git('commit', '-q', '-m', 'init')

writeFileSync(join(here, 'fake-gh.json'), JSON.stringify({ remote, state: join(root, 'gh-state.json') }))
mkdirSync(home, { recursive: true })
// JSON is valid YAML.
writeFileSync(join(home, 'config.yaml'), JSON.stringify({ binaries: { gh: [process.execPath, join(here, 'fake-gh.mjs')] } }))

const config = await loadConfig(home)
const port = Number(process.env.E2E_PORT ?? 4399)
const server = await startServer({ config, port, harness: 'fake', webDist: join(here, '..', 'dist') })
process.stdout.write(`e2e server ready at ${server.url}\n`)
