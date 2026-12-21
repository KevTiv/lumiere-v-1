"use client"

import { listViewStore } from "../../../../lib/list-view-store"
import { ListViewStoreContext } from "../../../../../packages/ui/src/lib/list-view-sync"
import { useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { I18nProvider, useTranslation } from "@lumiere/i18n"
import { ThemeProvider } from "../../../../../packages/ui/src/components/theme-provider"
import { RBACProvider } from "../../../../../packages/ui/src/lib/rbac-context"
import { mapBackendRolesToRoles } from "../../../../../packages/ui/src/lib/rbac-defaults"
import { WorkspaceProfileProvider } from "../../../../../packages/ui/src/lib/workspace-profile-context"
import { ModuleView } from "../../../../../packages/ui/src/pages/module-view"
import { InvoiceListView } from "../../../../../packages/ui/src/accounting-components/invoice-list-view"
import {
  financialReportsTableConfig,
  trialBalancesTableConfig,
} from "../../../../../packages/ui/src/lib/reports-entity-configs"
import type { ModuleConfig } from "../../../../../packages/ui/src/lib/module-types"
import { accountingWorkspace, reportsWorkspace } from "../../../../lib/finance-workspace-tools"

// Include open and settled records so a saved view can be verified against a mixed worklist.
function sampleInvoices(scope: { organizationId: bigint; companyId: bigint }) {
  const day = (offset: number) => ({
    microsSinceUnixEpoch: BigInt((Math.floor(Date.now() / 86_400_000) + offset) * 86_400_000) * 1000n,
  })
  return [
    { id: 188, customer: "Northstar Supply", total: 3420, due: 3420, days: 28, payment: "NotPaid" },
    { id: 187, customer: "Cedar & Co.", total: 1980, due: 0, days: 23, payment: "Paid" },
    { id: 186, customer: "Linden Studio", total: 2750, due: 950, days: 14, payment: "Partial" },
    { id: 185, customer: "Harbor Foods", total: 4650, due: 4650, days: 8, payment: "NotPaid" },
    { id: 184, customer: "Aster Market", total: 835, due: 0, days: -2, payment: "Paid" },
    { id: 183, customer: "Brookfield Trading", total: 1240, due: 380, days: -9, payment: "Partial" },
  ].map(row => ({
    ...scope, id: String(row.id), name: `INV-0${row.id}`, state: "Posted",
    paymentState: row.payment, amountTotal: row.total, amountResidual: row.due,
    invoicePartnerDisplayName: row.customer, currencyId: 9n,
    invoiceDate: day(row.days - 30), invoiceDateDue: day(row.days),
  }))
}

function Preview() {
  const { t } = useTranslation()
  const params = useSearchParams()
  const [accounting, setAccounting] = useState(params.get("module") === "accounting")
  const [limited, setLimited] = useState(false)
  const [userId, setUserId] = useState("alex")
  const [companyId, setCompanyId] = useState(7n)
  const synced = params.get("sync") === "1"
  const store = useMemo(() => synced
    ? listViewStore(userId + ":" + companyId, userId, "1", companyId.toString(), fetch)
    : null, [userId, companyId, synced])
  const scope = { organizationId: 1n, companyId }
  const roles = mapBackendRolesToRoles([
    {
      id: 1,
      name: "Finance",
      isActive: true,
      permissions: [
        "module:reports:read",
        "module:accounting:read",
        "financial_report:read",
        "financial_report:write",
        "dashboard_widget:read",
        "dashboard_widget:create",
        "payment:reconcile",
        "account_bank_statement_line:write",
        "payment:create",
        "payment:post",
        "account_move:write",
      ],
    },
  ])
  const config: ModuleConfig = accounting
    ? {
        id: "accounting",
        title: "Accounting",
        defaultTab: "invoices",
        tabs: [
          {
            id: "invoices",
            label: "Invoices",
            type: "custom",
            customContent: (
              <InvoiceListView
                worklistScope={{ ...scope, userId }}
                currencyOptions={[{ value: "9", code: "USD", label: "US Dollar" }]}
                invoices={sampleInvoices(scope)}
              />
            ),
          },
          {
            id: "bank-statements",
            label: "Bank statements",
            type: "custom",
            customContent: <p>Bank review</p>,
          },
          { id: "bills", label: "Bills", type: "custom", customContent: <p>Bill review</p> },
        ],
      }
    : {
        id: "reports",
        title: "Reports",
        defaultTab: "reports",
        tabs: [
          { id: "reports", label: "Reports", type: "entity", entityConfig: financialReportsTableConfig(t) },
          {
            id: "trial-balance",
            label: "Trial balance",
            type: "entity",
            entityConfig: trialBalancesTableConfig(t),
          },
          { id: "query-builder", label: "Widgets", type: "custom", customContent: <p>Widget builder</p> },
        ],
      }
  return (
    <main className="mx-auto max-w-7xl p-4">
      <div className="mb-5 flex flex-wrap gap-4 text-sm">
        <span>Synthetic records</span>
        <button onClick={() => setAccounting(!accounting)}>Switch module</button>
        <button onClick={() => setCompanyId(companyId === 7n ? 8n : 7n)}>Switch company</button>
        <button onClick={() => setUserId(userId === "alex" ? "sam" : "alex")}>Switch user</button>
        <button onClick={() => setLimited(!limited)}>Change permissions</button>
      </div>
      <RBACProvider
        initialUser={{
          id: userId,
          name: userId,
          email: "",
          roles: ["1"],
          status: "active",
          createdAt: "",
          updatedAt: "",
        }}
        initialRoles={roles}
        initialPolicies={
          limited
            ? [
                {
                  id: "deny",
                  subject: userId,
                  resource: "dashboard_widget",
                  action: "create",
                  effect: "deny",
                },
              ]
            : []
        }
      >
        <ListViewStoreContext.Provider value={store}>
        <ModuleView
          key={config.id}
          config={config}
          workspaceTools={
            accounting
              ? accountingWorkspace(scope, { overdue: 1, drafts: 3 })
              : reportsWorkspace(scope, { drafts: 1, generated: 1 })
          }
          dataState={{
            reports: { status: "ready" },
            invoices: { status: "ready" },
            bills: { status: "error" },
            "trial-balance": { status: limited ? "denied" : "ready" },
          }}
          data={{
            reports: [
              { id: "11", name: "March review", state: "generated" },
              { id: "12", name: "April review", state: "draft" },
            ],
            "trial-balance": [
              {
                id: "13",
                accountCode: "101",
                accountName: "Operating cash",
                openingDebit: 300,
                periodDebit: 500,
                closingDebit: 800,
              },
            ],
          }}
        />
        </ListViewStoreContext.Provider>
      </RBACProvider>
      <output data-testid="fixture-queue">{params.get("ownerQueue")}</output>
    </main>
  )
}

export default function Page() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return (
    <QueryClientProvider client={client}>
      <I18nProvider language="en">
        <WorkspaceProfileProvider value="finance-alpha">
          <ErpSessionProvider value={{ identity: null, connected: false }}>
            <ThemeProvider defaultTheme="light" storageKey="power-test">
              <Preview />
            </ThemeProvider>
          </ErpSessionProvider>
        </WorkspaceProfileProvider>
      </I18nProvider>
    </QueryClientProvider>
  )
}
