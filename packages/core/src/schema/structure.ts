import { z } from 'zod'
import { LocationSchema } from './base.ts'

export const TaskKindSchema = z.enum(['task', 'formal', 'bonus', 'ungraded'])
export type TaskKind = z.infer<typeof TaskKindSchema>

export interface TaskNode {
  /** '2', '2a', '3c(ii)' — numbered exactly as in the assignment. */
  id: string
  title?: string | undefined
  points?: number | undefined
  kind: TaskKind
  required: boolean
  /** The task asks for a numeric result (then a Verification or VerifiedResult is expected). */
  numeric?: boolean | undefined
  children?: TaskNode[] | undefined
}

export const TaskNodeSchema: z.ZodType<TaskNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    title: z.string().optional(),
    points: z.number().min(0).optional(),
    kind: TaskKindSchema,
    required: z.boolean(),
    numeric: z.boolean().optional(),
    children: z.array(TaskNodeSchema).optional(),
  }),
)

export const CompletenessSchema = z.enum(['answered', 'partial', 'missing', 'not-checked'])
export type Completeness = z.infer<typeof CompletenessSchema>

export const FormalCheckSchema = z.object({
  /** 'header' | 'required-item:formelsammlung' | 'placeholders' | ... */
  id: z.string().min(1),
  passed: z.boolean(),
  note: z.string().optional(),
  locations: z.array(LocationSchema).optional(),
})
export type FormalCheck = z.infer<typeof FormalCheckSchema>

export const StructureSchema = z.object({
  version: z.literal(1),
  assignment: z.object({
    label: z.string().min(1),
    title: z.string().optional(),
    dueAt: z.string().optional(),
    tasks: z.array(TaskNodeSchema),
  }),
  /** taskId → locations in the submission. */
  locations: z.record(z.string(), z.array(LocationSchema)),
  completeness: z.record(z.string(), CompletenessSchema),
  formalChecks: z.array(FormalCheckSchema),
})
export type Structure = z.infer<typeof StructureSchema>

/** Depth-first list of every task id, in assignment order. */
export function flattenTaskIds(tasks: readonly TaskNode[]): string[] {
  const out: string[] = []
  const walk = (nodes: readonly TaskNode[]) => {
    for (const node of nodes) {
      out.push(node.id)
      if (node.children) walk(node.children)
    }
  }
  walk(tasks)
  return out
}

/** Depth-first list of every task node. */
export function flattenTasks(tasks: readonly TaskNode[]): TaskNode[] {
  const out: TaskNode[] = []
  const walk = (nodes: readonly TaskNode[]) => {
    for (const node of nodes) {
      out.push(node)
      if (node.children) walk(node.children)
    }
  }
  walk(tasks)
  return out
}

/** Leaf tasks (subtasks without children) — the units of the completeness matrix. */
export function leafTaskIds(tasks: readonly TaskNode[]): string[] {
  const out: string[] = []
  const walk = (nodes: readonly TaskNode[]) => {
    for (const node of nodes) {
      if (node.children && node.children.length > 0) walk(node.children)
      else out.push(node.id)
    }
  }
  walk(tasks)
  return out
}
