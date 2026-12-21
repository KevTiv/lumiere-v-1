"use client"

import { useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { I18nProvider } from "@lumiere/i18n"
import { useCurrentUserProfile } from "@lumiere/query-hooks/hooks/auth"
import { ThemeProvider } from "@lumiere/ui/components/theme-provider"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { DashboardSidebar } from "@lumiere/ui/pages/dashboard-sidebar"
import { DashboardWorkspace } from "@lumiere/ui/pages/dashboard-workspace"

const api = createLumiereApiClient({ baseUrl: "" })

function AccountWorkspace() {
  const { data: profile } = useCurrentUserProfile()
  if (!profile) return null
  return (
    <I18nProvider language={profile.language}>
      <RBACProvider useDefaultFixtures>
        <ThemeProvider defaultTheme="light">
          <DashboardWorkspace userProfile={profile} sidebar={<DashboardSidebar />} onOpenSearch={() => {}}>
            Synthetic profile
          </DashboardWorkspace>
        </ThemeProvider>
      </RBACProvider>
    </I18nProvider>
  )
}

export default function AccountFixture() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return (
    <LumiereApiProvider client={api}>
      <QueryClientProvider client={client}><AccountWorkspace /></QueryClientProvider>
    </LumiereApiProvider>
  )
}
