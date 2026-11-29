/**
 * Convert zod schemas (the single source of truth in @corrector/core) into the
 * dsh-tools parameter DSL, so the model sees the same shape we validate.
 * Constructs the DSL cannot express (recursion, mixed unions) become `json`
 * nodes; zod still validates them inside the tool.
 */
import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

type JsonSchema = {
  type?: string | string[]
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema | false
  prefixItems?: JsonSchema[]
  enum?: unknown[]
  const?: unknown
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  $ref?: string
}

function withDescription<T extends ValueSchemaSpec>(spec: T, description: string | undefined): T {
  return description ? { ...spec, description } : spec
}

function convert(node: JsonSchema): ValueSchemaSpec {
  const d = node.description
  if (node.$ref) return withDescription({ type: 'json' }, d)
  if (node.const !== undefined) {
    if (typeof node.const === 'string') return withDescription({ type: 'string', const: node.const }, d)
    if (typeof node.const === 'boolean') return withDescription({ type: 'boolean', const: node.const }, d)
    if (typeof node.const === 'number') return withDescription({ type: 'number', const: node.const }, d)
    return withDescription({ type: 'json' }, d)
  }
  if (node.enum) {
    if (node.enum.every((v) => typeof v === 'string')) return withDescription({ type: 'string', enum: node.enum as string[] }, d)
    return withDescription({ type: 'json' }, d)
  }
  const union = node.anyOf ?? node.oneOf
  if (union) {
    const nonNull = union.filter((b) => b.type !== 'null')
    if (nonNull.length === 1 && union.length === 2) {
      return withDescription({ oneOf: [convert(nonNull[0]!), { type: 'null' }] }, d)
    }
    return withDescription({ type: 'json' }, d)
  }
  switch (node.type) {
    case 'string':
      return withDescription({ type: 'string' }, d)
    case 'number':
      return withDescription({ type: 'number' }, d)
    case 'integer':
      return withDescription({ type: 'integer' }, d)
    case 'boolean':
      return withDescription({ type: 'boolean' }, d)
    case 'null':
      return withDescription({ type: 'null' }, d)
    case 'array': {
      const item = node.prefixItems?.[0] ?? (node.items === false ? undefined : node.items)
      return withDescription(item ? { type: 'array', items: convert(item) } : { type: 'array' }, d)
    }
    case 'object': {
      if (!node.properties) return withDescription({ type: 'object', additionalProperties: true }, d)
      return withDescription(
        { type: 'object', properties: convertProperties(node), additionalProperties: node.additionalProperties !== false },
        d,
      )
    }
    default:
      return withDescription({ type: 'json' }, d)
  }
}

function convertProperties(node: JsonSchema): ParameterSchemaSpec {
  const required = new Set(node.required ?? [])
  const out: ParameterSchemaSpec = {}
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    const spec = convert(child)
    out[key] = required.has(key) ? { ...spec, required: true } : spec
  }
  return out
}

/** Parameter spec for the fields of a zod object schema. */
export function zodParameters(schema: z.ZodType): ParameterSchemaSpec {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema
  return convertProperties(json)
}

/** Value spec for any zod schema. */
export function zodValue(schema: z.ZodType, description?: string): ValueSchemaSpec {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema
  return withDescription(convert(json), description ?? json.description)
}
