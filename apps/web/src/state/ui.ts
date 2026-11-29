import type { Lang } from '@corrector/core'
import { create } from 'zustand'

const KEY = 'corrector.ui'

function load(): { lang: Lang; privacyAck: boolean } {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const v = JSON.parse(raw) as { lang?: Lang; privacyAck?: boolean }
      if (v.lang === 'de' || v.lang === 'zh' || v.lang === 'en') return { lang: v.lang, privacyAck: Boolean(v.privacyAck) }
    }
  } catch {
    // Storage unavailable: fall back to the browser language.
  }
  const nav = navigator.language.toLowerCase()
  return { lang: nav.startsWith('de') ? 'de' : nav.startsWith('zh') ? 'zh' : 'en', privacyAck: false }
}

interface UiState {
  lang: Lang
  privacyAck: boolean
  setLang(lang: Lang): void
  ackPrivacy(): void
}

const persist = (s: Pick<UiState, 'lang' | 'privacyAck'>) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ lang: s.lang, privacyAck: s.privacyAck }))
  } catch {
    // ignore
  }
}

export const useUi = create<UiState>((set, get) => ({
  ...load(),
  setLang(lang) {
    set({ lang })
    persist({ ...get(), lang })
  },
  ackPrivacy() {
    set({ privacyAck: true })
    persist({ ...get(), privacyAck: true })
  },
}))
