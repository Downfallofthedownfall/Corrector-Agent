/**
 * Whether `url` belongs to the local Corrector server at `appUrl`. Compares the exact origin:
 * a prefix test would also accept http://127.0.0.1:<port>@other.host/ (user info) and
 * http://127.0.0.1:<port>0/ (another local port).
 */
export function isSameOrigin(url: string, appUrl: string | undefined): boolean {
  if (appUrl === undefined) return false
  try {
    const target = new URL(url)
    return target.origin === new URL(appUrl).origin && target.username === '' && target.password === ''
  } catch {
    return false
  }
}
