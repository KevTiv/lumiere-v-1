"use client"

import { useState } from "react"
import { useSearchParams } from "next/navigation"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider } from "@lumiere/i18n"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { ModuleBackfillRecords } from "../../../../components/module-backfill-records"

const api = createLumiereApiClient({ baseUrl: "" })
const session = {
  identity: "ab".repeat(32),
  connected: true,
  organizationId: 7,
  companyIds: [11],
}

export default function AlphaObservationsFixture() {
  const [queryClient] = useState(() => new QueryClient())
  const sales = useSearchParams().get("tab") === "customer-sales"
  return (
    <LumiereApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <I18nProvider language="en">
          <ErpSessionProvider value={session}>
            <RBACProvider useDefaultFixtures>
              <main className="p-4">
                <ModuleBackfillRecords
                  organizationId={session.organizationId}
                  module={sales ? "sales" : "warehouse"}
                  warehouseContext={{
                    setupStatus: "locations-required",
                    canReadLocations: true,
                  }}
                />
              </main>
            </RBACProvider>
          </ErpSessionProvider>
        </I18nProvider>
      </QueryClientProvider>
    </LumiereApiProvider>
  )
}
