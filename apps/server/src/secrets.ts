/**
 * Local secret store for the model API key entered in the GUI.
 * Lives in the user's Corrector home (never in the repository or config.yaml),
 * is written with owner-only permissions where the OS supports them, and is
 * never returned by the API or written to logs.
 */
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'

const SecretsSchema = z.object({ deepseekApiKey: z.string().optional() }).partial()
type Secrets = z.infer<typeof SecretsSchema>

export interface SecretStatus {
  set: boolean
  /** Where the effective key comes from. */
  source: 'gui' | 'env' | null
  /** Last four characters, for recognition only. */
  last4: string | null
}

/** Accepts printable keys without whitespace; DeepSeek keys look like sk-…. */
export const ApiKeySchema = z
  .string()
  .trim()
  .min(8, 'the key is too short')
  .max(256, 'the key is too long')
  .regex(/^[\x21-\x7e]+$/, 'the key must not contain spaces or special characters')

export class SecretStore {
  readonly file: string

  constructor(file: string) {
    this.file = file
  }

  private async read(): Promise<Secrets> {
    if (!existsSync(this.file)) return {}
    try {
      return SecretsSchema.parse(JSON.parse(await readFile(this.file, 'utf8')))
    } catch {
      return {}
    }
  }

  private async write(secrets: Secrets): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(secrets)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, this.file)
    await chmod(this.file, 0o600).catch(() => undefined)
  }

  async deepseekKey(): Promise<string | undefined> {
    return (await this.read()).deepseekApiKey
  }

  async setDeepseekKey(key: string): Promise<void> {
    await this.write({ ...(await this.read()), deepseekApiKey: ApiKeySchema.parse(key) })
  }

  async clearDeepseekKey(): Promise<void> {
    const { deepseekApiKey: _removed, ...rest } = await this.read()
    await this.write(rest)
  }

  /** Effective key: the one entered in the GUI, else the environment variable. */
  async effectiveDeepseekKey(envName = 'DEEPSEEK_API_KEY', env: NodeJS.ProcessEnv = process.env): Promise<{ key: string; source: 'gui' | 'env' } | null> {
    const stored = await this.deepseekKey()
    if (stored) return { key: stored, source: 'gui' }
    const fromEnv = env[envName]
    return fromEnv ? { key: fromEnv, source: 'env' } : null
  }

  async status(envName = 'DEEPSEEK_API_KEY', env: NodeJS.ProcessEnv = process.env): Promise<SecretStatus> {
    const effective = await this.effectiveDeepseekKey(envName, env)
    return { set: effective !== null, source: effective?.source ?? null, last4: effective ? effective.key.slice(-4) : null }
  }
}

/**
 * Check a key against the DeepSeek model listing (GET /models): no tokens are
 * consumed. Returns ok, or the HTTP status for a clear message.
 */
export async function verifyDeepseekKey(
  key: string,
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number | null; models?: string[]; message?: string }> {
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      return { ok: false, status: res.status, message: res.status === 401 ? 'the key was rejected (401)' : `HTTP ${res.status}` }
    }
    const data = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] }
    return { ok: true, status: res.status, models: (data.data ?? []).map((m) => m.id ?? '').filter(Boolean) }
  } catch (error) {
    return { ok: false, status: null, message: `could not reach DeepSeek: ${(error as Error).message}` }
  }
}
