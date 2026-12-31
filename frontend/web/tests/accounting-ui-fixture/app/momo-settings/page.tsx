"use client"

import { Suspense } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider } from "@lumiere/i18n"
import { mobileMoneySection } from "../../../../app/(modules)/settings/mobile-money-section"

const api = createLumiereApiClient({ baseUrl: "" })
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const session = { identity: "fixture-actor", connected: true, organizationId: 1, companyIds: [1], activeCompanyId: 1, activeCompanyReady: true }

export default function Page() {
  return (
    <ErpSessionProvider value={session}><LumiereApiProvider client={api}><QueryClientProvider client={client}><I18nProvider language="en">
      <main className="p-4"><Suspense>{mobileMoneySection().content}</Suspense></main>
    </I18nProvider></QueryClientProvider></LumiereApiProvider></ErpSessionProvider>
  )
}
