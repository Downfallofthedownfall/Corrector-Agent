/**
 * Desktop smoke test: the Electron app starts the bundled server (scripted
 * harness, temporary home), shows the GUI, and stops the server on quit.
 *
 * By default it runs the development build (dist/main.cjs). With
 * CORRECTOR_DESKTOP_EXE set to a packaged Corrector.exe (pnpm release:desktop
 * --dir) it tests that instead.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

test('opens the Corrector GUI in an Electron window', async () => {
  const home = mkdtempSync(join(tmpdir(), 'corrector-desktop-'))
  const packaged = process.env.CORRECTOR_DESKTOP_EXE
  const env = { ...process.env, CORRECTOR_HOME: home, CORRECTOR_FAKE_HARNESS: '1' }
  const app = await electron.launch(packaged ? { executablePath: packaged, args: [], env } : { args: [join(__dirname, '..')], env })
  const window = await app.firstWindow()
  await expect(window).toHaveURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 60_000 })
  await expect(window.getByTestId('new-job')).toBeVisible()
  // The renderer has no Node access.
  expect(await window.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined')
  // The bundled server answers health checks, dsh included (slow on a cold CI runner: it starts gh, git, python, dsh).
  await window.getByTestId('nav-settings').click()
  await expect(window.getByText('dsh', { exact: true })).toBeVisible({ timeout: 60_000 })
  await window.screenshot({ path: join(home, 'desktop.png') })
  console.log(`screenshot: ${join(home, 'desktop.png')}`)
  const origin = new URL(window.url()).origin
  await app.close()
  // Quitting stops the server (in will-quit, once the window has closed).
  await expect
    .poll(async () => fetch(`${origin}/api/health`).then(() => 'up', () => 'down'), { timeout: 15_000 })
    .toBe('down')
})
