/**
 * Advisory lock files: serialize read-modify-write of a file that several
 * processes update (job.json is written by the server and by the dsh plugin).
 */
import { rm, stat, writeFile } from 'node:fs/promises'

export interface FileLockOptions {
  /** Give up waiting after this long. Default 10 s. */
  timeoutMs?: number
  /** A lock older than this was left by a killed process and is taken over. Default 30 s. */
  staleMs?: number
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Run `fn` while holding `lockPath` (created exclusively, removed afterwards). */
export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>, opts: FileLockOptions = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 10_000
  const staleMs = opts.staleMs ?? 30_000
  const deadline = Date.now() + timeoutMs
  for (let delay = 2; ; delay = Math.min(delay * 2, 50)) {
    try {
      await writeFile(lockPath, `${process.pid}\n`, { flag: 'wx' })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const age = await stat(lockPath).then(
        (s) => Date.now() - s.mtimeMs,
        () => 0,
      )
      if (age > staleMs) {
        await rm(lockPath, { force: true })
        continue
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the lock ${lockPath}`, { cause: error })
      await sleep(delay)
    }
  }
  try {
    return await fn()
  } finally {
    await rm(lockPath, { force: true })
  }
}
