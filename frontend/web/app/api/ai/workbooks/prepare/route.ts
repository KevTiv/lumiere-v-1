import { type NextRequest, NextResponse } from 'next/server'

import { fetchAiGatewayResponse } from '@/lib/ai-gateway-server'
import { parseJsonBody, requireAiRouteContext, validateCompanyScope } from '../../_lib/route-helpers'

const noStore = { 'Cache-Control': 'private, no-store' }

function reject(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: noStore })
}

function privateResponse(response: NextResponse) {
  response.headers.set('Cache-Control', noStore['Cache-Control'])
  return response
}

/** Prepare an immutable proposal for the caller's connected workbook. */
export async function POST(request: NextRequest) {
  const auth = await requireAiRouteContext(request)
  if (!auth.ok) return privateResponse(auth.response)
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    return reject('Expected a JSON workbook request', 415)
  }
  const input = await parseJsonBody(request)
  if (!input.ok) return privateResponse(input.response)
  const { companyId, workbookId } = input.body
  if (Object.keys(input.body).length !== 2 ||
      typeof companyId !== 'number' || !Number.isSafeInteger(companyId) || companyId <= 0 ||
      typeof workbookId !== 'string' || !/^[0-9a-f]{32}$/.test(workbookId)) {
    return reject('Invalid company or workbook ID', 400)
  }
  const { session, orgId } = auth.context
  if (!session.stdbToken.trim() || !/^[a-f0-9]{64}$/i.test(session.identityHex)) {
    return reject('Authenticated actor context required', 403)
  }
  const denied = await validateCompanyScope(session, companyId)
  if (denied) return privateResponse(denied)
  if (!process.env.LUMIERE_AI_GATEWAY_INTERNAL_SECRET?.trim()) {
    return reject('Workbook preparation is unavailable', 503)
  }

  try {
    const response = await fetchAiGatewayResponse(`/v1/internal/harness/sales-workbooks/${workbookId}/prepare`, {
      method: 'POST',
      headers: {
        'x-lumiere-organization-id': String(orgId),
        'x-lumiere-company-id': String(companyId),
        'x-lumiere-actor-identity': session.identityHex,
        'x-lumiere-actor-token': session.stdbToken,
      },
      signal: request.signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      switch (response.status) {
        case 401:
        case 403: return reject('Workbook access denied', 403)
        case 404: return reject('Connected workbook or original file not found', 404)
        case 400:
        case 409:
        case 422: return reject('Open the guided import to review the workbook source and saved settings.', response.status)
        default: return reject('Workbook preparation is unavailable', 503)
      }
    }
    if (!response.body || response.headers.get('content-type')?.split(';', 1)[0] !== 'application/json') {
      await response.body?.cancel()
      return reject('Workbook preparation is unavailable', 503)
    }
    return new Response(response.body, { headers: { ...noStore, 'Content-Type': 'application/json' } })
  } catch {
    return reject('Workbook preparation is unavailable', 503)
  }
}
