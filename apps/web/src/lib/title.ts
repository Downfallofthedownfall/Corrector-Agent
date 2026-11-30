import { useEffect } from 'react'

/** "Needs input · Physik W45.pdf · Run — Corrector": empty parts are left out. */
export function documentTitle(parts: (string | null | undefined | false)[]): string {
  const shown = parts.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
  return shown.length ? `${shown.join(' · ')} — Corrector` : 'Corrector'
}

/** Keep the window/tab title in step with the page, so a waiting job is visible from the taskbar. */
export function useDocumentTitle(parts: (string | null | undefined | false)[]): void {
  const title = documentTitle(parts)
  useEffect(() => {
    document.title = title
  }, [title])
}
