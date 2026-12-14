/**
 * POST /api/bootstrap/tenant — proxied to Rust `api-server` `/v1/bootstrap/tenant`.
 */

import { type NextRequest } from 'next/server'
import { forwardToApiServerRequired } from '@/lib/api-server-forward'
import { captureServerEvent } from '@/lib/posthog-server'

/** Read only the authenticated user's own organization bootstrap metadata. */
export async function GET(request: NextRequest) {
  const response = await forwardToApiServerRequired(request)
  response.headers.set('Cache-Control', 'no-store')
  return response
}

export async function POST(request: NextRequest) {
  const res = await forwardToApiServerRequired(request)

  if (res.status >= 200 && res.status < 300) {
    await captureServerEvent("api_tenant_bootstrapped")
  }

  return res
}
