"use client"

import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider } from "@lumiere/i18n"
import { ThemeProvider } from "@lumiere/ui/components/theme-provider"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { AuditLog } from "@lumiere/ui/settings/audit-log"

const api = createLumiereApiClient({ baseUrl: "" })
const session = { identity: "ab".repeat(32), connected: true, organizationId: 7, companyIds: [11], activeCompanyId: 11, activeCompanyReady: true }

/** Synthetic audit rows are supplied by the test's intercepted reads. */
export default function AuditLogFixture() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [view, setView] = useState<{ language: string; dark: boolean }>()
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setView({ language: params.get("lang") ?? "en", dark: params.has("dark") })
  }, [])
  if (!view) return null
  return (
    <LumiereApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <I18nProvider language={view.language}>
          <ErpSessionProvider value={session}>
            <RBACProvider useDefaultFixtures>
              <ThemeProvider defaultTheme={view.dark ? "dark" : "light"} storageKey={`audit-log-${view.dark}`}>
                <main className="mx-auto max-w-6xl p-4"><AuditLog /></main>
              </ThemeProvider>
            </RBACProvider>
          </ErpSessionProvider>
        </I18nProvider>
      </QueryClientProvider>
    </LumiereApiProvider>
  )
}
