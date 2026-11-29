import type { Lang } from '@corrector/core'
import { create } from 'zustand'

const KEY = 'corrector.ui'

export type Theme = 'system' | 'light' | 'dark'

interface Persisted {
  lang: Lang
  privacyAck: boolean
  theme: Theme
}

function load(): Persisted {
  const nav = navigator.language.toLowerCase()
  const fallback: Persisted = { lang: nav.startsWith('de') ? 'de' : nav.startsWith('zh') ? 'zh' : 'en', privacyAck: false, theme: 'system' }
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const v = JSON.parse(raw) as Partial<Persisted>
      return {
        lang: v.lang === 'de' || v.lang === 'zh' || v.lang === 'en' ? v.lang : fallback.lang,
        privacyAck: Boolean(v.privacyAck),
        theme: v.theme === 'light' || v.theme === 'dark' ? v.theme : 'system',
      }
    }
  } catch {
    // Storage unavailable: fall back to the browser language.
  }
  return fallback
}

/** Light/dark follow the system unless the user picked one; the CSS reads data-theme. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement
  if (theme === 'system') delete root.dataset.theme
  else root.dataset.theme = theme
}

interface UiState extends Persisted {
  setLang(lang: Lang): void
  setTheme(theme: Theme): void
  ackPrivacy(): void
}

const persist = (s: Persisted) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ lang: s.lang, privacyAck: s.privacyAck, theme: s.theme }))
  } catch {
    // ignore
  }
}

export const useUi = create<UiState>((set, get) => ({
  ...load(),
  setLang(lang) {
    set({ lang })
    document.documentElement.lang = lang
    persist({ ...get(), lang })
  },
  setTheme(theme) {
    set({ theme })
    applyTheme(theme)
    persist({ ...get(), theme })
  },
  ackPrivacy() {
    set({ privacyAck: true })
    persist({ ...get(), privacyAck: true })
  },
}))

export interface Toast {
  id: number
  tone: 'ok' | 'error' | 'info'
  text: string
}

interface ToastState {
  toasts: Toast[]
  push(tone: Toast['tone'], text: string): void
  dismiss(id: number): void
}

let toastSeq = 0

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push(tone, text) {
    const id = ++toastSeq
    set({ toasts: [...get().toasts, { id, tone, text }].slice(-4) })
    setTimeout(() => get().dismiss(id), tone === 'error' ? 7000 : 3500)
  },
  dismiss(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) })
  },
}))

export const toast = (tone: Toast['tone'], text: string) => useToasts.getState().push(tone, text)
