/** HTTP + WebSocket server, bound to 127.0.0.1 only (docs/07, docs/08). */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { WebSocketServer } from 'ws'
import type { ServerConfig } from '../config.ts'
import { runJob } from '../harness/driver.ts'
import { runFakeJob } from '../harness/fake.ts'
import { JobStore } from '../jobs/store.ts'
import { RepoCache } from '../repos/cache.ts'
import { checkRequest, createApp } from './app.ts'
import { EventHub } from './events.ts'
import { PublishService } from './publish.ts'
import { type JobRunner, RunManager } from './runs.ts'
import type { Exec } from '@corrector/feedback'

export interface StartOptions {
  config: ServerConfig
  /** 0 picks a free port. */
  port?: number
  webDist?: string
  /** Extra allowed origins, e.g. the Vite dev server. */
  devOrigins?: string[]
  /** 'fake' runs the scripted harness (tests, demos without a model). */
  harness?: 'dsh' | 'fake'
  /** Fixed token (tests); random otherwise. */
  token?: string
  /** gh/git executor override for publishing (tests). */
  publishExec?: Exec
  /** HTTP client for API key verification (tests). */
  httpFetch?: typeof fetch
}

export interface RunningServer {
  url: string
  token: string
  port: number
  close(): Promise<void>
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const { config } = opts
  const token = opts.token ?? randomBytes(24).toString('base64url')
  const store = new JobStore(config.jobsRoot)
  // Jobs a previous server left running (killed, desktop window closed) would stay stuck forever.
  const interrupted = await store.recoverInterrupted()
  if (interrupted.length > 0) process.stderr.write(`Marked ${interrupted.length} interrupted job(s) as failed or back in review: ${interrupted.join(', ')}\n`)
  // Jobs an earlier version marked published for a GUI export that kept nothing.
  await store.settleStatuses()
  const repos = new RepoCache({ reposRoot: config.reposRoot, git: config.binaries.git, gh: config.binaries.gh })
  const hub = new EventHub(store)
  const runner: JobRunner = opts.harness === 'fake' ? runFakeJob : runJob
  const runs = new RunManager({ config, store, hub, runner })
  const publisher = new PublishService({ config, store, repos, hub, ...(opts.publishExec ? { exec: opts.publishExec } : {}) })

  const allowedHosts = new Set<string>()
  const allowedOrigins = new Set<string>(opts.devOrigins ?? [])
  const deps = { config, store, repos, hub, runs, publisher, token, allowedHosts, allowedOrigins, webDist: opts.webDist, httpFetch: opts.httpFetch }
  const app = createApp(deps)

  const server = await new Promise<Server>((resolvePromise) => {
    const s = serve({ fetch: app.fetch, port: opts.port ?? 0, hostname: '127.0.0.1' }, () => resolvePromise(s as Server))
  })
  const port = (server.address() as AddressInfo).port
  for (const host of ['127.0.0.1', 'localhost']) {
    allowedHosts.add(`${host}:${port}`)
    allowedOrigins.add(`http://${host}:${port}`)
  }

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    const m = /^\/api\/jobs\/([0-9A-HJKMNP-TV-Z]{26})\/events$/.exec(url.pathname)
    const verdict = checkRequest(deps, { host: req.headers.host, origin: req.headers.origin, authorization: req.headers.authorization }, url.searchParams.get('token'))
    if (!m || verdict !== 'ok') {
      socket.write(`HTTP/1.1 ${verdict === 'token' ? '401 Unauthorized' : m ? '403 Forbidden' : '404 Not Found'}\r\n\r\n`)
      socket.destroy()
      return
    }
    const jobId = m[1]!
    const since = Number(url.searchParams.get('since') ?? 0) || 0
    wss.handleUpgrade(req, socket, head, (ws) => {
      let unsubscribe: (() => void) | undefined
      let closed = false
      ws.on('close', () => {
        closed = true
        unsubscribe?.()
      })
      hub
        .subscribe(jobId, since, (event) => {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event))
        })
        .then(
          (u) => {
            if (closed) u()
            else unsubscribe = u
          },
          // A job directory that cannot be read: close the socket instead of crashing the server.
          () => ws.close(1011, 'event stream unavailable'),
        )
    })
  })

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    port,
    async close() {
      for (const client of wss.clients) client.terminate()
      wss.close()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}
