"use client"

import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { I18nProvider, useTranslation } from "@lumiere/i18n"
import { RBACProvider } from "../../../../../packages/ui/src/lib/rbac-context"
import { WorkspaceProfileProvider } from "../../../../../packages/ui/src/lib/workspace-profile-context"
import { ThemeProvider } from "../../../../../packages/ui/src/components/theme-provider"
import { EntityView } from "../../../../../packages/ui/src/entity-views/entity-view"
import { withReadOnlyStateBoard } from "../../../../../packages/ui/src/lib/entity-state-board"
import { InvoiceListView } from "../../../../../packages/ui/src/accounting-components/invoice-list-view"
import { BillsListView } from "../../../../../packages/ui/src/accounting-components/bills-list-view"
import { workflowInvoices, workflowBills, workflowCurrencies } from "../../workflow-fixtures"
import { returnJourneyScope } from "../../return-navigation-fixtures"

const rows = Array.from({ length: 40 }, (_, index) => ({ id: index + 1, name: `Synthetic order ${index + 1}`, state: index % 2 ? "Draft" : "Confirmed", amount: index + 1 }))

const longRowActionLabel = "A deliberately long row action that wraps within the viewport even with a label ending in UnbrokenActionReference".repeat(2)

const longList = (moves: typeof workflowInvoices) => [
  ...moves,
  ...Array.from({ length: 22 }, (_, index) => ({
    ...moves[0]!,
    id: String(7000 + index),
    name: `Synthetic finance record ${index + 1}`,
    invoicePartnerDisplayName: index === 0 ? "An international partner with a deliberately long name ".repeat(10) : "Short partner",
    currencyId: String(index % 2 + 1),
    amountTotal: index < 3 ? [-100.5, 0, 225.75][index] : 42,
    amountResidual: index < 3 ? [-60.5, 0, 175.75][index] : 25,
  })),
]

const invoices = longList(workflowInvoices)
const bills = longList(workflowBills)

function ToolbarExamples() {
  const { t } = useTranslation()
  const [hydrated, setHydrated] = useState(false)
  const [actedOn, setActedOn] = useState("")
  useEffect(() => setHydrated(true), [])
  const config = withReadOnlyStateBoard(t, {
    id: "toolbar-example", title: "Synthetic orders", view: {
      mode: "table", listViewKey: "toolbar-example", rowKey: "id", searchable: true, selectable: true,
      searchKeys: ["name"], allowExport: true,
      filters: [{ key: "state", label: "Status", type: "select", options: [{ value: "Draft", label: "Draft" }, { value: "Confirmed", label: "Confirmed" }] }],
      actions: [{ id: "new-order", label: "New synthetic order", variant: "default", onClick: () => {} }],
      rowActions: [{ id: "long-action", label: longRowActionLabel, onClick: (row) => setActedOn(String(row.id)) }],
      columns: [
        { key: "name", label: "Order", sortable: true, help: "Sort by the synthetic order reference." },
        { key: "state", label: "Status", type: "badge", badgeLabels: { Draft: "Draft", Confirmed: "Confirmed" } },
        { key: "amount", label: "Amount", type: "number", sortable: true },
      ],
    },
  }, { groupKey: "state", card: { titleKey: "name" }, pivot: { groupKeys: ["state"], measureKeys: ["amount"] } })
  return <main className="mx-auto min-w-0 max-w-6xl space-y-8 p-4 sm:p-6">
    <p data-testid="toolbar-disclosure" data-hydrated={hydrated}>Synthetic toolbar comparison; no ERP backend operations.</p>
    <section aria-label="Generic records"><EntityView config={config} data={rows} useCard={false} /><output data-testid="last-row-action">{actedOn}</output></section>
    <section aria-label="Customer invoices"><InvoiceListView invoices={invoices} onCreateInvoice={() => {}} onSelectInvoice={() => {}} worklistScope={returnJourneyScope} sourceState={{ status: "ready" }} currencyOptions={workflowCurrencies} /></section>
    <section aria-label="Vendor bills"><BillsListView bills={bills} onCreateBill={() => {}} onSelectBill={() => {}} worklistScope={returnJourneyScope} sourceState={{ status: "ready" }} currencyOptions={workflowCurrencies} /></section>
  </main>
}

export default function ListToolbarFixture() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return <QueryClientProvider client={client}><I18nProvider language="en"><RBACProvider useDefaultFixtures><WorkspaceProfileProvider value="finance-alpha"><ThemeProvider defaultTheme="light"><ToolbarExamples /></ThemeProvider></WorkspaceProfileProvider></RBACProvider></I18nProvider></QueryClientProvider>
}
