import { CategorySchema, LangSchema } from '@corrector/core'
import { z } from 'zod'

const localized = z.object({ de: z.string(), zh: z.string(), en: z.string() }).partial().refine((v) => Object.keys(v).length > 0, {
  message: 'at least one language is required',
})

export const FormalCheckSpecSchema = z.object({
  id: z.string().min(1),
  /** Regex sources searched in extracted text (e.g. placeholders). */
  patterns: z.array(z.string()).optional(),
  description: z.string().optional(),
})
export type FormalCheckSpec = z.infer<typeof FormalCheckSpecSchema>

export const DomainPackManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: localized,
  detect: z
    .object({
      fileTypes: z.array(z.string()).default([]),
      keywords: z.array(z.string()).default([]),
    })
    .default({ fileTypes: [], keywords: [] }),
  reviewDimensions: z.array(CategorySchema).min(1),
  verification: z.object({
    /** Every numeric result must have a Verification. */
    numeric: z.boolean().default(false),
    symbolic: z.union([z.boolean(), z.literal('optional')]).default(false),
    units: z.boolean().default(false),
    tests: z.boolean().default(false),
  }),
  compute: z.object({ pythonPackages: z.array(z.string()).default([]) }).default({ pythonPackages: [] }),
  /** Domains the agent may reach (default: none). */
  network: z.array(z.string()).default([]),
  /** Whether corrector_compute may run submission code (programming only). */
  allowSubmissionCode: z.boolean().default(false),
  formalChecks: z.array(FormalCheckSpecSchema).default([]),
})
export type DomainPackManifest = z.infer<typeof DomainPackManifestSchema>

export interface DomainPack {
  manifest: DomainPackManifest
  /** Checklist for the model (Markdown, passed through verbatim). */
  checklist: string
  /** Catalogue of common errors (Markdown), optional. */
  errors?: string | undefined
  /** Directory the pack was loaded from. */
  dir: string
  builtin: boolean
}

export const CourseProfileSchema = z.object({
  id: z.string().min(1),
  domainPack: z.string().optional(),
  reportLang: LangSchema.optional(),
  summaryLang: LangSchema.optional(),
  header: z.object({ required: z.array(z.string()).default([]) }).default({ required: [] }),
  requiredItems: z
    .array(
      z.object({
        id: z.string().min(1),
        matchTask: z.object({ titleRegex: z.string() }).optional(),
        note: z.string().optional(),
      }),
    )
    .default([]),
  paths: z
    .object({
      submission: z.string(),
      assignment: z.string(),
      weekToSheet: z.record(z.string(), z.number().int()).optional(),
    })
    .optional(),
  dueDate: z.object({ fromAssignment: z.string() }).optional(),
})
export type CourseProfile = z.infer<typeof CourseProfileSchema>

/** Formal check ids the job must cover: pack checks plus course header and required items. */
export function requiredFormalCheckIds(pack: DomainPackManifest | undefined, course: CourseProfile | undefined): string[] {
  const ids = new Set<string>()
  for (const check of pack?.formalChecks ?? []) ids.add(check.id)
  if (course && course.header.required.length > 0) ids.add('header')
  for (const item of course?.requiredItems ?? []) ids.add(`required-item:${item.id}`)
  return [...ids]
}
