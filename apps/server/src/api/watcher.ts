/**
 * Watches a running job's directory and turns file changes into GUI events.
 * The job directory is the single source of truth (docs/07): events are
 * derived from files, never parsed from model output.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AssessmentSchema,
  type Assessment,
  type Finding,
  FindingSchema,
  JobSchema,
  type ServerEventBody,
  type StageState,
  StructureSchema,
} from '@corrector/core'

type Emit = (event: ServerEventBody) => void

async function foldJsonl<T extends { id: string }>(file: string, parse: (v: unknown) => T): Promise<Map<string, T>> {
  const map = new Map<string, T>()
  if (!existsSync(file)) return map
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    if (!line.trim()) continue
    try {
      const item = parse(JSON.parse(line))
      map.set(item.id, item)
    } catch {
      // A partially written line: picked up on the next poll.
    }
  }
  return map
}

export class JobWatcher {
  private timer: NodeJS.Timeout | undefined
  private findings = new Map<string, string>()
  private assessments = new Set<string>()
  private structureMtime = 0
  private stages = ''
  private pages = new Set<string>()
  private polling: Promise<void> | undefined
  private readonly dir: string
  private readonly jobId: string
  private readonly emit: Emit

  constructor(dir: string, jobId: string, emit: Emit) {
    this.dir = dir
    this.jobId = jobId
    this.emit = emit
  }

  /** Start polling; the first poll only records the current state. */
  async start(intervalMs = 500): Promise<void> {
    await this.poll(true)
    this.timer = setInterval(() => void this.poll(false), intervalMs)
  }

  /** Stop and flush the last changes. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    await this.polling
    await this.poll(false)
  }

  poll(silent: boolean): Promise<void> {
    if (this.polling) return this.polling
    this.polling = this.scan(silent).finally(() => {
      this.polling = undefined
    })
    return this.polling
  }

  private async scan(silent: boolean): Promise<void> {
    const emit: Emit = silent ? () => undefined : this.emit

    const findings = await foldJsonl<Finding>(join(this.dir, 'findings.jsonl'), (v) => FindingSchema.parse(v))
    for (const [id, f] of findings) {
      const json = JSON.stringify(f)
      const before = this.findings.get(id)
      if (before === undefined) emit({ type: 'finding.added', finding: f })
      else if (before !== json) emit({ type: 'finding.updated', finding: f })
      this.findings.set(id, json)
    }

    const assessments = await foldJsonl<Assessment>(join(this.dir, 'assessments.jsonl'), (v) => AssessmentSchema.parse(v))
    for (const [id, a] of assessments) {
      if (!this.assessments.has(id)) emit({ type: 'assessment.added', assessment: a })
      this.assessments.add(id)
    }

    const structureFile = join(this.dir, 'structure.json')
    if (existsSync(structureFile)) {
      const mtime = (await stat(structureFile)).mtimeMs
      if (mtime !== this.structureMtime) {
        this.structureMtime = mtime
        try {
          emit({ type: 'structure.updated', structure: StructureSchema.parse(JSON.parse(await readFile(structureFile, 'utf8'))) })
        } catch {
          this.structureMtime = 0
        }
      }
    }

    try {
      const job = JobSchema.parse(JSON.parse(await readFile(join(this.dir, 'job.json'), 'utf8')))
      const previous = this.stages ? (JSON.parse(this.stages) as StageState[]) : []
      for (const stage of job.stages) {
        const old = previous.find((s) => s.id === stage.id)
        if (!old || JSON.stringify(old) !== JSON.stringify(stage)) {
          if (old || stage.status !== 'pending') emit({ type: 'stage', stage })
        }
      }
      this.stages = JSON.stringify(job.stages)
    } catch {
      // job.json is being rewritten.
    }

    const pagesRoot = join(this.dir, 'pages')
    if (existsSync(pagesRoot)) {
      for (const role of await readdir(pagesRoot)) {
        const roleDir = join(pagesRoot, role)
        if (!(await stat(roleDir)).isDirectory()) continue
        for (const name of await readdir(roleDir)) {
          const m = /^p-(\d{3})\.png$/.exec(name)
          if (!m) continue
          const key = `${role}/${name}`
          if (this.pages.has(key)) continue
          this.pages.add(key)
          const page = Number(m[1])
          emit({ type: 'page.rendered', role, page, url: `/api/jobs/${this.jobId}/pages/${role}/${page}.png` })
        }
      }
    }
  }
}
