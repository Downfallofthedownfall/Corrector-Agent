/**
 * pnpm-workspace.yaml overrides zod for the whole workspace, so the hoisted server deploy
 * carries one copy instead of one per dsh package. An override wins silently over whatever
 * a package pins, so it has to follow DeepSeek Harness: this fails when a dsh upgrade (or
 * one of our own packages) asks for a zod other than the override.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

type Dependencies = Record<string, string> | undefined
interface Manifest {
  name: string
  version: string
  dependencies?: Dependencies
  devDependencies?: Dependencies
  optionalDependencies?: Dependencies
  peerDependencies?: Dependencies
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const readManifest = (file: string): Manifest => JSON.parse(readFileSync(file, 'utf8')) as Manifest
const workspaceManifests = ['apps', 'packages']
  .flatMap((group) => readdirSync(join(root, group)).map((name) => join(root, group, name, 'package.json')))
  .filter((file) => existsSync(file))
const override = (parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')) as { overrides?: Record<string, string> })
  .overrides?.zod

/** The installed package.json of `name` as the package with manifest `from` resolves it, if installed. */
function locate(name: string, from: string): string | undefined {
  const found = (createRequire(from).resolve.paths(name) ?? [])
    .map((dir) => join(dir, name, 'package.json'))
    .find((file) => existsSync(file))
  return found === undefined ? undefined : realpathSync(found)
}

describe('zod override', () => {
  it('is the zod of every workspace package', () => {
    expect(override).toMatch(/^\d+\.\d+\.\d+$/)
    for (const file of workspaceManifests) {
      const zod = readManifest(file).dependencies?.zod
      if (zod !== undefined) expect(zod, file).toBe(override)
    }
  })

  it('is the zod every installed DeepSeek Harness package asks for', () => {
    const askedFor = new Map<string, string[]>()
    const seen = new Set<string>()
    const queue: string[] = []
    const enqueue = (from: string, groups: Dependencies[]) => {
      for (const name of groups.flatMap((group) => Object.keys(group ?? {}))) {
        if (!name.startsWith('@deepseek-ai/')) continue
        const file = locate(name, from)
        if (file !== undefined && !seen.has(file)) {
          seen.add(file)
          queue.push(file)
        }
      }
    }
    for (const file of workspaceManifests) {
      const m = readManifest(file)
      enqueue(file, [m.dependencies, m.devDependencies, m.optionalDependencies, m.peerDependencies])
    }
    // The array iterator sees entries pushed while it runs, so this walks the whole graph.
    for (const file of queue) {
      const m = readManifest(file)
      const zod = m.dependencies?.zod ?? m.optionalDependencies?.zod ?? m.peerDependencies?.zod
      if (zod !== undefined) askedFor.set(zod, [...(askedFor.get(zod) ?? []), `${m.name}@${m.version}`])
      enqueue(file, [m.dependencies, m.optionalDependencies, m.peerDependencies])
    }
    expect(askedFor.size, 'no dsh package declares zod any more: is the override still needed?').toBeGreaterThan(0)
    expect([...askedFor.keys()], JSON.stringify(Object.fromEntries(askedFor), null, 2)).toEqual([override])
  })
})
