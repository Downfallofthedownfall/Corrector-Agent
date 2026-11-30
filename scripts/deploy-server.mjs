/**
 * Deploys apps/server with its production dependencies into a folder for the
 * Windows releases (portable zip and desktop installer).
 *
 * The hoisted layout is flat enough to run from any path, but it carries files
 * nothing loads at runtime. Every file costs install time (unpacking,
 * antivirus scans), so this removes:
 *   - type declarations (*.d.ts, *.d.cts, *.d.mts) and source maps (*.map)
 *   - dsh's LibreOffice kits (~335 MB), unless keepOffice; grading does not use them
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const UNUSED_FILE = /\.(d\.(c|m)?ts|map)$/i
const OFFICE_KITS = ['libreoffice-kit-win32-x64', 'libreoffice-kit-wasm']

/**
 * pnpm as started by `pnpm <script>`: a native pnpm.exe, or a JS entry run by Node.
 * Started by node or npm instead, npm_execpath is missing or names npm, and guessing fails:
 * a pnpm installed through npm has no pnpm.exe on PATH, only a .cmd shim that needs a shell.
 */
export function pnpmCommand() {
  const execpath = process.env.npm_execpath ?? ''
  if (!execpath || !process.env.npm_config_user_agent?.startsWith('pnpm/')) {
    throw new Error('start the release through pnpm: pnpm release:win or pnpm release:desktop')
  }
  return /\.(c|m)?js$/i.test(execpath) ? [process.execPath, execpath] : [execpath]
}

export function deployServer({ root, target, keepOffice = false }) {
  const [pnpm, ...pre] = pnpmCommand()
  execFileSync(pnpm, [...pre, '--filter', '@corrector/server', 'deploy', '--prod', '--config.node-linker=hoisted', target], {
    stdio: 'inherit',
    cwd: root,
    shell: false,
  })
  for (const extra of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) rmSync(join(target, extra), { force: true })
  const modules = join(target, 'node_modules')
  if (!keepOffice) for (const kit of OFFICE_KITS) rmSync(join(modules, '@deepseek-ai', kit), { recursive: true, force: true })

  let removed = 0
  let kept = 0
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    if (UNUSED_FILE.test(entry.name)) {
      rmSync(join(entry.parentPath, entry.name), { force: true })
      removed++
    } else kept++
  }
  console.log(`server dependencies: ${kept} files kept, ${removed} declaration and source map files removed`)
  return { kept, removed }
}
