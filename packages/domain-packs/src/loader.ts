import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { CourseProfileSchema, DomainPackManifestSchema, type CourseProfile, type DomainPack } from './schema.ts'

/** Built-in packs ship next to `src/` and `dist/`. */
export function builtinPacksDir(): string {
  return fileURLToPath(new URL('../packs/', import.meta.url))
}

export class DomainPackError extends Error {
  readonly code: string
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DomainPackError'
    this.code = code
  }
}

const ID = /^[a-z0-9][a-z0-9-]*$/

async function readOptional(path: string): Promise<string | undefined> {
  return existsSync(path) ? readFile(path, 'utf8') : undefined
}

export async function loadPackFromDir(dir: string, builtin: boolean): Promise<DomainPack> {
  const manifestPath = join(dir, 'pack.yaml')
  let raw: unknown
  try {
    raw = parseYaml(await readFile(manifestPath, 'utf8'))
  } catch (error) {
    throw new DomainPackError(`cannot read ${manifestPath}`, 'PACK_UNREADABLE', { cause: error })
  }
  const parsed = DomainPackManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new DomainPackError(`invalid ${manifestPath}: ${parsed.error.message}`, 'PACK_INVALID')
  }
  for (const check of parsed.data.formalChecks) {
    for (const pattern of check.patterns ?? []) {
      try {
        RegExp(pattern)
      } catch {
        throw new DomainPackError(`invalid regex '${pattern}' in ${manifestPath}`, 'PACK_INVALID')
      }
    }
  }
  return {
    manifest: parsed.data,
    checklist: (await readOptional(join(dir, 'checklist.md'))) ?? '',
    errors: await readOptional(join(dir, 'errors.md')),
    dir,
    builtin,
  }
}

export interface PackSearchOptions {
  /** User directory (e.g. ~/.corrector/domain-packs); user packs override built-ins with the same id. */
  userDir?: string | undefined
}

async function packDirs(base: string): Promise<string[]> {
  if (!existsSync(base)) return []
  const entries = await readdir(base, { withFileTypes: true })
  return entries.filter((e) => e.isDirectory() && ID.test(e.name)).map((e) => join(base, e.name))
}

export async function listDomainPacks(opts: PackSearchOptions = {}): Promise<DomainPack[]> {
  const byId = new Map<string, DomainPack>()
  for (const dir of await packDirs(builtinPacksDir())) {
    const pack = await loadPackFromDir(dir, true)
    byId.set(pack.manifest.id, pack)
  }
  if (opts.userDir) {
    for (const dir of await packDirs(opts.userDir)) {
      const pack = await loadPackFromDir(dir, false)
      byId.set(pack.manifest.id, pack)
    }
  }
  return [...byId.values()].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id))
}

export async function loadDomainPack(id: string, opts: PackSearchOptions = {}): Promise<DomainPack> {
  if (!ID.test(id)) throw new DomainPackError(`invalid domain pack id '${id}'`, 'PACK_ID_INVALID')
  const candidates = [...(opts.userDir ? [{ dir: join(opts.userDir, id), builtin: false }] : []), {
    dir: join(builtinPacksDir(), id),
    builtin: true,
  }]
  for (const { dir, builtin } of candidates) {
    if (existsSync(join(dir, 'pack.yaml'))) {
      const pack = await loadPackFromDir(dir, builtin)
      if (pack.manifest.id !== id) {
        throw new DomainPackError(`pack in ${dir} declares id '${pack.manifest.id}', expected '${id}'`, 'PACK_INVALID')
      }
      return pack
    }
  }
  throw new DomainPackError(`domain pack '${id}' not found`, 'PACK_NOT_FOUND')
}

export interface DetectionScore {
  id: string
  score: number
}

/**
 * Score packs by file type and keyword hits (case-insensitive, whole words).
 * Highest score wins; the user can always override.
 */
export function detectDomainPack(
  packs: readonly DomainPack[],
  sample: { text: string; fileType?: string | undefined },
): DetectionScore[] {
  const text = sample.text.toLowerCase()
  const fileType = sample.fileType?.toLowerCase().replace(/^\./, '')
  return packs
    .map((pack) => {
      let score = 0
      if (fileType && pack.manifest.detect.fileTypes.includes(fileType)) score += 1
      for (const keyword of pack.manifest.detect.keywords) {
        const escaped = keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const hits = text.match(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu'))?.length ?? 0
        score += Math.min(hits, 5) * 2
      }
      return { id: pack.manifest.id, score }
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

/** Course profiles live outside the repository: `<coursesDir>/<id>.yaml`. */
export async function loadCourseProfile(id: string, coursesDir: string): Promise<CourseProfile> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new DomainPackError(`invalid course profile id '${id}'`, 'COURSE_ID_INVALID')
  }
  const path = join(coursesDir, `${id}.yaml`)
  if (!existsSync(path)) throw new DomainPackError(`course profile '${id}' not found in ${coursesDir}`, 'COURSE_NOT_FOUND')
  const parsed = CourseProfileSchema.safeParse(parseYaml(await readFile(path, 'utf8')))
  if (!parsed.success) throw new DomainPackError(`invalid ${path}: ${parsed.error.message}`, 'COURSE_INVALID')
  if (parsed.data.id !== id) throw new DomainPackError(`${path} declares id '${parsed.data.id}'`, 'COURSE_INVALID')
  return parsed.data
}
