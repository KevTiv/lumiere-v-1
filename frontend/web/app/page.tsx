import { getBrowserStdbSession, hasAuthenticatedIdentity } from "@/lib/browser-session"
import { LandingPageContent } from "./landing-actions"

export default async function LandingPage() {
  const session = await getBrowserStdbSession()
  const authenticated = hasAuthenticatedIdentity(session)

  return <LandingPageContent authenticated={authenticated} />
}
