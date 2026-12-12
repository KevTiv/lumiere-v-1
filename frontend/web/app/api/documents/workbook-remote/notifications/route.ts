import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"

const providerHeaders = [
  "x-goog-channel-id",
  "x-goog-channel-token",
  "x-goog-resource-id",
  "x-goog-resource-state",
  "x-goog-message-number",
] as const

export async function POST(request: Request) {
  const base = resolveApiServerBaseUrl()
  if (!base) return new Response(null, { status: 503 })
  const headers = new Headers()
  for (const name of providerHeaders) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  try {
    const upstream = await fetch(`${base}/v1/documents/workbook-remote/notifications`, {
      method: "POST",
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    })
    return new Response(null, { status: upstream.ok ? 204 : 503 })
  } catch {
    return new Response(null, { status: 503 })
  }
}
