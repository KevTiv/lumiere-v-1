import { isWorkOsEnabled } from '@/lib/auth-mode'
import { AuthModeProvider } from '@/lib/auth-mode-context'
import type { Metadata } from 'next'
import { Analytics } from '@vercel/analytics/next'
import { COLOR_VISION_KEY, paletteIds } from '@lumiere/ui/lib/theme-storage'
import { densityInitScript } from '@lumiere/ui/lib/workspace-density'
import { GeistMono } from 'geist/font/mono'
import { GeistSans } from 'geist/font/sans'
import { Providers } from './providers'
import './globals.css'

import { getBrowserStdbSession, hasAuthenticatedIdentity } from '@/lib/browser-session'
import { requireServerQueryRows, serverFetchQueryListState } from '@/lib/server-query'
import {
  resolveSessionAuthorityExpiryMicros,
  resolveSessionCompanyIds,
  resolveSessionRoleIds,
  resolveSessionRoleNames,
} from '@/lib/session-company-scope'

export const metadata: Metadata = {
  title: {
    default: 'Lumiere',
    template: '%s · Lumiere',
  },
  description: 'Lumiere ERP',
  icons: {
    icon: [
      {
        url: '/icon-light-32x32.png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/icon-dark-32x32.png',
        media: '(prefers-color-scheme: dark)',
      },
      {
        url: '/icon.svg',
        type: 'image/svg+xml',
      },
    ],
    apple: '/apple-icon.png',
  },
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const session = await getBrowserStdbSession()
  const identityHex = hasAuthenticatedIdentity(session) ? session?.identityHex : undefined
  const organizationId = session?.organizationId
  const fieldAccess = session?.fieldAccess

  let serverRoleNames: string[] = []
  let serverRoleIds: number[] = []
  let authorityExpiresAtMicros: number | null = null
  let companyIds: readonly number[] | undefined
  if (identityHex && organizationId != null && session) {
    {
      const [assignmentsState, rolesState, companiesState, membershipsState] = await Promise.all([
        serverFetchQueryListState(session, "user-roles"),
        serverFetchQueryListState(session, "roles"),
        serverFetchQueryListState(session, "companies"),
        serverFetchQueryListState(session, "user-organization"),
      ])
      const assignments = requireServerQueryRows(assignmentsState, "user-roles")
      const allRoles = requireServerQueryRows(rolesState, "roles")
      const companies = requireServerQueryRows(companiesState, "companies")
      const memberships = requireServerQueryRows(membershipsState, "user-organization")
      const roleInput = {
        organizationId,
        roles: allRoles,
        memberships,
        assignments,
      }
      serverRoleNames = resolveSessionRoleNames(roleInput)
      serverRoleIds = resolveSessionRoleIds(roleInput)
      authorityExpiresAtMicros = resolveSessionAuthorityExpiryMicros(roleInput)
      const validCompanies = companies
        .map((row) => ({
          id: Number(row["id"]),
          isParent: Boolean(row["isParent"]),
        }))
        .filter((company) => Number.isSafeInteger(company.id) && company.id > 0)
      const validCompanyIds = new Set(validCompanies.map((company) => company.id))
      const membershipCompanyId = memberships
        .map((row) => Number(row["companyId"]))
        .find((id) => Number.isSafeInteger(id) && id > 0 && validCompanyIds.has(id))
      const allowedCompanyIds = resolveSessionCompanyIds({
        companies: validCompanies,
        membershipCompanyId,
        roleNames: serverRoleNames,
        organizationWideAccess: Boolean(session.fieldAccess?.isSuperuser || session.fieldAccess?.rolePermissions.includes("*:*")),
      })
      companyIds = allowedCompanyIds.length === 0 ? undefined : allowedCompanyIds
    }
  }

  const themeInitScript = `(function(){try{var d=document.documentElement,s=window.localStorage;var t=s.getItem("lumiere-theme");var r=t==="light"||t==="dark"?t:(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");d.classList.remove("light","dark");d.classList.add(r);var p=s.getItem("lumiere-palette");d.dataset.palette=${JSON.stringify(paletteIds)}.includes(p)?p:"default";d.toggleAttribute("data-color-vision",s.getItem("${COLOR_VISION_KEY}")==="true");var sh=s.getItem("lumiere-shell");d.dataset.shell=sh==="css-art"?"css-art":"default";}catch(_){}})();${densityInitScript}`

  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="font-sans antialiased">
        <AuthModeProvider enabled={isWorkOsEnabled()}>
        <Providers
          serverIdentity={identityHex}
          serverRoleNames={serverRoleNames}
          serverRoleIds={serverRoleIds}
          authorityExpiresAtMicros={authorityExpiresAtMicros}
          organizationId={organizationId}
          companyIds={companyIds}
          fieldAccess={fieldAccess}
        >
          {children}
        </Providers>
        </AuthModeProvider>
        <Analytics />
      </body>
    </html>
  )
}
