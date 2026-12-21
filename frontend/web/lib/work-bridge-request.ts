import "server-only"
import { isWorkOsEnabled } from "@/lib/auth-mode"
import { workOsRedirectUri } from "@/lib/workos-config"

export function sameOriginWorkRequest(request: Request) {
  const origin = request.headers.get("origin")
  const site = request.headers.get("sec-fetch-site")
  if (!origin || (site && site !== "same-origin")) return false
  if (isWorkOsEnabled()) return origin === new URL(workOsRedirectUri()).origin
  const url = new URL(request.url)
  // Next normalizes loopback addresses to localhost. Match the exact inbound
  // authority, including its port, without trusting a forwarded host.
  const host = request.headers.get("host") ?? url.host
  return origin === url.protocol + "//" + host
}

export async function readWorkCommand(request: Request, limit: number): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json" ||
      Number(request.headers.get("content-length")) > limit) return null
  const reader = request.body?.getReader()
  if (!reader) return null
  try {
    const bytes = new Uint8Array(limit)
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.length > limit) {
        await reader.cancel()
        return null
      }
      bytes.set(value, size)
      size += value.length
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))
    return JSON.parse(text)
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}
