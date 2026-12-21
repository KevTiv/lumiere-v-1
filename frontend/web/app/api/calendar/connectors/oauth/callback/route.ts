import { resolveRequestCredentials } from "@/lib/auth-credentials"

export const runtime = "nodejs"

/**
 * Browser OAuth 2.0 PKCE redirect callback for Google Calendar and Microsoft 365.
 * Validates presence of an active ERP session and hands the opaque authorization code
 * and state nonce back to the Calendar module UI to complete same-origin exchange
 * without exposing tokens or secrets in logs or URLs.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const destination = new URL("/calendar", url.origin)

  const { authorization } = await resolveRequestCredentials(request)
  if (!authorization) {
    destination.searchParams.set("calendarConnectError", "unauthorized")
    return Response.redirect(destination, 302)
  }

  const providerError = url.searchParams.get("error")
  if (providerError) {
    destination.searchParams.set("calendarConnectError", "provider_denied")
    return Response.redirect(destination, 302)
  }

  const provider = url.searchParams.get("provider")
  const code = url.searchParams.get("code")
  const state = url.searchParams.get("state")
  if ((provider !== "google" && provider !== "microsoft") || !code || !state) {
    destination.searchParams.set("calendarConnectError", "invalid_callback")
    return Response.redirect(destination, 302)
  }

  destination.searchParams.set("calendarOAuthProvider", provider)
  destination.searchParams.set("calendarOAuthCode", code)
  destination.searchParams.set("calendarOAuthState", state)
  return new Response(null, {
    status: 302,
    headers: {
      Location: destination.href,
      "Cache-Control": "private, no-store",
    },
  })
}
