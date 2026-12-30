"use client"

import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { I18nProvider, useTranslation } from "@lumiere/i18n"
import { ThemeProvider } from "@lumiere/ui/components/theme-provider"
import { FieldGroup } from "@lumiere/ui/components/field"
import { POSPage } from "@lumiere/ui/pos/pos-page"
import { posProducts } from "@lumiere/ui/lib/finance-types"
import { RecordChangeHistory } from "@lumiere/ui/entity-views/record-change-history"
import { TaskBoardView } from "@lumiere/ui/tasks/task-board-view"
import { ProductLineItems } from "@lumiere/ui/proposal-workspace/product-line-items"
import { ComplianceChecklist } from "@lumiere/ui/proposal-workspace/compliance-checklist"
import { helpdeskTicketDetailForm } from "@lumiere/ui/lib/helpdesk-row-forms"
import dynamic from "next/dynamic"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { CrmMyWorkPanel } from "../../../../app/(modules)/crm/crm-my-work-panel"
import { CrmRecordActions } from "../../../../app/(modules)/crm/crm-record-actions"
import { ExpenseRecordPicker } from "../../../../app/(modules)/expenses/expense-record-picker"
import { ExpenseTextField } from "../../../../app/(modules)/expenses/expense-text-field"
import { OrgChartPanel, HrOpsQueuePanel } from "../../../../app/(modules)/hr/hr-panels"
import { createBomComponentsField } from "../../../../app/(modules)/manufacturing/bom-components-field"
import { ProjectGanttPanel } from "../../../../app/(modules)/projects/projects-panels"
import { PurchaseDiscrepancyPanel } from "../../../../app/(modules)/purchasing/purchase-discrepancy-panel"
import { BillLineCorrectionDialog } from "../../../../app/(modules)/accounting/bill-line-correction-dialog"
import { RevisionReview } from "./revision-review"
import { OpenableRows, VendorBid } from "./rows-and-dialogs"

// Only the presentation components run here. All records and interactions are local.
const noWrite = () => {}
const ready = { status: "ready" } as const
const scope = { organizationId: 1n, companyId: 2n }
const order = { ...scope, id: "42", state: "Purchase", name: "PO-0042", receiptStatus: "partial" }
const line = {
  ...scope,
  id: "7",
  orderId: order.id,
  name: "Steel bearing assembly",
  state: "Draft",
  productQty: 12500.75,
  qtyReceived: 11400.25,
  qtyInvoiced: 12000.75,
}

const Components = createBomComponentsField([
  { id: "1", label: "Steel bearing assembly", uomId: "2" },
  { id: "2", label: "Mounting bracket", uomId: "2" },
])

function Materials() {
  const [lines, setLines] = useState<unknown>([
    { productId: "1", productQty: "2", productUomId: "2", sequence: 10 },
  ])
  return (
    <Components
      field={{ id: "bomLines", name: "bomLines", type: "custom", component: Components }}
      value={lines}
      onChange={setLines}
    />
  )
}

function Register({ chooseSession = false, pending = false }) {
  const [sessionId, setSessionId] = useState(chooseSession ? "" : "1")
  const [gridMode, setGridMode] = useState<"grid" | "list">("grid")
  const [search, setSearch] = useState("")
  const [category, setCategory] = useState("All")
  const [payment, setPayment] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, number>>(chooseSession ? {} : { [posProducts[0]!.id]: 1 })
  const adjust = (id: string, delta: number) =>
    setQuantities((current) => ({ ...current, [id]: Math.max(0, (current[id] ?? 0) + delta) }))
  const cart = posProducts
    .filter((product) => quantities[product.id])
    .map((product) => {
      const quantity = quantities[product.id]!
      return { product, quantity, discountPct: 0, lineTotal: product.price * quantity }
    })
  const subtotal = cart.reduce((sum, item) => sum + item.lineTotal, 0)
  const tax = cart.reduce((sum, item) => sum + Math.round(item.lineTotal * item.product.taxRate) / 100, 0)
  const products = posProducts.filter(
    (item) =>
      (category === "All" || item.category === category) &&
      item.name.toLowerCase().includes(search.toLowerCase())
  )
  return (
    <div className="flex h-[calc(100dvh-14rem)] min-h-[32rem] min-w-0 flex-col">
      <POSPage
        cart={cart}
        filteredProducts={products}
        register={{
          sessions: [
            { id: "1", name: "Front counter" },
            { id: "2", name: "Back counter" },
          ],
          sessionId,
          setSessionId,
          paymentMethods: [
            { id: "1", label: "Cash", kind: "cash" },
            { id: "2", label: "Card", kind: "card" },
          ],
          paymentMethodsLoading: false,
          currency: "USD",
          canCharge: Boolean(sessionId) && !pending,
          isCharging: false,
          checkoutError: null,
          needsReconciliation: pending,
          pendingTotal: pending ? subtotal + tax : undefined,
          amountScale: 100,
          checkReceipt: async () => {},
          productsLoading: false,
          productsError: null,
        }}
        categories={["All", ...new Set(posProducts.map((p) => p.category))]}
        search={search}
        setSearch={setSearch}
        gridMode={gridMode}
        setGridMode={setGridMode}
        category={category}
        setCategory={setCategory}
        showPayment={payment}
        setShowPayment={setPayment}
        lastOrder={null}
        subtotal={subtotal}
        taxTotal={tax}
        total={subtotal + tax}
        addToCart={(product) => adjust(product.id, 1)}
        updateQty={adjust}
        removeItem={(id) => setQuantities((current) => ({ ...current, [id]: 0 }))}
        clearCart={() => setQuantities({})}
        handlePaymentComplete={async () => {}}
      />
    </div>
  )
}

// Keep the full rich-text form bundle out of the other fixture views.
const HelpdeskTicketDialog = dynamic(
  () =>
    import("../../../../app/(modules)/helpdesk/helpdesk-ticket-dialog").then((m) => m.HelpdeskTicketDialog),
  { ssr: false }
)

function Ticket() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const [state, setState] = useState("New")
  return (
    <QueryClientProvider client={client}>
      <HelpdeskTicketDialog
        open={open}
        onOpenChange={setOpen}
        stateTag={state}
        onSave={noWrite}
        onCloseTicket={() => setState("Closed")}
        onReopenTicket={() => setState("InProgress")}
        formConfig={helpdeskTicketDetailForm(t, {
          ticketId: "115",
          name: "Missing delivery receipt",
          description: "Confirm the delivery address.",
          stageId: "1",
          priority: "normal",
          agentIdentityHex: "",
          stateTag: state,
          stageOptions: [{ value: "1", label: "New" }],
          priorityOptions: [{ value: "normal", label: "Normal" }],
          agentOptions: [{ value: "12", label: "Alex Martin" }],
        })}
      />
    </QueryClientProvider>
  )
}

function AdvanceFields() {
  const { t } = useTranslation()
  const [employee, setEmployee] = useState("")
  return (
    <FieldGroup className="grid items-start gap-4 sm:grid-cols-2">
      <ExpenseRecordPicker
        label={t("expenses.workflowUi.employee")}
        value={employee}
        onChange={setEmployee}
        options={[{ value: "1", label: "Alex Martin" }]}
      />
      <ExpenseTextField label={t("expenses.admin.advanceName")} defaultValue="Supplier visit" />
    </FieldGroup>
  )
}

function Requirements() {
  const [complete, setComplete] = useState(false)
  return (
    <ComplianceChecklist
      proposalId={1n}
      onToggleComplete={(_, checked) => setComplete(checked)}
      rows={[
        { id: 1, proposalId: 1, title: "Proof of insurance", isComplete: complete, isRequired: true },
        { id: 2, proposalId: 1, title: "Site visit", isWaived: true },
      ]}
    />
  )
}

function BillCorrection() {
  const [client] = useState(() => new QueryClient())
  const [open, setOpen] = useState(false)
  return (
    <QueryClientProvider client={client}>
      <button type="button" onClick={() => setOpen(true)}>Correct draft bill</button>
      {open && <BillLineCorrectionDialog
        review={{
          billId: "284", lineId: "78", productId: "2", currencyId: "17", orderLineId: "7", order: "PO-1042",
          priceUnit: 10, quantity: 120, received: 114, orderPrice: 11, discount: 0,
        }}
        companyId={2n} currencyCode="USD" isPending={false}
        onClose={() => setOpen(false)} onSave={async () => {}}
      />}
    </QueryClientProvider>
  )
}

function MyWork() {
  const [client] = useState(() => new QueryClient())
  const none = { rows: [], state: ready }
  return (
    <QueryClientProvider client={client}>
      <ErpSessionProvider value={{ identity: null, connected: false }}>
        <CrmMyWorkPanel
          organizationId={1}
          companyId={2n}
          activities={none}
          opportunities={none}
          leads={none}
          contacts={none}
          canComplete={false}
          canCreateLead
          onCreateLead={noWrite}
          onOpenRecord={noWrite}
        />
      </ErpSessionProvider>
    </QueryClientProvider>
  )
}

function Preview({ view }: { view: string }) {
  const currency = useSearchParams().get("currency") ?? "USD"
  switch (view) {
    case "openable-rows":
      return <OpenableRows />
    case "vendor-bid":
      return <VendorBid />
    case "bill-correction":
      return <BillCorrection />
    case "revisions":
      return <RevisionReview />
    case "manufacturing":
      return <Materials />
    case "pos":
      return <Register />
    case "pos-choose":
      return <Register chooseSession />
    case "pos-pending":
      return <Register pending />
    case "helpdesk":
      return <Ticket />
    case "expenses":
      return <AdvanceFields />
    case "forensics":
      return (
        <RecordChangeHistory
          state="ready"
          variant="activity"
          entries={[
            {
              id: "42",
              operation: "update_product",
              changedResource: "product",
              changedRecordId: "12345678901234567",
              occurredAt: "2026-10-28T15:00:00Z",
              actorIdentity: "0123456789abcdef".repeat(4),
              changes: [{ field: "name", before: "Bearing", after: "Steel bearing assembly" }],
            },
          ]}
          onRefresh={noWrite}
        />
      )
    case "compliance":
      return <Requirements />
    case "proposals":
      return (
        <ProductLineItems
          items={["Steel bearing assembly", "Mounting bracket", "Retaining ring"].map(
            (productName, index) => ({
              id: index + 1,
              productId: index + 1,
              productName,
              quantity: 2,
              priceUnit: 125,
              discount: 5,
            })
          )}
          currencyCode={currency === "none" ? undefined : currency}
          products={[]}
          onMove={noWrite}
          onUpdate={noWrite}
          onDelete={noWrite}
        />
      )
    case "crm-work":
      return <MyWork />
    case "crm":
      return (
        <CrmRecordActions
          kind="opportunity"
          record={{ id: "1", stageName: "Proposal" }}
          context={{
            ready: true,
            canWrite: true,
            canCreateActivity: true,
            canConvertLead: true,
            busy: false,
            companyReady: true,
            stagesReady: true,
            wonStageReady: true,
            lostReasonsReady: false,
            orderSetupReady: true,
            activityTypesReady: true,
          }}
          onAction={noWrite}
        />
      )
    case "hr":
      return <HrOpsQueuePanel leavesToApprove={4} payslipsToExport={107} hrIntegrationIntentsPending={2} />
    case "directory":
      return (
        <OrgChartPanel
          departments={[
            { id: 1, name: "Operations" },
            { id: 2, name: "Field services", parentId: 1, managerId: 7 },
          ]}
          employees={[
            { id: 7, name: "Alex Martin", departmentId: 2, isActive: true, jobTitle: "Regional manager" },
          ]}
        />
      )
    case "purchasing":
      return (
        <PurchaseDiscrepancyPanel
          scope={scope}
          orders={[order]}
          lines={[line]}
          partialQueue={[order]}
          overBilledQueue={[line]}
          pickings={[]}
          bills={[]}
          states={{
            partial: ready,
            overBilled: ready,
            orders: ready,
            lines: ready,
            receipts: ready,
            bills: ready,
          }}
        />
      )
    case "projects":
      return (
        <ProjectGanttPanel
          projects={[{ id: 1, name: "Warehouse expansion" }]}
          tasks={[
            {
              id: 1,
              name: "Install shelving",
              projectId: 1,
              wbsCode: "1.2",
              kanbanState: "InProgress",
              dateDeadline: Date.UTC(2026, 10, 4) * 1000,
              plannedHours: 40,
              effectiveHours: 12,
            },
            {
              id: 2,
              name: "Check load ratings",
              projectId: 1,
              wbsCode: "1.3",
              kanbanState: "Awaiting inspection",
              dateDeadline: Date.UTC(2026, 10, 5) * 1000,
              plannedHours: 5,
              effectiveHours: 1,
            },
          ]}
        />
      )
    case "tasks":
      return (
        <TaskBoardView
          columns={[
            { id: "new", title: "To do" },
            { id: "active", title: "In progress" },
          ]}
          items={[
            {
              id: "1",
              title: "Install shelving",
              columnId: "active",
              projectId: "1",
              projectName: "Warehouse expansion",
              priority: "2",
              assignees: [{ id: "7", name: "Alex Martin" }],
              dueAt: null,
              isClosed: false,
              commentCount: 2,
              attachmentCount: 1,
              progress: 30,
            },
          ]}
          projects={[{ value: "1", label: "Warehouse expansion" }]}
          priorityLabel={() => "High"}
          onTaskClick={noWrite}
        />
      )
    default:
      throw new Error("Unknown synthetic module view")
  }
}

export default function ModuleReview() {
  const view = useSearchParams().get("view") ?? "tasks"
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  return (
    <I18nProvider language="en">
      <ThemeProvider defaultTheme="light">
        <main className="min-w-0 p-4 sm:p-8">
          <p className="mb-4 text-xs text-muted-foreground">Synthetic preview with local records only</p>
          <div data-testid="module-preview" data-hydrated={hydrated}>
            <Preview key={view} view={view} />
          </div>
        </main>
      </ThemeProvider>
    </I18nProvider>
  )
}
