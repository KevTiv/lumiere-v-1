import type { NextRequest } from "next/server"
import { forwardToApiServerRequired } from "@/lib/api-server-forward"
import { sameOriginWorkRequest } from "@/lib/work-bridge-request"

export function GET(request: NextRequest) {
  if (!sameOriginWorkRequest(request)) return Response.json({ error: "denied" }, { status: 403 })
  return forwardToApiServerRequired(request)
}

export function POST(request: NextRequest) {
  if (!sameOriginWorkRequest(request)) return Response.json({ error: "denied" }, { status: 403 })
  return forwardToApiServerRequired(request)
}
