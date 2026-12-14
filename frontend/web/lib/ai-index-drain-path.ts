/** Only successful writes schedule indexing work. */
export function isOperationWrite(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== "POST") return false
  return (
    /^\/api\/(operations|compat\/reducer)\/[^/]+$/.test(pathname) ||
    /^\/api\/inventory\/reviewed-stock-drafts\/[1-9]\d*\/[a-f0-9-]{36}$/.test(pathname) ||
    /^\/api\/reports\/dashboards\/[1-9]\d*\/[1-9]\d*\/publish$/.test(pathname)
  )
}
