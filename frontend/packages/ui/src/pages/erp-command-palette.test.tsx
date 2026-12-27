import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { recentCommandsStorageKey } from "../lib/recent-commands"
import { WorkspaceProfileProvider } from "../lib/workspace-profile-context"
import { isWorkspaceSurfaceVisible, type WorkspaceProfile } from "../lib/workspace-profile"
import { ErpCommandPalette } from "./erp-command-palette"

const push = vi.fn()
const organizationId = 7
const hookCalls = vi.hoisted(() => ({ names: [] as string[] }))
const rbac = vi.hoisted(() => ({ denied: new Set<string>(), ready: true }))
const navigation = vi.hoisted(() => ({ hidden: new Set<string>(), company: 11 }))
const data = vi.hoisted(() => ({
  loading: false,
  failed: new Set<string>(),
  rows: {} as Record<string, unknown[]>,
}))

function rowsHook(name: string) {
  return () => {
    hookCalls.names.push(name)
    return { data: data.rows[name] ?? [], isLoading: data.loading, isError: data.failed.has(name) }
  }
}

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }))
vi.mock("@lumiere/i18n", () => {
  const t = (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key
  const value = { t }
  return { useTranslation: () => value }
})
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    organizationId,
    identity: "operator",
    activeCompanyId: navigation.company,
    activeCompanyReady: true,
    companyIds: [11, 22],
  }),
}))
vi.mock("@/lib/rbac-context", () => ({
  useRBAC: () => ({
    isAdmin: () => false,
    permissionsReady: rbac.ready,
    checkPermission: (resource: string, action: string) => ({ allowed: !rbac.denied.has(resource) && !rbac.denied.has(`${resource}:${action}`) }),
  }),
}))
vi.mock("../lib/navigation-catalog", () => ({
  buildNavGroups: (_t: unknown, options?: { workspaceProfile?: WorkspaceProfile }) => [
    {
      label: "Modules",
      items: [
        { surfaceId: "sales", label: "Sales", href: "/sales", icon: () => null, resource: "module:sales" },
        { surfaceId: "expenses", label: "Expenses", href: "/expenses", icon: () => null, resource: "module:expenses" },
        { surfaceId: "accounting", label: "Accounting", href: "/accounting", icon: () => null, resource: "module:accounting" },
        { surfaceId: "crm", label: "CRM", href: "/crm", icon: () => null, resource: "module:crm" },
        { surfaceId: "products", label: "Products", href: "/products", icon: () => null, resource: "module:inventory" },
        { surfaceId: "warehouse", label: "Warehouse", href: "/warehouse", icon: () => null, resource: "module:inventory" },
        { surfaceId: "inventory", label: "Inventory", href: "/inventory", icon: () => null, resource: "module:inventory" },
        { surfaceId: "fleet", label: "Fleet", href: "/fleet", icon: () => null, resource: "module:fleet" },
        { surfaceId: "purchasing", label: "Purchasing", href: "/purchasing", icon: () => null, resource: "module:purchasing" },
        ...["workflows", "manufacturing", "distributor", "pos", "projects", "hr", "proposals", "documents", "calendar"].map((id) => ({
          surfaceId: id, label: id, href: `/${id}`, icon: () => null,
          resource: id === "distributor" ? "module:inventory" : `module:${id}`,
        })),
        { surfaceId: "messages", label: "Messages", href: "/messages", icon: () => null, resource: "module:messages" },
      ],
    },
  ].map((group) => ({ ...group, items: group.items.filter((item) => !navigation.hidden.has(item.surfaceId) && isWorkspaceSurfaceVisible(options?.workspaceProfile ?? "full", item.surfaceId)) })),
}))
vi.mock("@lumiere/query-hooks/hooks/crm", () => ({ useContacts: rowsHook("contact") }))
vi.mock("@lumiere/query-hooks/hooks/sales", () => ({ useSaleOrders: rowsHook("sale_order") }))
vi.mock("@lumiere/query-hooks/hooks/purchasing", () => ({ usePurchaseOrders: rowsHook("purchase_order") }))
vi.mock("@lumiere/query-hooks/hooks/accounting", () => ({ useAccountMoves: rowsHook("account_move") }))
vi.mock("@lumiere/query-hooks/hooks/inventory", () => ({
  useProducts: rowsHook("product"),
  useStockPickings: rowsHook("stock_picking"),
}))
vi.mock("@lumiere/query-hooks/hooks/subscriptions", () => ({ useSubscriptions: rowsHook("subscription") }))
vi.mock("@lumiere/query-hooks/hooks/documents", () => ({ useDocuments: rowsHook("document") }))
vi.mock("@lumiere/query-hooks/hooks/fleet", () => ({ useFleetVehicles: rowsHook("fleet_vehicle") }))
vi.mock("@lumiere/query-hooks/hooks/calendar", () => ({ useCalendarEvents: rowsHook("calendar_event") }))
vi.mock("@lumiere/query-hooks/hooks/pos", () => ({
  usePosSessions: rowsHook("pos_session"),
  usePosConfigs: rowsHook("pos_config"),
}))
vi.mock("@lumiere/query-hooks/hooks/manufacturing", () => ({ useMrpProductions: rowsHook("mrp_production") }))
vi.mock("@lumiere/query-hooks/hooks/expenses", () => ({ useExpenseSheets: rowsHook("hr_expense_sheet") }))
vi.mock("@lumiere/query-hooks/hooks/projects", () => ({ useProjects: rowsHook("project_project") }))

const recordHref = (model: string, id: string) => (model === "sale_order" ? `/sales/orders/${id}` : undefined)

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", RO)
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(() => {
  push.mockReset()
  hookCalls.names.length = 0
  rbac.denied.clear()
  rbac.ready = true
  window.localStorage.clear()
  navigation.hidden.clear()
  navigation.company = 11
  data.loading = false
  data.failed.clear()
  data.rows = {
    sale_order: [
      { id: 1, name: "SO001", partnerId: 10 },
      { id: 2, name: "SO002", partnerId: 11 },
    ],
    contact: [
      { id: 10, displayName: "Zoé Acme", email: "zoe@acme.test" },
      { id: 11, displayName: "Bob" },
    ],
    product: [{ id: 5, name: "Acme Widget", defaultCode: "W-1" }],
    stock_picking: [{ id: 8, name: "ACME-TRANSFER" }],
    fleet_vehicle: [{ id: 71, name: "Acme delivery van", license_plate: "RAG 281 C" }],
    purchase_order: [{ id: 9, name: "PO-ACME" }],
  }
})

afterEach(() => cleanup())

function openPalette() {
  render(<ErpCommandPalette recordHref={recordHref} />)
  act(() => {
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
  })
}

function type(text: string) {
  fireEvent.change(screen.getByRole("combobox"), { target: { value: text } })
}

describe("Workflow discovery", () => {
  it("reports selected workflow keys only for workflow entries", () => {
    const select = vi.fn()
    render(<ErpCommandPalette onWorkflowSelect={select} recordHref={recordHref} />)
    const open = () => fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    open()
    type("count stock")
    fireEvent.click(screen.getByRole("option", { name: "Start a cycle count" }))
    expect(select).toHaveBeenLastCalledWith("cycleCount", "/warehouse?tab=cycle-wizard")
    open()
    type("SO001")
    fireEvent.click(screen.getByTestId("erp-command-palette-record-sale_order-1"))
    expect(select).toHaveBeenCalledTimes(1)
    data.rows.project_project = [{ id: 3, name: "PR-24", organizationId, companyId: 11 }]
    open()
    type("time entries PR-24")
    fireEvent.click(screen.getByTestId("erp-command-palette-record-project_project-3"))
    expect(select).toHaveBeenLastCalledWith("timeEntries", "/projects?tab=timesheets&filter=projectId%3A3")
  })

  it("counts a dismissed empty search once and ignores loading or failed searches", () => {
    const empty = vi.fn()
    render(<ErpCommandPalette onEmptySearch={empty} />)
    const toggle = () => fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    toggle()
    type("zz-no-match")
    expect(empty).not.toHaveBeenCalled()
    toggle()
    expect(empty.mock.calls).toEqual([[]])
    data.loading = true
    toggle()
    type("zz-loading")
    toggle()
    data.loading = false
    data.failed.add("sale_order")
    toggle()
    type("zz-error")
    toggle()
    expect(empty).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["count stock", "Start a cycle count", "/warehouse?tab=cycle-wizard"],
    ["review count", "Review stock counts", "/warehouse?tab=cycle-counts"],
    ["validate hours", "Review timesheets", "/projects?tab=timesheet-review"],
    ["LÁTÉ   deliveries", "Late deliveries", "/distributor?stage=overdue-dispatches"],
  ])("ranks %s first and opens the destination without record reads", (query, label, href) => {
    openPalette()
    type(query)
    const first = screen.getAllByRole("option")[0]!
    expect(first.textContent).toBe(label)
    expect(hookCalls.names).toEqual([])
    fireEvent.click(first)
    expect(push).toHaveBeenCalledWith(href)
  })

  it("remembers a generic workflow key and rechecks it against company access on reopening", () => {
    const view = render(<ErpCommandPalette />)
    const toggle = () => fireEvent.keyDown(window, { key: "k", metaKey: true })
    toggle()
    type("low stock")
    fireEvent.click(screen.getByRole("option", { name: "Low stock" }))
    expect(push).toHaveBeenCalledWith("/warehouse?tab=stock&ownerQueue=low-stock")
    expect(localStorage.getItem(localStorage.key(0)!)).toBe(JSON.stringify(["lowStock"]))
    toggle()
    expect(screen.getByRole("option", { name: "Low stock" })).toBeTruthy()
    navigation.company = 22
    view.rerender(<ErpCommandPalette />)
    expect(screen.queryByRole("option", { name: "Low stock" })).toBeNull()
    navigation.company = 11
    rbac.denied.add("stock_quant:read")
    view.rerender(<ErpCommandPalette />)
    expect(screen.queryByRole("option", { name: "Low stock" })).toBeNull()
  })
})

describe("ErpCommandPalette records", () => {
  it.each([
    ["Review proposals", "/proposals?tab=proposal-review"],
    ["Review leave", "/hr?tab=leave-review"],
    ["Review timesheets", "/projects?tab=timesheet-review"],
    ["Delivery exceptions", "/distributor?stage=to_deliver"],
    ["Manufacturing orders", "/manufacturing?tab=orders"],
    ["POS sessions", "/pos?tab=admin"],
    ["Workflow versions", "/workflows?tab=versions"],
  ])("opens the native %s queue", (label, href) => {
    openPalette()
    type(label)
    fireEvent.click(screen.getByRole("option", { name: label }))
    expect(push).toHaveBeenCalledWith(href)
  })

  it("removes review shortcuts and remembered queues after permission changes", () => {
    window.localStorage.setItem(recentCommandsStorageKey(organizationId), JSON.stringify([
      { label: "Review leave", href: "/hr?tab=leave-review" },
    ]))
    rbac.denied.add("hr_leave:approve")
    rbac.denied.add("project_timesheet:validate")
    navigation.hidden.add("proposals")
    openPalette()
    expect(screen.queryByRole("option", { name: "Review leave" })).toBeNull()
    type("review")
    for (const name of ["Review leave", "Review proposals", "Review timesheets"]) {
      expect(screen.queryByRole("option", { name })).toBeNull()
    }
  })

  it("shows distribution shortcuts for either authorized company without pack setup", () => {
    const view = render(<ErpCommandPalette open />)
    type("delivery")
    expect(screen.getByRole("option", { name: "Delivery exceptions" })).toBeTruthy()
    navigation.company = 22
    view.rerender(<ErpCommandPalette open />)
    expect(screen.getByRole("option", { name: "Delivery exceptions" })).toBeTruthy()
    navigation.company = 99
    view.rerender(<ErpCommandPalette open />)
    expect(screen.queryByRole("option", { name: "Delivery exceptions" })).toBeNull()
  })

  it("offers an invoice workspace when the company has no invoice records", () => {
    data.rows = {}
    openPalette()
    type("invoice")
    fireEvent.click(screen.getByRole("option", { name: "Customer invoices" }))
    expect(push).toHaveBeenCalledWith("/accounting?tab=invoices")
  })

  it.each(["denied", "hidden"])("omits workflow shortcuts when the parent is %s", (gate) => {
    if (gate === "denied") rbac.denied.add("module:accounting")
    else navigation.hidden.add("accounting")
    openPalette()
    type("invoice")
    expect(screen.queryByRole("option", { name: "Customer invoices" })).toBeNull()
    expect(hookCalls.names).not.toContain("account_move")
  })

  it.each(["finance-alpha", "full"] as const)("keeps deferred feature actions aligned with the %s profile", (profile) => {
    const onOpenNotebook = vi.fn()
    const onOpenJournal = vi.fn()
    const onOpenAIChat = vi.fn()
    render(<WorkspaceProfileProvider value={profile}><ErpCommandPalette open onOpenNotebook={onOpenNotebook} onOpenJournal={onOpenJournal} onOpenAIChat={onOpenAIChat} /></WorkspaceProfileProvider>)
    expect(screen.getByRole("option", { name: "nav.aiAssistant" })).toBeTruthy()
    if (profile === "finance-alpha") {
      expect(screen.queryByRole("option", { name: "Messages" })).toBeNull()
      expect(screen.queryByRole("option", { name: "nav.notebook" })).toBeNull()
      expect(screen.queryByRole("option", { name: "nav.journal" })).toBeNull()
    } else {
      expect(screen.getByRole("option", { name: "Messages" })).toBeTruthy()
      fireEvent.click(screen.getByRole("option", { name: "nav.notebook" }))
      expect(onOpenNotebook).toHaveBeenCalledOnce()
      fireEvent.click(screen.getByRole("option", { name: "nav.journal" }))
      expect(onOpenJournal).toHaveBeenCalledOnce()
    }
  })

  it("offers Inventory and searches readable records under the Finance Alpha provider", () => {
    render(<WorkspaceProfileProvider value="finance-alpha"><ErpCommandPalette recordHref={recordHref} /></WorkspaceProfileProvider>)
    act(() => { fireEvent.keyDown(window, { key: "k", ctrlKey: true }) })
    expect(screen.getByRole("option", { name: "Inventory" })).toBeTruthy()
    type("acme")
    expect(hookCalls.names).toContain("sale_order")
    expect(hookCalls.names).toContain("product")
    expect(hookCalls.names).toContain("fleet_vehicle")
    expect(hookCalls.names).toContain("stock_picking")
    expect(screen.getByTestId("erp-command-palette-record-product-5")).toBeTruthy()
    expect(screen.getByTestId("erp-command-palette-record-fleet_vehicle-71")).toBeTruthy()
    expect(screen.getByTestId("erp-command-palette-record-stock_picking-8")).toBeTruthy()
    expect(screen.getByTestId("erp-command-palette-record-sale_order-1")).toBeTruthy()
    fireEvent.click(screen.getByTestId("erp-command-palette-record-product-5"))
    expect(push).toHaveBeenCalledWith("/products?tab=products&filter=id%3A5")
  })

  it("does not discover warehouse records through Products' shared inventory permission", () => {
    navigation.hidden.add("warehouse")
    render(<WorkspaceProfileProvider value="finance-alpha"><ErpCommandPalette open recordHref={recordHref} /></WorkspaceProfileProvider>)
    type("acme")
    expect(hookCalls.names).toContain("product")
    expect(hookCalls.names).not.toContain("stock_picking")
    expect(screen.queryByTestId("erp-command-palette-record-stock_picking-8")).toBeNull()
  })

  it("uses Warehouse for transfer results without a canonical detail URL", () => {
    render(<WorkspaceProfileProvider value="finance-alpha"><ErpCommandPalette open recordHref={recordHref} /></WorkspaceProfileProvider>)
    type("transfer")
    fireEvent.click(screen.getByTestId("erp-command-palette-record-stock_picking-8"))
    expect(push).toHaveBeenCalledWith("/warehouse?tab=transfers&filter=id%3A8")
  })

  it("opens from the workspace search control and keeps shortcut and navigation state synchronized", () => {
    function WorkspaceSearch() {
      const [open, setOpen] = useState(false)
      return <>
        <button onClick={() => setOpen(true)}>Search workspace</button>
        <output data-testid="palette-open">{String(open)}</output>
        <ErpCommandPalette open={open} onOpenChange={setOpen} recordHref={recordHref} />
      </>
    }
    render(<WorkspaceSearch />)
    fireEvent.click(screen.getByRole("button", { name: "Search workspace" }))
    const dialog = screen.getByRole("dialog", {
      name: "Command Palette",
      description: "Search modules, quick actions and records",
    })
    expect(within(dialog).getByRole("heading", { name: "Command Palette" })).toBeTruthy()
    expect(screen.getByRole("combobox")).toBeTruthy()
    type("so00")
    fireEvent.click(screen.getByTestId("erp-command-palette-record-sale_order-1"))
    expect(push).toHaveBeenCalledWith("/sales/orders/1")
    expect(screen.getByTestId("palette-open").textContent).toBe("false")
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    expect(screen.getByTestId("palette-open").textContent).toBe("true")
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("")
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    expect(screen.getByTestId("palette-open").textContent).toBe("false")
  })

  it("reports failed reads instead of claiming no results or displaying stale rows", () => {
    data.failed.add("sale_order")
    openPalette()
    type("so00")
    expect(screen.getByTestId("erp-command-palette-records-error")).toBeTruthy()
    expect(screen.queryByTestId("erp-command-palette-record-sale_order-1")).toBeNull()
    expect(screen.queryByText("No results found.")).toBeNull()
  })

  it("keeps healthy model results when another model fails", () => {
    data.failed.add("purchase_order")
    openPalette()
    type("acme")
    expect(screen.getByTestId("erp-command-palette-records-error")).toBeTruthy()
    expect(screen.getByTestId("erp-command-palette-record-product-5")).toBeTruthy()
  })

  it("does not search other records using stale partner names after contacts fail", () => {
    data.failed.add("contact")
    openPalette()
    type("bob")
    expect(screen.queryByTestId("erp-command-palette-record-sale_order-2")).toBeNull()
    expect(screen.getByTestId("erp-command-palette-records-error")).toBeTruthy()
  })

  it("reads no record table while closed or with a one-character query", () => {
    render(<ErpCommandPalette recordHref={recordHref} />)
    expect(hookCalls.names).toEqual([])
    act(() => {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    expect(screen.getByRole("combobox")).toBeTruthy()
    type("a")
    expect(hookCalls.names).toEqual([])
  })

  it("groups matches by model and navigates to the record page", () => {
    openPalette()
    type("so00")
    expect(screen.getByText("Sales orders")).toBeTruthy()
    fireEvent.click(screen.getByTestId("erp-command-palette-record-sale_order-1"))
    expect(push).toHaveBeenCalledWith("/sales/orders/1")
  })

  it("finds contacts by accent-free email/name and uses the tab filter for models without a page", () => {
    openPalette()
    type("zoe")
    fireEvent.click(screen.getByTestId("erp-command-palette-record-contact-10"))
    expect(push).toHaveBeenCalledWith("/crm?tab=contacts&filter=id%3A10")
  })

  it("matches a record by its partner name", () => {
    openPalette()
    type("bob")
    expect(screen.getByTestId("erp-command-palette-record-sale_order-2")).toBeTruthy()
    expect(screen.queryByTestId("erp-command-palette-record-sale_order-1")).toBeNull()
  })

  it("skips models the user cannot read", () => {
    rbac.denied.add("module:purchasing")
    openPalette()
    type("acme")
    expect(screen.getByTestId("erp-command-palette-record-product-5")).toBeTruthy()
    expect(screen.queryByTestId("erp-command-palette-records-purchase_order")).toBeNull()
    expect(hookCalls.names).not.toContain("purchase_order")
  })

  it("caps each model at five results", () => {
    data.rows.sale_order = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `SO-${i + 1}` }))
    openPalette()
    type("so-")
    expect(screen.getAllByTestId(/^erp-command-palette-record-sale_order-/)).toHaveLength(5)
  })

  it("shows a loading state, then the empty state", () => {
    data.loading = true
    data.rows = {}
    openPalette()
    type("nomatch")
    expect(screen.getByTestId("erp-command-palette-records-loading")).toBeTruthy()
    expect(screen.queryByText("No results found.")).toBeNull()
    cleanup()
    data.loading = false
    openPalette()
    type("nomatch")
    expect(screen.queryByTestId("erp-command-palette-records-loading")).toBeNull()
    expect(screen.getByText("No results found.")).toBeTruthy()
  })

  it("still lists modules when the query is short", () => {
    openPalette()
    expect(screen.getByText("Sales")).toBeTruthy()
  })
})

describe("ErpCommandPalette Quick Create", () => {
  it.each([
    ["New customer invoice", "/accounting?tab=invoices&create=1"],
    ["New vendor bill", "/accounting?tab=bills&create=1"],
    ["New expense", "/expenses?tab=expenses&create=1"],
    ["New sales order", "/sales?tab=orders&create=1"],
    ["New journal entry", "/accounting?tab=journal-entries&create=journal-entry"],
    ["New blanket order", "/purchasing?tab=blanket-orders&create=blanket-order"],
  ])("routes %s without remembering it as navigation", (label, href) => {
    openPalette()
    fireEvent.click(screen.getByRole("option", { name: label }))
    expect(push).toHaveBeenCalledWith(href)
    expect(window.localStorage.getItem(recentCommandsStorageKey(organizationId))).toBeNull()
  })

  it("filters record-level denials and stale create recents", () => {
    rbac.denied.add("account_move:create")
    rbac.denied.add("sale_order:read")
    rbac.denied.add("purchase_order:create")
    window.localStorage.setItem(recentCommandsStorageKey(organizationId), JSON.stringify([
      { label: "Old invoice action", href: "/accounting?create=1&tab=invoices" },
      { label: "Old order action", href: "/sales?tab=orders&create=1" },
      { label: "Previously opened sales", href: "/sales?tab=orders" },
    ]))
    openPalette()
    expect(screen.queryByRole("option", { name: "New customer invoice" })).toBeNull()
    expect(screen.queryByRole("option", { name: "New vendor bill" })).toBeNull()
    expect(screen.queryByRole("option", { name: "New journal entry" })).toBeNull()
    expect(screen.queryByRole("option", { name: "New blanket order" })).toBeNull()
    expect(screen.queryByRole("option", { name: "New sales order" })).toBeNull()
    expect(screen.queryByRole("option", { name: "Old invoice action" })).toBeNull()
    expect(screen.queryByRole("option", { name: "Old order action" })).toBeNull()
    expect(screen.getByRole("option", { name: "Previously opened sales" })).toBeTruthy()
    expect(screen.getByRole("option", { name: "New expense" })).toBeTruthy()
  })

  it("waits for permissions before offering create actions", () => {
    rbac.ready = false
    openPalette()
    expect(screen.queryByRole("option", { name: "New expense" })).toBeNull()
  })
})

describe("ErpCommandPalette record commands", () => {
  it("allows a web-only command to own its lookup without falling back to other record sources", () => {
    render(<ErpCommandPalette open renderWorkflowResults={({ query }) =>
      query.startsWith("review proposal ") ? <div role="status">Checking proposal</div> : null
    } />)
    type("review proposal P-17")
    expect(screen.getByText("Checking proposal")).toBeTruthy()
    expect(hookCalls.names).toEqual([])
    type("SO001")
    expect(screen.queryByText("Checking proposal")).toBeNull()
    expect(screen.getByTestId("erp-command-palette-record-sale_order-1")).toBeTruthy()
  })

  it.each([
    ["service VAN-12", "fleet_vehicle", { license_plate: "VAN-12" }, "/fleet/vehicles/42?tab=service"],
    ["inspect VAN-12", "fleet_vehicle", { licensePlate: "VAN-12" }, "/fleet/vehicles/42?tab=inspections"],
    ["time entries PR-24", "project_project", { name: "PR-24" }, "/projects?tab=timesheets&filter=projectId%3A42"],
    ["quality check MO-42", "mrp_production", { origin: "Source" }, "/manufacturing/orders/42?tab=workorders"],
    ["versions contract A", "document", { name: "Contract A" }, "/documents/42?tab=versions"],
    ["reschedule site visit", "calendar_event", { name: "Site visit" }, "/calendar/events/42"],
  ] as const)("opens %s using only the relevant model", (query, model, fields, href) => {
    data.rows[model] = [{ ...fields, id: 42, organizationId, companyId: 11 }]
    openPalette()
    type(query)
    expect(new Set(hookCalls.names)).toEqual(new Set([model]))
    fireEvent.click(screen.getByTestId(`erp-command-palette-record-${model}-42`))
    expect(push).toHaveBeenCalledWith(href)
    expect(window.localStorage.getItem(recentCommandsStorageKey(organizationId))).toBeNull()
  })

  it("checks the active register company before offering a session review", () => {
    data.rows.pos_config = [{ id: 1, organizationId, companyId: 11 }, { id: 2, organizationId, companyId: 22 }]
    data.rows.pos_session = [
      { id: 3, name: "POS-07", configId: 2, organizationId },
      { id: 4, name: "POS-07", configId: 1, organizationId },
    ]
    openPalette()
    type("close POS-07")
    expect(new Set(hookCalls.names)).toEqual(new Set(["pos_session", "pos_config"]))
    expect(screen.queryByTestId("erp-command-palette-record-pos_session-3")).toBeNull()
    fireEvent.click(screen.getByTestId("erp-command-palette-record-pos_session-4"))
    expect(push).toHaveBeenCalledWith("/pos/sessions/4")
  })

  it("ranks the exact reference first and drops rows outside the active scope", () => {
    const project = { organizationId, companyId: 11, name: "PR-24" }
    data.rows.project_project = [
      { ...project, id: 1, name: "PR-240" },
      { ...project, id: 2, companyId: 22 },
      { ...project, id: 3, organizationId: 8 },
      { ...project, id: 4 },
      { ...project, id: "4" },
    ]
    const { rerender } = render(<ErpCommandPalette open />)
    type("time entries PR-24")
    expect(screen.getAllByTestId(/^erp-command-palette-record-project_project-/).map((el) => el.dataset.testid))
      .toEqual(["erp-command-palette-record-project_project-4", "erp-command-palette-record-project_project-1"])
    navigation.company = 22
    rerender(<ErpCommandPalette open />)
    expect(screen.queryByTestId("erp-command-palette-record-project_project-4")).toBeNull()
  })

  it.each([
    ["time entries PR-24", "project_timesheet:read"],
    ["service VAN-12", "fleet_vehicle:read"],
    ["inspect VAN-12", "fleet_inspection:read"],
    ["close POS-07", "pos_session:close"],
    ["reschedule site visit", "calendar_event:write"],
  ])("skips unauthorized %s reads", (query, permission) => {
    rbac.denied.add(permission)
    openPalette()
    type(query)
    expect(hookCalls.names).toEqual([])
  })

  it("uses the expense sheet permission for the expense report route", () => {
    rbac.denied.add("expense_sheet:read")
    openPalette()
    type("travel")
    expect(hookCalls.names).not.toContain("hr_expense_sheet")
  })

  it("rechecks the action grant before opening an existing result", () => {
    data.rows.fleet_vehicle = [{ id: 7, organizationId, companyId: 11, licensePlate: "VAN-12" }]
    openPalette()
    type("service VAN-12")
    rbac.denied.add("fleet_service_record:read")
    fireEvent.click(screen.getByTestId("erp-command-palette-record-fleet_vehicle-7"))
    expect(push).not.toHaveBeenCalled()
  })
})
