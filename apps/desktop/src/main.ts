/**
 * Corrector desktop app: an Electron window around the local Corrector server.
 *
 * The server runs as a child of this same executable in Node mode
 * (ELECTRON_RUN_AS_NODE=1), bound to 127.0.0.1 on a free port. The window
 * loads the GUI the server serves (with its per-start session token). The
 * renderer gets no Node access; external links open in the default browser.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, session, shell } from 'electron'
import { isSameOrigin } from './urls.ts'

const DOCS_URL = 'https://github.com/Downfallofthedownfall/Corrector-Agent'

let server: ChildProcess | undefined
let serverUrl: string | undefined
let window: BrowserWindow | undefined
let quitting = false

/** Server and GUI files: packaged under resources/, or the repository build in development. */
function serverEntry(): string {
  const packaged = join(process.resourcesPath, 'server', 'dist', 'cli', 'main.js')
  if (app.isPackaged) return packaged
  return join(__dirname, '..', '..', 'server', 'dist', 'cli', 'main.js')
}

function logFile(): string {
  const dir = join(app.getPath('userData'), 'logs')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'server.log')
}

function log(line: string): void {
  try {
    appendFileSync(logFile(), `${new Date().toISOString()} ${line}\n`)
  } catch {
    // Logging must never break the app.
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}

/** Start the server and resolve with its URL once it is listening. */
async function startServer(): Promise<string> {
  const entry = serverEntry()
  if (!existsSync(entry)) throw new Error(`Corrector server not found at ${entry}. Run "pnpm build" first.`)
  const port = await freePort()
  const args = [entry, 'serve', '--port', String(port)]
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  log(`starting ${process.execPath} ${args.join(' ')}`)
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  server = child
  return new Promise<string>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error('the Corrector server did not start within 60 s')), 60_000)
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      // Never log the session token printed for the Vite dev server.
      log(text.replace(/token=[^&\s]+/g, 'token=***').trimEnd())
      buffer += text
      const m = /Corrector GUI: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(buffer)
      if (m) {
        clearTimeout(timer)
        resolve(m[1]!)
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      log(`server exited with ${code}`)
      if (!quitting) {
        if (serverUrl) {
          dialog.showErrorBox('Corrector', `The Corrector server stopped unexpectedly (exit ${code}).\nLog: ${logFile()}`)
          app.quit()
        } else reject(new Error(`the Corrector server exited with ${code}; see ${logFile()}`))
      }
    })
  })
}

function stopServer(): void {
  const child = server
  server = undefined
  if (!child?.pid || child.exitCode !== null) return
  if (process.platform === 'win32') {
    // The dsh runtime runs as a grandchild: end the whole tree.
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    child.kill('SIGTERM')
  }
}

const LOADING_HTML = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8"><title>Corrector</title>
<style>html,body{height:100%;margin:0}body{display:grid;place-items:center;font:15px system-ui,'Segoe UI',sans-serif;background:#f6f7f9;color:#5f6878}
@media (prefers-color-scheme:dark){body{background:#12151b;color:#9aa3b2}}
.dot{width:10px;height:10px;border-radius:50%;background:#3559e0;display:inline-block;margin:0 3px;animation:b 1s infinite ease-in-out}
.dot:nth-child(2){animation-delay:.15s}.dot:nth-child(3){animation-delay:.3s}@keyframes b{0%,80%,100%{opacity:.25}40%{opacity:1}}</style></head>
<body><div style="text-align:center"><div><span class="dot"></span><span class="dot"></span><span class="dot"></span></div><p>Starting Corrector…</p></div></body></html>`)}`

function isAppUrl(url: string): boolean {
  return isSameOrigin(url, serverUrl)
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    title: 'Corrector',
    backgroundColor: '#f6f7f9',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  })
  win.once('ready-to-show', () => win.show())
  // Links to GitHub issues/PRs etc. open in the default browser; nothing else opens.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault()
      if (url.startsWith('https://')) void shell.openExternal(url)
    }
  })
  // The GUI asks before a reload or close loses unsaved report edits (beforeunload);
  // Electron shows no prompt of its own, so ask here. preventDefault() means "leave".
  win.webContents.on('will-prevent-unload', (event) => {
    const text = unloadText()
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: [text.leave, text.stay],
      defaultId: 1,
      cancelId: 1,
      title: 'Corrector',
      message: text.message,
    })
    if (choice === 0) event.preventDefault()
    else quitting = false
  })
  return win
}

function unloadText(): { message: string; leave: string; stay: string } {
  const locale = app.getLocale().toLowerCase()
  if (locale.startsWith('de')) return { message: 'Ungespeicherte Änderungen verwerfen?', leave: 'Verwerfen', stay: 'Abbrechen' }
  if (locale.startsWith('zh')) return { message: '放弃未保存的修改？', leave: '放弃修改', stay: '取消' }
  return { message: 'Discard unsaved changes?', leave: 'Discard', stay: 'Cancel' }
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { label: 'File', submenu: [{ role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as MenuItemConstructorOptions]),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Documentation', click: () => void shell.openExternal(DOCS_URL) },
        { label: 'Open server log', click: () => void shell.openPath(logFile()) },
        { label: `Corrector ${app.getVersion()}`, enabled: false },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    if (window) {
      if (window.isMinimized()) window.restore()
      window.focus()
    }
  })
  app.on('before-quit', () => {
    quitting = true
  })
  // Stop the server only once every window has closed: a window may still keep the
  // quit from happening (unsaved changes), and then the GUI needs its server.
  app.on('will-quit', () => {
    quitting = true
    stopServer()
  })
  app.on('window-all-closed', () => app.quit())

  await app.whenReady()
  buildMenu()
  // The GUI needs no device permissions; only clipboard writes (copy Markdown).
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
  window = createWindow()
  await window.loadURL(LOADING_HTML)
  try {
    serverUrl = await startServer()
    await window.loadURL(serverUrl)
  } catch (error) {
    log(`startup failed: ${(error as Error).message}`)
    dialog.showErrorBox('Corrector could not start', `${(error as Error).message}\n\nLog: ${logFile()}`)
    app.quit()
  }
}

void main()
