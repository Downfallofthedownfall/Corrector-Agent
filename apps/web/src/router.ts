import { useEffect, useState } from 'react'

export type Route =
  | { name: 'jobs' }
  | { name: 'new' }
  | { name: 'settings' }
  | { name: 'run'; id: string }
  | { name: 'report'; id: string }
  | { name: 'publish'; id: string }

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'new') return { name: 'new' }
  if (parts[0] === 'settings') return { name: 'settings' }
  if (parts[0] === 'jobs' && parts[1]) {
    const id = parts[1]
    if (parts[2] === 'report') return { name: 'report', id }
    if (parts[2] === 'publish') return { name: 'publish', id }
    return { name: 'run', id }
  }
  return { name: 'jobs' }
}

export function href(route: Route): string {
  switch (route.name) {
    case 'jobs':
      return '#/'
    case 'new':
      return '#/new'
    case 'settings':
      return '#/settings'
    case 'run':
      return `#/jobs/${route.id}`
    case 'report':
      return `#/jobs/${route.id}/report`
    case 'publish':
      return `#/jobs/${route.id}/publish`
  }
}

/** The page a job opens on: the report while it waits for review, the publish page once saved or published. */
export function jobRoute(job: { id: string; status: string }): Route {
  if (job.status === 'review') return { name: 'report', id: job.id }
  if (job.status === 'publishing' || job.status === 'saved' || job.status === 'published') return { name: 'publish', id: job.id }
  return { name: 'run', id: job.id }
}

/*
 * Leave guards: a page with unsaved work registers a message; navigating away
 * inside the app then asks first, and the browser asks before a reload or close.
 */
const guards = new Set<{ message: string }>()
let bypassNextChange = false

function activeGuard(): string | null {
  let message: string | null = null
  for (const g of guards) message = g.message
  return message
}

/** While `message` is set, leaving the page asks for confirmation with it. */
export function useLeaveGuard(message: string | null): void {
  useEffect(() => {
    if (!message) return
    const guard = { message }
    guards.add(guard)
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      // Older browsers (and Electron's will-prevent-unload) look at returnValue.
      e.returnValue = message
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      guards.delete(guard)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [message])
}

/** Go to a route; `force` skips the leave guard (after the work was saved or submitted). */
export function navigate(route: Route, opts: { force?: boolean } = {}): void {
  const target = href(route)
  if (location.hash === target) return
  if (opts.force) bypassNextChange = true
  location.hash = target
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  useEffect(() => {
    let current = location.hash
    const onChange = () => {
      const next = location.hash
      if (next === current) return
      const bypass = bypassNextChange
      bypassNextChange = false
      const message = activeGuard()
      if (message && !bypass && !window.confirm(message)) {
        // Stay: put the address back without firing another hashchange.
        history.replaceState(history.state, '', `${location.pathname}${location.search}${current}`)
        return
      }
      current = next
      setRoute(parseRoute(next))
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
