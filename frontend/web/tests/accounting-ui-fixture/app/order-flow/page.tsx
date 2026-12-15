"use client"

import { useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider } from "@lumiere/i18n"
import { CurrencyFormatProvider } from "@lumiere/ui/lib/currency-context"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { InvoicePageClient } from "../../../../app/(modules)/accounting/invoices/[id]/invoice-page-client"
import { PurchaseOrderPageClient } from "../../../../app/(modules)/purchasing/orders/[id]/order-page-client"
import { SaleOrderPageClient } from "../../../../app/(modules)/sales/orders/[id]/order-page-client"

const api = createLumiereApiClient({ baseUrl: "" })
const session = { identity: "ab".repeat(32), connected: true, organizationId: 7, companyIds: [11] }

export default function OrderFlowFixture() {
  const invoice = usePathname() === "/accounting/invoices/31"
  const purchase = useSearchParams().get("kind") === "purchase"
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return (
    <LumiereApiProvider client={api}>
      <QueryClientProvider client={client}>
        <I18nProvider language="en">
          <ErpSessionProvider value={session}>
            <RBACProvider useDefaultFixtures>
              <CurrencyFormatProvider defaultCode="RWF" locale="en">
                {invoice ? (
                  <InvoicePageClient organizationId={7} moveId="31" />
                ) : purchase ? (
                  <PurchaseOrderPageClient organizationId={7} orderId="12" />
                ) : (
                  <SaleOrderPageClient organizationId={7} orderId="12" />
                )}
              </CurrencyFormatProvider>
            </RBACProvider>
          </ErpSessionProvider>
        </I18nProvider>
      </QueryClientProvider>
    </LumiereApiProvider>
  )
}
