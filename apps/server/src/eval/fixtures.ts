/** Fixture definitions for `pnpm eval`: synthetic ones in the repo, private ones via fixtures.local.yaml. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type JobInputDraft, LangSchema } from '@corrector/core'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

export const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))

export const SyntheticSchema = z
  .object({
    id: z.string(),
    /** A single submission file … */
    submission: z.string().optional(),
    /** … or a submission directory (e.g. a programming project). */
    submissionDir: z.string().optional(),
    assignment: z.string(),
    priorReviewFile: z.string().optional(),
    domainPack: z.string().optional(),
    course: z.string().optional(),
    reportLang: LangSchema,
    summaryLang: LangSchema,
  })
  .refine((f) => Boolean(f.submission) !== Boolean(f.submissionDir), { message: 'give exactly one of submission or submissionDir' })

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

export interface Fixture {
  id: string
  dir?: string
  input: JobInputDraft
  courseFile?: string
  /** Reads expected.yaml (after intake, so private ones can come from the worktree). */
  expected: (worktree: string) => unknown
}

export function syntheticFixtures(root = join(repoRoot, 'fixtures', 'synthetic')): Fixture[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, 'fixture.yaml')))
    .map((d) => {
      const dir = join(root, d.name)
      const f = SyntheticSchema.parse(parseYaml(readFileSync(join(dir, 'fixture.yaml'), 'utf8')))
      return {
        id: f.id,
        dir,
        ...(f.course ? { courseFile: join(dir, f.course) } : {}),
        input: {
          repo: { kind: 'local', path: dir },
          submission: f.submissionDir ? { dir: f.submissionDir } : { path: f.submission! },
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

export function localFixtures(file = join(repoRoot, 'fixtures.local.yaml')): Fixture[] {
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
