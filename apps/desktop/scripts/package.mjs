#!/usr/bin/env node
/**
 * Builds the Windows installer for the desktop app:
 *
 *   release/desktop/Corrector-Setup-<version>.exe    NSIS installer (per user, choosable folder)
 *   release/desktop/win-unpacked/                    the installed layout, for smoke tests
 *
 * The server and GUI are staged in a temporary folder that is removed afterwards.
 *
 * Layout inside the app: resources/app.asar (Electron main process only),
 * resources/server (production build + dependencies, pnpm deploy, hoisted)
 * and resources/web/dist (the GUI). The server runs on Electron's own Node
 * (ELECTRON_RUN_AS_NODE), so no separate Node.js is shipped.
 *
 * Usage: pnpm release:desktop [--keep-office] [--dir]
 *   --keep-office  keep dsh's LibreOffice kits (~335 MB), which grading does not use
 *   --dir          only build win-unpacked, no installer
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Arch, build, Platform } from 'electron-builder'

if (process.platform !== 'win32') {
  console.error('the desktop installer is built on Windows')
  process.exit(1)
}
const desktop = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = join(desktop, '..', '..')
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
// Staging area for the deployed server and the GUI; removed after packaging.
const stage = mkdtempSync(join(tmpdir(), 'corrector-desktop-'))
const output = join(root, 'release', 'desktop')
const keepOffice = process.argv.includes('--keep-office')
const dirOnly = process.argv.includes('--dir')
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root, shell: false, ...opts })
// pnpm as started by `pnpm release:desktop`: a native pnpm.exe, or a JS entry run by Node.
const execpath = process.env.npm_execpath ?? ''
const pnpm = /\.(c|m)?js$/i.test(execpath) ? [process.execPath, execpath] : [execpath || 'pnpm.exe']

console.log(`\n== Building Corrector ${pkg.version} (desktop)`)
rmSync(output, { recursive: true, force: true })
run(pnpm[0], [...pnpm.slice(1), 'build'])
if (!existsSync(join(desktop, 'build', 'icon.png'))) run(process.execPath, [join(desktop, 'scripts', 'make-icon.mjs')])

console.log('\n== Deploying the server with production dependencies')
run(pnpm[0], [...pnpm.slice(1), '--filter', '@corrector/server', 'deploy', '--prod', '--config.node-linker=hoisted', join(stage, 'server')])
for (const extra of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) rmSync(join(stage, 'server', extra), { force: true })
if (!keepOffice) {
  for (const name of ['libreoffice-kit-win32-x64', 'libreoffice-kit-wasm']) {
    rmSync(join(stage, 'server', 'node_modules', '@deepseek-ai', name), { recursive: true, force: true })
  }
}
cpSync(join(root, 'apps', 'web', 'dist'), join(stage, 'web', 'dist'), { recursive: true })

// electron-builder's own 7za is a 32-bit build that crashes now and then on the ~96 000 files of the
// server's node_modules; an installed 64-bit 7-Zip takes the same arguments and does not.
const system7z = join(process.env.ProgramFiles ?? 'C:\\Program Files', '7-Zip', '7z.exe')
if (!process.env.ELECTRON_BUILDER_7ZIP_PATH && existsSync(system7z)) {
  process.env.ELECTRON_BUILDER_7ZIP_PATH = system7z
  console.log(`using ${system7z}`)
}

console.log('\n== Packaging with electron-builder')
await build({
  projectDir: desktop,
  targets: Platform.WINDOWS.createTarget(dirOnly ? 'dir' : 'nsis', Arch.x64),
  config: {
    appId: 'io.github.corrector-agent.desktop',
    productName: 'Corrector',
    copyright: 'MIT licence',
    directories: { output, buildResources: 'build' },
    // Use the Electron already installed for development instead of downloading it again.
    electronDist: join(desktop, 'node_modules', 'electron', 'dist'),
    electronVersion: pkg.devDependencies.electron,
    files: ['dist/main.cjs', 'package.json'],
    extraResources: [{ from: join(root, 'LICENSE'), to: 'LICENSE.txt' }],
    // The server and GUI are copied verbatim: extraResources would drop the server's node_modules.
    afterPack: async ({ appOutDir }) => {
      const resources = join(appOutDir, 'resources')
      cpSync(join(stage, 'server'), join(resources, 'server'), { recursive: true })
      cpSync(join(stage, 'web'), join(resources, 'web'), { recursive: true })
      // Electron's sample app is not needed next to ours.
      rmSync(join(resources, 'default_app.asar'), { force: true })
    },
    asar: true,
    npmRebuild: false,
    nodeGypRebuild: false,
    win: { icon: 'build/icon.png', executableName: 'Corrector' },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'Corrector',
      artifactName: 'Corrector-Setup-${version}.${ext}',
      license: join(root, 'LICENSE'),
    },
  },
}).finally(() => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }))

const mb = (p) => `${Math.round(statSync(p).size / 1024 / 1024)} MB`
const installer = join(output, `Corrector-Setup-${pkg.version}.exe`)
console.log(`\nDone: ${dirOnly ? join(output, 'win-unpacked') : `${installer} (${mb(installer)})`}`)
