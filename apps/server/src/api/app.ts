/**
 * REST API of the BFF (docs/07). Loopback only; every /api request needs the
 * per-start session token, a loopback Host header and (when sent) an allowed
 * Origin — against cross-site calls and DNS rebinding from other web pages.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import {
  EXPORT_ID,
  FeedbackTargetSchema,
  type JobInputDraft,
  JobInputSchema,
  type Report,
  ReportSchema,
  type RepoRef,
  RepoRefSchema,
  RUNNABLE_STATUSES,
  VerificationSchema,
} from '@corrector/core'
import { listDomainPacks } from '@corrector/domain-packs'
import { PublishError } from '@corrector/feedback'
import { runChecked } from '@corrector/runner'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { parse as parseYaml, stringify as toYaml } from 'yaml'
import { z, ZodError } from 'zod'
import { cacheUsage, CacheError, clearCache } from '../cache.ts'
import { loadConfig, type ServerConfig, ServerConfigSchema } from '../config.ts'
import { checkHealth } from '../health.ts'
import { intake, IntakeError, intakeUpload, resolveAssignment, type UploadPayload } from '../intake.ts'
import type { JobStore } from '../jobs/store.ts'
import { RepoAccessError, type RepoCache } from '../repos/cache.ts'
import { ApiKeySchema, SecretStore, verifyDeepseekKey } from '../secrets.ts'
import type { EventHub } from './events.ts'
import type { PublishService } from './publish.ts'
import type { RunManager } from './runs.ts'

export interface AppDeps {
  config: ServerConfig
  store: JobStore
  repos: RepoCache
  hub: EventHub
  runs: RunManager
  publisher: PublishService
  token: string
  /** Accepted Host header values, e.g. 127.0.0.1:4317. */
  allowedHosts: Set<string>
  /** Accepted Origin header values (the GUI itself, plus the Vite dev server). */
  allowedOrigins: Set<string>
  /** Built GUI to serve at / (apps/web/dist). */
  webDist?: string | undefined
  /** HTTP client for key verification (tests inject a fake). */
  httpFetch?: typeof fetch | undefined
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
}

const STATUS: Partial<Record<string, 400 | 403 | 404 | 409 | 412 | 502>> = {
  PLAN_MISMATCH: 409,
  BRANCH_EXISTS: 409,
  GH_AUTH: 412,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  NOT_GITHUB: 400,
  UNSAFE_BRANCH: 400,
  NOTHING_TO_REVERT: 400,
  STEP_FAILED: 502,
  INVALID_OUTPUT: 502,
}

/** Host / Origin / token checks shared by HTTP and WebSocket. */
export function checkRequest(
  deps: Pick<AppDeps, 'token' | 'allowedHosts' | 'allowedOrigins'>,
  headers: { host?: string | null | undefined; origin?: string | null | undefined; authorization?: string | null | undefined },
  queryToken?: string | null,
): 'ok' | 'host' | 'origin' | 'token' {
  if (!headers.host || !deps.allowedHosts.has(headers.host.toLowerCase())) return 'host'
  if (headers.origin && !deps.allowedOrigins.has(headers.origin)) return 'origin'
  const bearer = headers.authorization?.startsWith('Bearer ') ? headers.authorization.slice(7) : undefined
  if (bearer !== deps.token && queryToken !== deps.token) return 'token'
  return 'ok'
}

function errorResponse(c: Context, error: unknown) {
  if (error instanceof PublishError) {
    return c.json({ error: { code: error.code, message: error.message, records: error.records } }, STATUS[error.code] ?? 400)
  }
  if (error instanceof IntakeError) return c.json({ error: { code: error.code, message: error.message } }, 400)
  if (error instanceof RepoAccessError) return c.json({ error: { code: error.code, message: error.message } }, error.code === 'INVALID_INPUT' ? 400 : 502)
  if (error instanceof ZodError) {
    return c.json({ error: { code: 'INVALID_INPUT', message: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } }, 400)
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/not found/i.test(message)) return c.json({ error: { code: 'NOT_FOUND', message } }, 404)
  if (/invalid job id/i.test(message)) return c.json({ error: { code: 'INVALID_INPUT', message } }, 400)
  return c.json({ error: { code: 'INTERNAL', message } }, 500)
}

/** Data directories that GET /api/config returns resolved (absolute). */
const DATA_DIRS = ['dshHome', 'jobsRoot', 'reposRoot', 'domainPacksDir', 'coursesDir'] as const

const RepoParams = z.object({ owner: z.string().regex(/^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/), repo: z.string().regex(/^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/) })

/** One request may carry a whole programming submission; keep its files in memory bounded. */
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024
const uploadLimit = bodyLimit({
  maxSize: MAX_UPLOAD_BYTES,
  onError: (c) =>
    c.json({ error: { code: 'UPLOAD_TOO_LARGE', message: `uploads are limited to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB per job` } }, 413),
})

export function createApp(deps: AppDeps): Hono {
  const { store, repos, runs, publisher } = deps
  const app = new Hono()

  app.onError((error, c) => errorResponse(c, error))

  const guard: MiddlewareHandler = async (c, next) => {
    const result = checkRequest(
      deps,
      { host: c.req.header('host'), origin: c.req.header('origin'), authorization: c.req.header('authorization') },
      // Only images may carry the token in the query (an <img> cannot send headers).
      c.req.method === 'GET' && /\/pages\/[^/]+\/\d+\.png$/.test(c.req.path) ? c.req.query('token') : null,
    )
    if (result === 'host') return c.json({ error: { code: 'FORBIDDEN', message: 'unexpected Host header' } }, 403)
    if (result === 'origin') return c.json({ error: { code: 'FORBIDDEN', message: 'origin not allowed' } }, 403)
    if (result === 'token') return c.json({ error: { code: 'UNAUTHORIZED', message: 'missing or wrong session token' } }, 401)
    const origin = c.req.header('origin')
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin)
      c.header('Vary', 'Origin')
    }
    await next()
  }

  // CORS preflight for the Vite dev server (no token on preflight requests).
  app.options('/api/*', (c) => {
    const origin = c.req.header('origin')
    if (!origin || !deps.allowedOrigins.has(origin) || !deps.allowedHosts.has((c.req.header('host') ?? '').toLowerCase())) {
      return c.body(null, 403)
    }
    c.header('Access-Control-Allow-Origin', origin)
    c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE')
    return c.body(null, 204)
  })
  app.use('/api/*', guard)

  // ---- environment ------------------------------------------------------------
  app.get('/api/health', async (c) => c.json({ tools: await checkHealth(deps.config), model: deps.config.model }))

  app.get('/api/config', (c) => {
    const { home: _h, ...rest } = deps.config
    return c.json(rest)
  })

  app.put('/api/config', async (c) => {
    const parsed = ServerConfigSchema.parse(await c.req.json())
    const file = join(deps.config.home, 'config.yaml')
    // GET returns the data directories resolved to absolute paths; writing those back would pin
    // them in config.yaml (a moved Corrector home or portable folder would keep using the old
    // place). An unchanged directory keeps what the file had, or stays unset.
    const raw = (existsSync(file) ? (parseYaml(await readFile(file, 'utf8')) ?? {}) : {}) as Record<string, unknown>
    const written: Record<string, unknown> = { ...parsed }
    for (const key of DATA_DIRS) {
      if (written[key] === undefined || resolve(String(written[key])) !== resolve(deps.config[key])) continue
      if (typeof raw[key] === 'string') written[key] = raw[key]
      else delete written[key]
    }
    await writeFile(file, toYaml(written), 'utf8')
    Object.assign(deps.config, await loadConfig(deps.config.home))
    const { home: _h, ...rest } = deps.config
    return c.json(rest)
  })

  // ---- API key (write-only: the key itself is never returned) -------------------
  const secrets = () => new SecretStore(deps.config.secretsFile)

  app.get('/api/secrets', async (c) => c.json({ deepseek: await secrets().status() }))

  app.put('/api/secrets/deepseek', async (c) => {
    const body = z.object({ apiKey: ApiKeySchema, verify: z.boolean().default(true) }).parse(await c.req.json())
    let verification: Awaited<ReturnType<typeof verifyDeepseekKey>> | null = null
    if (body.verify) {
      verification = await verifyDeepseekKey(body.apiKey, deps.config.ocr.deepseek.baseUrl, deps.httpFetch)
      // A key DeepSeek rejects is not stored; network problems do not block saving.
      if (!verification.ok && verification.status === 401) {
        return c.json({ error: { code: 'KEY_REJECTED', message: verification.message ?? 'the key was rejected' }, verification }, 400)
      }
    }
    await secrets().setDeepseekKey(body.apiKey)
    return c.json({ deepseek: await secrets().status(), verification })
  })

  app.delete('/api/secrets/deepseek', async (c) => {
    await secrets().clearDeepseekKey()
    return c.json({ deepseek: await secrets().status() })
  })

  app.get('/api/domain-packs', async (c) => {
    const packs = await listDomainPacks({ userDir: deps.config.domainPacksDir })
    return c.json(packs.map((p) => ({ id: p.manifest.id, name: p.manifest.name, builtin: p.builtin, verification: p.manifest.verification })))
  })

  // ---- disposable local copies ---------------------------------------------------
  app.get('/api/cache', async (c) => c.json(await cacheUsage({ config: deps.config, store, repos })))

  app.post('/api/cache/clear', async (c) => {
    try {
      if (runs.hasActive()) {
        return c.json({ error: { code: 'JOBS_RUNNING', message: 'finish or cancel running jobs before clearing the cache' } }, 409)
      }
      return c.json(await clearCache({ config: deps.config, store, repos }))
    } catch (error) {
      if (error instanceof CacheError) return c.json({ error: { code: error.code, message: error.message } }, 409)
      throw error
    }
  })

  app.get('/api/courses', async (c) => {
    const dir = deps.config.coursesDir
    if (!existsSync(dir)) return c.json([])
    return c.json((await readdir(dir)).filter((n) => n.endsWith('.yaml')).map((n) => n.slice(0, -5)).sort())
  })

  // ---- repositories -------------------------------------------------------------
  const repoRef = (c: Context): RepoRef => {
    const { owner, repo } = RepoParams.parse(c.req.param())
    const ref = c.req.query('ref')
    return { kind: 'github', owner, repo, ...(ref ? { ref } : {}) }
  }

  app.get('/api/repos/:owner/:repo/tree', async (c) => {
    const resolved = await repos.resolve(repoRef(c))
    const entries = await repos.listTree(resolved.gitDir, resolved.commitSha, c.req.query('path') ?? '')
    return c.json({ commitSha: resolved.commitSha, entries })
  })

  app.post('/api/local-tree', async (c) => {
    const body = z.object({ path: z.string().min(1), dir: z.string().default('') }).parse(await c.req.json())
    const resolved = await repos.resolve({ kind: 'local', path: body.path })
    return c.json({ commitSha: resolved.commitSha, entries: await repos.listTree(resolved.gitDir, resolved.commitSha, body.dir) })
  })

  app.get('/api/repos/:owner/:repo/issues/:n', async (c) => {
    const { owner, repo } = RepoParams.parse(c.req.param())
    const n = z.coerce.number().int().positive().parse(c.req.param('n'))
    const [bin, ...pre] = deps.config.binaries.gh
    const r = await runChecked({
      argv: [bin!, ...pre, 'issue', 'view', String(n), '-R', `${owner}/${repo}`, '--json', 'number,title,state,url,body,comments'],
      timeoutMs: 60_000,
    })
    return c.json(JSON.parse(r.stdout))
  })

  app.post('/api/resolve-assignment', async (c) => {
    const body = z.object({ repo: RepoRefSchema, submission: z.string().min(1), course: z.string().min(1) }).parse(await c.req.json())
    const resolved = await repos.resolve(body.repo)
    return c.json(await resolveAssignment({ config: deps.config, store, repos }, { ...resolved, submissionPath: body.submission, course: body.course }))
  })

  // ---- jobs -------------------------------------------------------------------------
  app.get('/api/jobs', async (c) => c.json(await store.list()))

  app.post('/api/jobs', async (c) => {
    const input = JobInputSchema.parse(await c.req.json())
    const job = await intake({ config: deps.config, store, repos }, input)
    return c.json(job, 201)
  })

  // Local answer sheets and assignments: files travel with the job options in one
  // request, then the backend snapshots them like any other read-only input.
  app.post('/api/jobs/upload', uploadLimit, async (c) => {
    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      throw new IntakeError('could not read the uploaded form', 'UPLOAD_INVALID')
    }
    const rawInput = form.get('input')
    if (typeof rawInput !== 'string') throw new IntakeError('missing job input', 'INVALID_INPUT')
    let draft: unknown
    try {
      draft = JSON.parse(rawInput)
    } catch {
      throw new IntakeError('job input is not valid JSON', 'INVALID_INPUT')
    }
    const assignment = form.get('assignment')
    if (!(assignment instanceof File)) throw new IntakeError('no assignment file uploaded', 'UPLOAD_EMPTY')
    const submissionValues = form.getAll('submission')
    if (submissionValues.some((value) => !(value instanceof File))) {
      throw new IntakeError('every submission part must be a file', 'UPLOAD_INVALID')
    }
    const submission = submissionValues as File[]
    if (submission.length === 0) throw new IntakeError('no submission files uploaded', 'UPLOAD_EMPTY')
    const rawPaths = form.get('submissionPaths')
    let paths: unknown
    try {
      paths = typeof rawPaths === 'string' ? JSON.parse(rawPaths) : null
    } catch {
      throw new IntakeError('submissionPaths is not valid JSON', 'UPLOAD_INVALID')
    }
    if (!Array.isArray(paths) || paths.length !== submission.length || paths.some((path) => typeof path !== 'string')) {
      throw new IntakeError('submissionPaths must list one path for every submission file', 'UPLOAD_INVALID')
    }
    const payload: UploadPayload = {
      submission: submission.map((file, i) => ({ path: paths[i] as string, data: file })),
      assignment: { path: assignment.name, data: assignment },
    }
    const job = await intakeUpload({ config: deps.config, store, repos }, draft as JobInputDraft, payload)
    return c.json(job, 201)
  })

  app.get('/api/jobs/:id', async (c) => {
    const id = c.req.param('id')
    const job = await store.get(id)
    const dir = store.dir(id)
    const read = async (name: string) => (existsSync(join(dir, name)) ? JSON.parse(await readFile(join(dir, name), 'utf8')) : null)
    return c.json({ job, structure: await read('structure.json'), running: runs.isRunning(id) })
  })

  app.delete('/api/jobs/:id', async (c) => {
    const id = c.req.param('id')
    if (runs.isRunning(id)) return c.json({ error: { code: 'CONFLICT', message: 'cancel the run first' } }, 409)
    const job = await store.get(id)
    const removed = await removeJob(deps, job.id)
    return c.json(removed)
  })

  app.post('/api/jobs/:id/run', async (c) => {
    const id = c.req.param('id')
    const job = await store.get(id)
    if (!RUNNABLE_STATUSES.has(job.status)) {
      return c.json({ error: { code: 'CONFLICT', message: `job is ${job.status}` } }, 409)
    }
    runs.start(id)
    return c.json({ ok: true }, 202)
  })

  app.post('/api/jobs/:id/cancel', (c) => c.json({ ok: runs.cancel(c.req.param('id')) }))

  app.get('/api/jobs/:id/pages/:role/:file', async (c) => {
    const id = c.req.param('id')
    const role = z.string().regex(/^[\w-]+$/).parse(c.req.param('role'))
    const m = /^(\d{1,4})\.png$/.exec(c.req.param('file'))
    if (!m) return c.json({ error: { code: 'NOT_FOUND', message: 'no such page' } }, 404)
    const file = join(store.dir(id), 'pages', role, `p-${m[1]!.padStart(3, '0')}.png`)
    if (!existsSync(file)) return c.json({ error: { code: 'NOT_FOUND', message: 'page not rendered' } }, 404)
    return c.body(new Uint8Array(await readFile(file)), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' })
  })

  app.get('/api/jobs/:id/verifications/:vid', async (c) => {
    const vid = z.string().regex(/^v-\d+$/).parse(c.req.param('vid'))
    const file = join(store.dir(c.req.param('id')), 'verification', `${vid}.json`)
    if (!existsSync(file)) return c.json({ error: { code: 'NOT_FOUND', message: 'no such verification' } }, 404)
    return c.json(VerificationSchema.parse(JSON.parse(await readFile(file, 'utf8'))))
  })

  app.get('/api/jobs/:id/report', async (c) => {
    const id = c.req.param('id')
    const current = await store.reportFile(id)
    const report = await store.report(id)
    if (!report || !current) return c.json({ error: { code: 'NOT_FOUND', message: 'no report yet' } }, 404)
    return c.json({ report, edited: current.edited })
  })

  app.patch('/api/jobs/:id/report', async (c) => {
    const id = c.req.param('id')
    await store.get(id)
    const report: Report = ReportSchema.parse(await c.req.json())
    if (report.jobId !== id) return c.json({ error: { code: 'INVALID_INPUT', message: 'jobId mismatch' } }, 400)
    await writeFile(join(store.dir(id), 'report.edited.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    return c.json({ report, edited: true })
  })

  app.post('/api/jobs/:id/approvals/:requestId', async (c) => {
    const { outcome } = z.object({ outcome: z.enum(['allowed-once', 'rejected', 'cancelled']) }).parse(await c.req.json())
    const ok = runs.answer(c.req.param('id'), c.req.param('requestId'), 'approval', outcome)
    return ok ? c.json({ ok }) : c.json({ error: { code: 'NOT_FOUND', message: 'no such open approval' } }, 404)
  })

  app.post('/api/jobs/:id/questions/:requestId', async (c) => {
    const body = z
      .union([
        z.object({ cancelled: z.literal(true) }),
        z.object({ answers: z.array(z.object({ id: z.string(), selected: z.array(z.string()), custom: z.string().optional() })) }),
      ])
      .parse(await c.req.json())
    const ok = runs.answer(c.req.param('id'), c.req.param('requestId'), 'question', body)
    return ok ? c.json({ ok }) : c.json({ error: { code: 'NOT_FOUND', message: 'no such open question' } }, 404)
  })

  // ---- publishing -----------------------------------------------------------------
  // A run rewrites the report and the job status: nothing is planned or published meanwhile.
  const runConflict = (c: Context, id: string) =>
    runs.isRunning(id) ? c.json({ error: { code: 'CONFLICT', message: 'the job is running; wait for it to finish or cancel it' } }, 409) : null

  app.post('/api/jobs/:id/publish/plan', async (c) => {
    const id = c.req.param('id')
    return runConflict(c, id) ?? c.json(await publisher.plan(id, FeedbackTargetSchema.parse(await c.req.json())))
  })

  app.post('/api/jobs/:id/publish', async (c) => {
    const id = c.req.param('id')
    const { planHash } = z.object({ planHash: z.string().min(1) }).parse(await c.req.json())
    return runConflict(c, id) ?? c.json(await publisher.publish(id, planHash))
  })

  app.post('/api/jobs/:id/publish/:index/revert', async (c) => {
    const conflict = runConflict(c, c.req.param('id'))
    if (conflict) return conflict
    const index = z.coerce.number().int().min(0).parse(c.req.param('index'))
    const body = z.object({ planHash: z.string().optional() }).parse(await c.req.json().catch(() => ({})))
    if (!body.planHash) return c.json(await publisher.revertPlan(c.req.param('id'), index))
    return c.json(await publisher.revert(c.req.param('id'), index, body.planHash))
  })

  // GUI mode keeps the rendered report in the job directory: read it, or delete it.
  app.get('/api/jobs/:id/exports/:exportId', async (c) => {
    const exportId = z.string().regex(EXPORT_ID).parse(c.req.param('exportId'))
    const markdown = await store.readExport(c.req.param('id'), exportId)
    if (markdown === null) return c.json({ error: { code: 'NOT_FOUND', message: 'no such export' } }, 404)
    return c.json({ exportId, markdown })
  })

  app.delete('/api/jobs/:id/exports/:exportId', async (c) => {
    const id = c.req.param('id')
    const conflict = runConflict(c, id)
    if (conflict) return conflict
    const exportId = z.string().regex(EXPORT_ID).parse(c.req.param('exportId'))
    return c.json(await publisher.deleteExport(id, exportId))
  })

  app.all('/api/*', (c) => c.json({ error: { code: 'NOT_FOUND', message: 'no such endpoint' } }, 404))

  // ---- GUI ---------------------------------------------------------------------------
  if (deps.webDist && existsSync(deps.webDist)) {
    const root = resolve(deps.webDist)
    app.get('*', async (c) => {
      if (!deps.allowedHosts.has((c.req.header('host') ?? '').toLowerCase())) return c.text('unexpected Host header', 403)
      const rel = decodeURIComponent(c.req.path).replace(/^\/+/, '')
      const file = resolve(root, rel)
      if (rel && file.startsWith(root) && existsSync(file) && extname(file)) {
        return c.body(new Uint8Array(await readFile(file)), 200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
      }
      const html = (await readFile(join(root, 'index.html'), 'utf8')).replace(
        '</head>',
        `<meta name="corrector-token" content="${deps.token}"></head>`,
      )
      return c.html(html, 200, { 'Cache-Control': 'no-store' })
    })
  }
  return app
}

/** Delete a job: its directory, its worktree, and (best effort) its dsh session log. */
export async function removeJob(deps: Pick<AppDeps, 'config' | 'store' | 'repos' | 'hub'>, jobId: string): Promise<{ removed: string[]; manual: string[] }> {
  const job = await deps.store.get(jobId)
  const removed: string[] = []
  const manual: string[] = []
  const wt = job.snapshot.worktreePath
  // Uploaded inputs live in their own snapshot outside the job directory and are ours to delete.
  if (wt && job.snapshot.commitSha === 'upload') {
    await rm(wt, { recursive: true, force: true })
    removed.push(wt)
  }
  // A plain local directory is graded in place: never delete it.
  else if (wt && job.snapshot.commitSha !== 'local') {
    const ref = job.input.repo
    const gitDir = ref.kind === 'github' ? deps.repos.cloneDir(ref.owner, ref.repo) : ref.kind === 'local' ? resolve(ref.path) : undefined
    if (gitDir && existsSync(wt)) {
      await deps.repos.removeWorktree(gitDir, wt)
      removed.push(wt)
    }
  }
  if (job.dsh?.sessionId) {
    const sessions = join(deps.config.dshHome, 'sessions')
    const hit = existsSync(sessions) ? (await readdir(sessions)).filter((n) => n.includes(job.dsh!.sessionId)) : []
    for (const n of hit) {
      await rm(join(sessions, n), { recursive: true, force: true })
      removed.push(join(sessions, n))
    }
    if (hit.length === 0) manual.push(`dsh session ${job.dsh.sessionId} in ${deps.config.dshHome}`)
  }
  removed.push(deps.store.dir(jobId))
  await deps.store.remove(jobId)
  deps.hub.forget(jobId)
  return { removed, manual }
}
