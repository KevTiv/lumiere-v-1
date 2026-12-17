import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { isFirstOrgPathAdmitted } from '@lumiere/ui/lib/product-surface-catalog'
import { getBrowserStdbSession, hasAuthenticatedIdentity } from '@/lib/browser-session'
import { sessionAllowsPermission } from '@/lib/session-permissions'
import {
  isFirstTestOrganization,
  sessionIsOrganizationAdmin,
} from '@/lib/first-org-exposure'
import { plannerScope } from '@/lib/chat-planner-scope'
import ModulesShell from './modules-shell'

function normalizeCallbackPath(value: string | null) {
  if (!value) return '/overview'
  try {
    const url = value.startsWith('http') ? new URL(value) : new URL(value, 'http://localhost')
    return `${url.pathname}${url.search}`
  } catch {
    return value.startsWith('/') ? value : '/overview'
  }
}

export default async function ModulesLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const session = await getBrowserStdbSession()
  const headersList = await headers()
  if (!hasAuthenticatedIdentity(session)) {
    const callbackUrl = normalizeCallbackPath(
      headersList.get('x-next-url') ??
        headersList.get('x-invoke-path') ??
        headersList.get('next-url'),
    )
    redirect(`/sign-in?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  }

  if (!session?.organizationId) {
    redirect('/onboarding')
  }

  const firstOrgProfile = isFirstTestOrganization(session.organizationId)
  if (firstOrgProfile) {
    const pathname = headersList.get('x-lumiere-pathname')
    const canManageTenantPrivacy = sessionAllowsPermission(session, 'organization', 'write')
    if (!pathname || !isFirstOrgPathAdmitted(pathname, sessionIsOrganizationAdmin(session), canManageTenantPrivacy)) {
      redirect('/first-org-unavailable')
    }
  }

  return <ModulesShell planner={plannerScope(session.organizationId)} firstOrgProfile={firstOrgProfile}>{children}</ModulesShell>
}
