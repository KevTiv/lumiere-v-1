/**
 * Forward `/api/*` route-handler requests to the Rust `api-server`, which talks to SpacetimeDB.
 *
 * - Server-only env: `LUMIERE_API_SERVER_URL` (e.g. `http://127.0.0.1:8082`). Empty / `false` / `off` disables forwarding.
 * - In development, defaults to `http://127.0.0.1:8082` when unset so local Axum + Next work together.
 * - Production (`NODE_ENV=production`): unset does **not** fall back to localhost — return null so callers must set
 *   `LUMIERE_API_SERVER_URL` to your internal api-server base URL (no trailing slash).
 * - Debug: `LUMIERE_DEBUG_API_FORWARD=1` logs each proxied request method on the Next.js server.
 *
 * Path map: same-origin `/api/...` → `{base}/v1/...` (e.g. `/api/auth/signin`, `/api/query/foo`, `/api/operations/erp.create_contact`).
 *
 * Use {@link forwardToApiServerRequired} for BFF routes implemented only on the Rust gateway
 * (returns 503 when forwarding is off). {@link forwardToApiServerIfEnabled} remains for
 * `signout`, which may fall back to WorkOS AuthKit + `clearStdbSession` when not proxied.
 */

import { isWorkOsEnabled } from "./auth-mode"

import { type NextRequest, NextResponse } from "next/server"

const PASSTHROUGH_HEADERS = [
  "cookie",
  "authorization",
  "x-stdb-identity",
  "content-type",
  "x-file-name",
  "accept",
  "accept-language",
] as const

export function resolveApiServerBaseUrl(): string | null {
  const raw = process.env.LUMIERE_API_SERVER_URL
  if (raw === "" || raw === "false" || raw === "off") return null
  if (raw?.trim()) return raw.trim().replace(/\/$/, "")
  if (process.env.NODE_ENV === "development") return "http://127.0.0.1:8082"
  return null
}

/**
 * If an API server base URL is configured, proxy the incoming request and return the response.
 * Otherwise return `null` so the route handler runs its legacy implementation.
 */
export async function forwardToApiServerIfEnabled(request: NextRequest): Promise<NextResponse | null> {
  const base = resolveApiServerBaseUrl()
  if (!base) return null

  const src = new URL(request.url)
  const path = src.pathname.replace(/^\/api/, "/v1")
  const target = `${base}${path}${src.search}`

  if (process.env.LUMIERE_DEBUG_API_FORWARD === "1") {
    console.info("[lumiere:api-forward]", request.method)
  }

  const headers = new Headers()
  for (const name of PASSTHROUGH_HEADERS) {
    const v = request.headers.get(name)
    if (v) headers.set(name, v)
  }

  // These preconditions only narrow the authenticated scope. Never forward a
  // caller-supplied actor identity or tenant routing header to another service.
  const privateExpenseReview = request.method === "POST"
    && /^\/v1\/reports\/expense_posting_review_v1\/symbolic\/(preview|pdf|proposals\/(list|decline|prepare|confirm)|consent\/(list|endpoint|activation|grant))$/.test(path)
  if (privateExpenseReview || path.startsWith("/v1/operations/") || /^\/v1\/offline\/warehouse\/(receipts|reviews)$/.test(path)) {
    for (const name of ["x-lumiere-organization-id", "x-lumiere-expected-actor"]) {
      const expected = request.headers.get(name)
      if (expected !== null) headers.set(name, expected)
    }
  }

  if (isWorkOsEnabled()) {
    const { workOsRedirectUri } = await import('./workos-config')
    const { resolveRequestCredentials } = await import('./auth-credentials')
    // Browser cookies are consumed by AuthKit, never forwarded to Rust. Explicit
    // caller credentials keep precedence, including malformed/rejected credentials.
    headers.delete('cookie')
    headers.delete('x-stdb-identity')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const origin = request.headers.get('origin')
      const site = request.headers.get('sec-fetch-site')
      const expectedOrigin = new URL(workOsRedirectUri()).origin
      // Sealed browser sessions authenticate same-origin requests only.
      if (!request.headers.has('authorization') &&
          ((origin !== null && origin !== expectedOrigin) || (site !== null && site !== 'same-origin' && site !== 'none'))) {
        return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 })
      }
    }
    const credentials = await resolveRequestCredentials(request)
    if (credentials.authorization !== null) headers.set('authorization', credentials.authorization)
  }

  const init: RequestInit = {
    method: request.method,
    headers,
    cache: 'no-store',
    redirect: 'manual',
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body
    Object.assign(init, { duplex: "half" as const })
  }

  let res: Response
  try {
    res = await fetch(target, init)
  } catch {
    return NextResponse.json(
      { error: "API server unreachable" },
      { status: 502 },
    )
  }

  const out = new Headers(res.headers)
  out.delete("transfer-encoding")
  out.delete("connection")
  if (privateExpenseReview || isWorkOsEnabled()) {
    out.set('Cache-Control', 'private, no-store')
  }
  if (isWorkOsEnabled()) out.delete('set-cookie')

  return new NextResponse(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: out,
  })
}

const FORWARD_REQUIRED_MSG =
  "This endpoint is implemented by the Rust api-server. Set LUMIERE_API_SERVER_URL to its base URL (development defaults to http://127.0.0.1:8082 when unset)."

/**
 * Always proxy to api-server, or return 503 if forwarding is disabled (no legacy body in the route).
 */
export async function forwardToApiServerRequired(request: NextRequest): Promise<NextResponse> {
  const r = await forwardToApiServerIfEnabled(request)
  if (r) return r
  return NextResponse.json({ error: FORWARD_REQUIRED_MSG }, { status: 503 })
}
