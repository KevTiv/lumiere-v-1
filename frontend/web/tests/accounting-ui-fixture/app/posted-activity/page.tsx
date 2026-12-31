"use client"

import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider } from "@lumiere/i18n"
import { ThemeProvider } from "@lumiere/ui/components/theme-provider"
import { HistoryPeriodSelect } from "@lumiere/ui/components/history-period-select"
import { PostedActivityInsights } from "../../../../components/posted-activity-insights"
import { ShopRecordsInsights } from "../../../../components/shop-records-insights"
import { useHistoryPeriod } from "../../../../lib/use-history-period"

const api = createLumiereApiClient({ baseUrl: "" })
const session = { identity: "ab".repeat(32), connected: true, organizationId: 7, companyIds: [11], activeCompanyId: 11, activeCompanyReady: true }

function Period() {
  const [period, setPeriod] = useHistoryPeriod()
  return <HistoryPeriodSelect value={period} onChange={setPeriod} timeZone="UTC" label="Page period" />
}

/** Synthetic ledger rows are supplied by the test's intercepted reads. */
export default function PostedActivityFixture() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [view, setView] = useState<{ language: string; salesOnly: boolean; shopRecords: boolean }>()
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setView({ language: params.get("lang") ?? "en", salesOnly: params.has("sales"), shopRecords: params.has("shop") })
  }, [])
  if (!view) return null
  return (
    <LumiereApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <I18nProvider language={view.language}>
          <ErpSessionProvider value={session}>
            <ThemeProvider defaultTheme="light">
              <main className="mx-auto max-w-7xl space-y-5 p-4">
                <Period />
                <PostedActivityInsights organizationId={7} companyId={11} salesOnly={view.salesOnly} />
                {view.shopRecords && <ShopRecordsInsights organizationId={7} companyId={11} />}
              </main>
            </ThemeProvider>
          </ErpSessionProvider>
        </I18nProvider>
      </QueryClientProvider>
    </LumiereApiProvider>
  )
}
