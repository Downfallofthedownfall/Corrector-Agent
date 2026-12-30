/**
 * Talks to the local backend. The session token comes from the page itself
 * (<meta name="corrector-token"> injected by `corrector serve`) or, for the Vite
 * dev server, from the URL fragment printed by `corrector serve`.
 */
const STORAGE_KEY = 'corrector.session'

interface Session {
  token: string
  apiBase: string
}

function readSession(): Session {
  // Rendered in Node (unit tests, SSR): no page, no session yet.
  if (typeof document === 'undefined') return { token: '', apiBase: '' }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="corrector-token"]')?.content
  if (meta) return { token: meta, apiBase: '' }
  if (location.hash.startsWith('#token=')) {
    const params = new URLSearchParams(location.hash.slice(1))
    const session = { token: params.get('token') ?? '', apiBase: params.get('api') ?? '' }
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    } catch {
      // Storage may be unavailable; the session then lasts for this page only.
    }
    history.replaceState(null, '', `${location.pathname}#/`)
    return session
  }
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY)
    if (stored) return JSON.parse(stored) as Session
  } catch {
    // ignore
  }
  return { token: '', apiBase: '' }
}

export const session = readSession()

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detail: unknown
  constructor(status: number, code: string, message: string, detail?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.detail = detail
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${session.apiBase}${path}`, {
    method,
    headers: { Authorization: `Bearer ${session.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  const data = text ? (JSON.parse(text) as unknown) : null
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText, data)
  }
  return data as T
}

/** Multipart upload; the browser sets the boundary, so no Content-Type header here. */
export async function apiForm<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${session.apiBase}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${session.token}` },
    body: form,
  })
  const text = await res.text()
  const data = text ? (JSON.parse(text) as unknown) : null
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText, data)
  }
  return data as T
}

export function pageUrl(jobId: string, role: string, page: number): string {
  return `${session.apiBase}/api/jobs/${jobId}/pages/${role}/${page}.png?token=${encodeURIComponent(session.token)}`
}

export function eventsUrl(jobId: string, since: number): string {
  const base = session.apiBase || location.origin
  return `${base.replace(/^http/, 'ws')}/api/jobs/${jobId}/events?token=${encodeURIComponent(session.token)}&since=${since}`
}
