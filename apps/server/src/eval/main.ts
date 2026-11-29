/**
 * Regression evaluation (docs/09): `pnpm eval [--fixture id] [--model id] [--provider p] [--out file]`.
 * Runs each fixture through the real pipeline (dsh + model; needs an API key)
 * and prints a Markdown comparison table. Synthetic fixtures come from
 * fixtures/synthetic/*; private ones from fixtures.local.yaml (never committed).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { type JobInputDraft, LangSchema, type Report, ReportSchema, VerificationSchema } from '@corrector/core'
import { CourseProfileSchema } from '@corrector/domain-packs'
import { parse as parseYaml, stringify } from 'yaml'
import { z } from 'zod'
import { loadConfig } from '../config.ts'
import { runJob } from '../harness/driver.ts'
import { intake } from '../intake.ts'
import { JobStore } from '../jobs/store.ts'
import { RepoCache } from '../repos/cache.ts'
import { ExpectedSchema, meetsTargets, type Score, scoreReport, scoreTable } from './score.ts'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))

const SyntheticSchema = z.object({
  id: z.string(),
  submission: z.string(),
  assignment: z.string(),
  priorReviewFile: z.string().optional(),
  domainPack: z.string().optional(),
  course: z.string().optional(),
  reportLang: LangSchema,
  summaryLang: LangSchema,
})

const LocalSchema = z.object({
  fixtures: z.array(
    z.object({
      id: z.string(),
      repo: z.string(),
      ref: z.string().optional(),
      submission: z.string(),
      assignment: z.string(),
      priorReview: z.object({ issue: z.number() }).optional(),
      domainPack: z.string().optional(),
      reportLang: LangSchema.default('de'),
      summaryLang: LangSchema.default('zh'),
      expected: z.object({ mustFind: z.string() }),
    }),
  ),
})

interface Fixture {
  id: string
  input: JobInputDraft
  courseFile?: string
  /** Reads expected.yaml (after intake, so private ones can come from the worktree). */
  expected: (worktree: string) => unknown
}

function syntheticFixtures(): Fixture[] {
  const root = join(repoRoot, 'fixtures', 'synthetic')
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, 'fixture.yaml')))
    .map((d) => {
      const dir = join(root, d.name)
      const f = SyntheticSchema.parse(parseYaml(readFileSync(join(dir, 'fixture.yaml'), 'utf8')))
      return {
        id: f.id,
        ...(f.course ? { courseFile: join(dir, f.course) } : {}),
        input: {
          repo: { kind: 'local', path: dir },
          submission: { path: f.submission },
          assignment: { path: f.assignment },
          ...(f.priorReviewFile ? { priorReview: { kind: 'text', body: readFileSync(join(dir, f.priorReviewFile), 'utf8') } } : {}),
          ...(f.domainPack ? { domainPack: f.domainPack } : {}),
          reportLang: f.reportLang,
          summaryLang: f.summaryLang,
          feedback: { mode: 'gui' },
          options: { minConfidenceToPublish: 'low' },
        },
        expected: () => parseYaml(readFileSync(join(dir, 'expected.yaml'), 'utf8')),
      }
    })
}

function localFixtures(): Fixture[] {
  const file = join(repoRoot, 'fixtures.local.yaml')
  if (!existsSync(file)) return []
  return LocalSchema.parse(parseYaml(readFileSync(file, 'utf8'))).fixtures.map((f) => {
    const [owner, repo] = f.repo.split('/') as [string, string]
    return {
      id: f.id,
      input: {
        repo: { kind: 'github', owner, repo, ...(f.ref ? { ref: f.ref } : {}) },
        submission: { path: f.submission },
        assignment: { path: f.assignment },
        ...(f.priorReview ? { priorReview: { kind: 'issue', number: f.priorReview.issue } } : {}),
        ...(f.domainPack ? { domainPack: f.domainPack } : {}),
        reportLang: f.reportLang,
        summaryLang: f.summaryLang,
        feedback: { mode: 'gui' },
        options: { minConfidenceToPublish: 'low' },
      },
      expected: (worktree) => parseYaml(readFileSync(join(worktree, f.expected.mustFind), 'utf8')),
    }
  })
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { fixture: { type: 'string', multiple: true }, model: { type: 'string' }, provider: { type: 'string' }, out: { type: 'string' } },
  })
  const fixtures = [...syntheticFixtures(), ...localFixtures()].filter((f) => !values.fixture || values.fixture.includes(f.id))
  if (fixtures.length === 0) {
    process.stderr.write('no fixtures found\n')
    return 1
  }
  // Separate home for eval jobs; the user's config, model and dsh home are reused.
  const user = await loadConfig()
  const home = mkdtempSync(join(tmpdir(), 'corrector-eval-'))
  if (existsSync(join(user.home, 'config.yaml'))) copyFileSync(join(user.home, 'config.yaml'), join(home, 'config.yaml'))
  const config = await loadConfig(home)
  config.dshHome = user.dshHome
  config.domainPacksDir = user.domainPacksDir
  if (values.model) config.model.id = values.model
  if (values.provider) config.model.provider = values.provider
  mkdirSync(config.coursesDir, { recursive: true })

  const store = new JobStore(config.jobsRoot)
  const repos = new RepoCache({ reposRoot: config.reposRoot, git: config.binaries.git, gh: config.binaries.gh })
  const rows: { model: string; score: Score; durationMs: number }[] = []
  for (const fixture of fixtures) {
    process.stderr.write(`\n=== ${fixture.id} (${config.model.provider}/${config.model.id})\n`)
    let input = fixture.input
    if (fixture.courseFile) {
      const course = CourseProfileSchema.parse(parseYaml(readFileSync(fixture.courseFile, 'utf8')))
      writeFileSync(join(config.coursesDir, `${course.id}.yaml`), stringify(course))
      input = { ...input, course: course.id }
    }
    const started = Date.now()
    const job = await intake({ config, store, repos }, input)
    const result = await runJob({ config, store }, job.id, {
      onEvent: (e) => {
        if (e.type === 'tool.call') process.stderr.write(`→ ${e.name}\n`)
      },
      // Unattended: shell commands and network access are refused.
      onApproval: async () => 'rejected',
    })
    const durationMs = Date.now() - started
    const dir = store.dir(job.id)
    if (!result.finished || !existsSync(join(dir, 'report.json'))) {
      process.stderr.write(`✗ ${fixture.id}: no report (${dir})\n`)
      continue
    }
    const report: Report = ReportSchema.parse(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')))
    const vdir = join(dir, 'verification')
    const verifications = existsSync(vdir)
      ? readdirSync(vdir).filter((n) => n.endsWith('.json')).map((n) => VerificationSchema.parse(JSON.parse(readFileSync(join(vdir, n), 'utf8'))))
      : []
    const score = scoreReport(report, ExpectedSchema.parse(fixture.expected(job.snapshot.worktreePath)), verifications)
    rows.push({ model: `${config.model.provider}/${config.model.id}`, score, durationMs })
    const targets = meetsTargets(score)
    process.stderr.write(`targets: ${JSON.stringify(targets)} · job dir ${dir}\n`)
    for (const m of score.mustFind.filter((x) => !x.matched)) process.stderr.write(`  missed: ${m.id}\n`)
    for (const u of score.unmatchedErrors) process.stderr.write(`  review manually (possible false positive): ${u.id} ${u.taskId ?? ''} ${u.title}\n`)
  }
  const table = scoreTable(rows)
  process.stdout.write(`${table}\n`)
  if (values.out) writeFileSync(values.out, `${table}\n`)
  return 0
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
    process.exitCode = 1
  },
)
