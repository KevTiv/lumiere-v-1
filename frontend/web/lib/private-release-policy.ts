/** Cheap routing policy only. Session/API handlers remain the auth boundary. */
export function requiresPrivatePageLogin(pathname: string, production: boolean, hasToken: boolean) {
  if (!production || hasToken) return false
  // The reader installs only immutable, credential-free assets. Data stays behind /api.
  if (/^\/offline\/categories\/(?:index\.html|sw\.js|(?:client|worker)-[a-f0-9]{20}\.js|sqlite3-[a-f0-9]{20}\.wasm|style-[a-f0-9]{20}\.css|shell-[a-f0-9]{20}\.html)?$/.test(pathname)) return false
  const publicAuthPaths = ['/sign-in', '/forgot-password', '/reset-password', '/accept-invite', '/auth/invite/prepare', '/auth/callback']
  if (publicAuthPaths.some(path => pathname === path || pathname.startsWith(path + '/'))) return false
  return !(
    pathname.startsWith('/api/') || pathname.startsWith('/_next/') ||
    pathname.startsWith('/public/') || pathname === '/favicon.ico' || pathname === '/robots.txt'
  )
}
