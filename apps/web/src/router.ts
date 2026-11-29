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

export function navigate(route: Route): void {
  location.hash = href(route)
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
