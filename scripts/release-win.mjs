#!/usr/bin/env node
/**
 * Builds the portable Windows release:
 *
 *   release/Corrector-<version>-win-x64/
 *     Corrector.exe        launcher (starts the server, opens the GUI)
 *     runtime/node.exe     the Node.js that built the release
 *     app/server/          production build with its dependencies (pnpm deploy, hoisted)
 *     app/web/dist/        the GUI
 *     README.txt
 *   release/Corrector-<version>-win-x64.zip
 *
 * Usage: pnpm release:win [--keep-office]   (Windows only)
 * --keep-office keeps dsh's LibreOffice kits (~335 MB), which grading does not use.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  console.error('release-win must run on Windows')
  process.exit(1)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const name = `Corrector-${version}-win-x64`
const out = join(root, 'release', name)
const keepOffice = process.argv.includes('--keep-office')
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root, shell: false, ...opts })
// pnpm as started by `pnpm release:win`: a native pnpm.exe, or a JS entry run by Node.
const execpath = process.env.npm_execpath ?? ''
const pnpm = /\.(c|m)?js$/i.test(execpath) ? [process.execPath, execpath] : [execpath || 'pnpm.exe']

console.log(`\n== Building ${name}`)
rmSync(out, { recursive: true, force: true })
rmSync(`${out}.zip`, { force: true })
mkdirSync(join(out, 'runtime'), { recursive: true })

run(pnpm[0], [...pnpm.slice(1), 'build'])

console.log('\n== Deploying the server with production dependencies')
run(pnpm[0], [...pnpm.slice(1), '--filter', '@corrector/server', 'deploy', '--prod', '--config.node-linker=hoisted', join(out, 'app', 'server')])
for (const extra of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) rmSync(join(out, 'app', 'server', extra), { force: true })
if (!keepOffice) {
  for (const pkg of ['libreoffice-kit-win32-x64', 'libreoffice-kit-wasm']) {
    rmSync(join(out, 'app', 'server', 'node_modules', '@deepseek-ai', pkg), { recursive: true, force: true })
  }
}

console.log('\n== Copying the GUI and the Node.js runtime')
cpSync(join(root, 'apps', 'web', 'dist'), join(out, 'app', 'web', 'dist'), { recursive: true })
copyFileSync(process.execPath, join(out, 'runtime', 'node.exe'))

console.log('\n== Compiling Corrector.exe')
const csc = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
if (!existsSync(csc)) throw new Error(`C# compiler not found at ${csc}`)
run(csc, ['/nologo', '/codepage:65001', '/optimize+', '/target:exe', `/out:${join(out, 'Corrector.exe')}`, join(root, 'packaging', 'windows', 'Launcher.cs')])

writeFileSync(
  join(out, 'README.txt'),
  [
    `Corrector ${version} (portable, Windows x64)`,
    '',
    'Start: double-click Corrector.exe. The GUI opens at http://127.0.0.1:4317/ in your browser;',
    'keep the console window open while you work and close it to stop Corrector.',
    '',
    'First steps in the GUI:',
    '  1. Settings: enter your DeepSeek API key (stored only in %USERPROFILE%\\.corrector\\secrets.json).',
    '  2. Without Poppler (pdftoppm/pdftotext): untick "model reads page images" and choose',
    '     "DeepSeek OCR API". With Poppler on PATH, deepseek-flash reads the pages directly.',
    '  3. For issue/PR feedback: install GitHub CLI and run "gh auth login".',
    '',
    'Command line: Corrector.exe doctor | Corrector.exe run --repo … --submission … --assignment …',
    'Data: %USERPROFILE%\\.corrector (jobs, repository cache, settings). Set CORRECTOR_HOME to move it.',
    '',
    'Source and documentation: https://github.com/Downfallofthedownfall/Corrector-Agent (MIT licence)',
    `Bundled: Node.js ${process.version} (MIT), DeepSeek Harness (dsh) and other npm packages under their own licences.`,
    '',
  ].join('\r\n'),
)
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE.txt'))

console.log('\n== Zipping')
const tar = join(process.env.WINDIR ?? 'C:\\Windows', 'System32', 'tar.exe')
run(tar, ['-a', '-c', '-f', `${out}.zip`, '-C', join(root, 'release'), name])
const mb = (p) => `${Math.round(statSync(p).size / 1024 / 1024)} MB`
console.log(`\nDone: ${out}.zip (${mb(`${out}.zip`)})`)
