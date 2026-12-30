import { defineConfig } from '@playwright/test'

const port = Number(process.env.E2E_PORT ?? 4399)

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  // The tests share one backend store; parallel workers on Windows can race on job.json renames.
  ...(process.env.CI ? {} : { workers: 1 }),
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // Locally an installed browser can be used (PW_CHANNEL=msedge|chrome); CI installs chromium.
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm exec vite build && node --conditions=@corrector/source e2e/serve.ts',
    url: `http://127.0.0.1:${port}/`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { E2E_PORT: String(port) },
  },
})
