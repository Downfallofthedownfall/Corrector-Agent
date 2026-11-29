import type { Job, PublishPlan, PublishRecord, Report, Structure, Verification } from '@corrector/core'

export type { Job, PublishPlan, PublishRecord, Report, Structure, Verification }

export interface JobDetail {
  job: Job
  structure: Structure | null
  running: boolean
}

export interface ReportResponse {
  report: Report
  edited: boolean
}

export interface ToolHealth {
  name: string
  ok: boolean
  version: string | null
  hint?: string
  optional?: boolean
}

export interface HealthResponse {
  tools: ToolHealth[]
  model: { provider: string; id: string; vision: boolean }
}

export interface PackInfo {
  id: string
  name: Partial<Record<'de' | 'zh' | 'en', string>>
  builtin: boolean
}

export interface TreeEntry {
  name: string
  path: string
  type: 'file' | 'dir'
}

export interface TreeResponse {
  commitSha: string
  entries: TreeEntry[]
}

export interface AssignmentResolution {
  vars: Record<string, string>
  candidates: { path: string; reasons: string[] }[]
  needsConfirmation: boolean
  problems: string[]
}

export interface IssuePreview {
  number: number
  title: string
  state: string
  url: string
  body: string
  comments: { author?: { login: string }; body: string }[]
}
