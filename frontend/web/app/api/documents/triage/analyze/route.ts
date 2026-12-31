import type { NextRequest } from "next/server"

import { forwardToApiServerRequired } from "@/lib/api-server-forward"

/** Session-owned document triage analysis; company scope and OCR grounding are enforced by api-server. */
export function POST(request: NextRequest) {
  return forwardToApiServerRequired(request)
}
