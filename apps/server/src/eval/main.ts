/**
 * Regression evaluation (docs/09): `pnpm eval [--fixture id] [--model id] [--provider p] [--out file]`.
 * Runs each fixture through the real pipeline (dsh + model; needs an API key)
 * and prints a Markdown comparison table. Synthetic fixtures come from
 * fixtures/synthetic/*; private ones from fixtures.local.yaml (never committed).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { type Report, ReportSchema, VerificationSchema } from '@corrector/core'
import { CourseProfileSchema } from '@corrector/domain-packs'
import { parse as parseYaml, stringify } from 'yaml'
import { z } from 'zod'
import { loadConfig } from '../config.ts'
import { runJob } from '../harness/driver.ts'
import { intake } from '../intake.ts'
import { JobStore } from '../jobs/store.ts'
import { RepoCache } from '../repos/cache.ts'
import { localFixtures, syntheticFixtures } from './fixtures.ts'
import { ExpectedSchema, meetsTargets, type Score, scoreReport, scoreTable } from './score.ts'

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      fixture: { type: 'string', multiple: true },
      model: { type: 'string' },
      provider: { type: 'string' },
      out: { type: 'string' },
      // Overrides for this eval only (the user's config.yaml is not changed).
      'no-vision': { type: 'boolean' },
      ocr: { type: 'string' },
    },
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
  // The API key entered in the GUI.
  config.secretsFile = user.secretsFile
  if (values.model) config.model.id = values.model
  if (values.provider) config.model.provider = values.provider
  if (values['no-vision']) config.model.vision = false
  if (values.ocr) config.ocr.adapter = z.enum(['none', 'command', 'deepseek']).parse(values.ocr)
  process.stderr.write(`model ${config.model.provider}/${config.model.id}, vision ${config.model.vision}, ocr ${config.ocr.adapter}\n`)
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
        if (e.type === 'tool.call') process.stderr.write(`→ ${e.name} ${e.argsPreview.slice(0, 100)}\n`)
        if (e.type === 'tool.result' && !e.ok) process.stderr.write(`  ✗ ${e.preview.slice(0, 300)}\n`)
        if (e.type === 'error') process.stderr.write(`[error] ${e.code}: ${e.message}\n`)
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
