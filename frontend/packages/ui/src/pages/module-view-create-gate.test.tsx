import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { StrictMode, type ReactNode } from "react"
import type { FormModalProps } from "../forms/form-modal"
import type { RuntimeFormModalProps } from "../forms/runtime-form-modal"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { EntityViewConfig } from "../lib/entity-view-types"
import { useRBAC } from "../lib/rbac-context"
import type { ModuleConfig } from "../lib/module-types"
import type { PolicyRule, Role, User } from "../lib/rbac-types"
import { RBACProvider } from "../lib/rbac-context"

const navigation = vi.hoisted(() => ({ pathname: "/sales", search: "", replace: vi.fn(), push: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ replace: navigation.replace, push: navigation.push }),
  useSearchParams: () => new URLSearchParams(navigation.search),
}))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => ({ companyIds: [1] }) }))
vi.mock("@lumiere/query-hooks/ai-ui-context", () => ({
  buildEntitySelection: vi.fn(),
  resolveAiEntityType: () => "sale_order",
}))
vi.mock("@lumiere/query-hooks/erp-ai-selection-context", () => ({
  useErpAiSelectionReporter: () => null,
  useErpAiSelectionState: () => ({ selection: null }),
}))
vi.mock("../lib/module-url-filters", () => ({
  useModuleUrlFilters: () => ({}),
  useClearModuleUrlFilter: () => vi.fn(),
}))
vi.mock("../entity-views/entity-view", () => ({
  EntityView: ({ headerAction, isLoading, config }: { headerAction?: ReactNode; isLoading?: boolean; config: EntityViewConfig }) => {
    const { checkPermission } = useRBAC()
    const empty = config.view.mode === "table" ? config.view.emptyState : undefined
    const allowed = !empty?.permission || checkPermission(empty.permission.resource, empty.permission.action).allowed
    return <div data-testid="entity-view" data-loading={String(isLoading)}>{headerAction}{empty?.onAction && allowed ? <button data-testid="empty-create" onClick={empty.onAction}>{empty.actionLabel}</button> : null}</div>
  },
}))
vi.mock("../entity-views/entity-record-sheet", () => ({ EntityRecordSheet: () => null }))
vi.mock("../forms/form-modal", () => ({
  FormModal: ({ open, renderPreview }: FormModalProps) => open
    ? <div data-testid="create-form">{renderPreview?.({ name: "Draft order" })}</div>
    : null,
}))
vi.mock("../forms/runtime-form-modal", () => ({
  RuntimeFormModal: ({ open, renderPreview }: RuntimeFormModalProps) => open
    ? <div data-testid="create-form">{renderPreview?.({ name: "Draft order" })}</div>
    : null,
}))
vi.mock("./dashboard-grid", () => ({ DashboardGrid: () => <div data-testid="legacy-dashboard-grid" /> }))
vi.mock("./dashboard-header", () => ({ DashboardHeader: ({ timeRange, onExport, primaryAction }: { timeRange?: string; onExport?: () => void; primaryAction?: ReactNode }) => <header data-testid="dashboard-header-contract" data-time-range={timeRange ?? "none"} data-has-export={String(Boolean(onExport))}>{primaryAction}</header> }))
vi.mock("../lib/export-dashboard-png", () => ({ exportDashboardToPng: vi.fn() }))

import type { ModuleDataState } from "../lib/module-data-state"

import { ModuleView } from "./module-view"

const user: User = {
  id: "u1", email: "u@x.io", name: "U", roles: ["r1"], status: "active", createdAt: "", updatedAt: "",
}
const rule = (resource: string, action: PolicyRule["action"]): PolicyRule => ({
  id: `${resource}-${action}`, subject: "r1", resource, action, effect: "allow",
})
const role = (permissions: PolicyRule[]): Role => ({
  id: "r1", name: "Clerk", description: "", color: "blue", permissions, createdAt: "", updatedAt: "",
})

const config: ModuleConfig = {
  id: "sales",
  title: "Sales",
  tabs: [
    {
      id: "orders",
      label: "Orders",
      type: "entity",
      entityConfig: { view: { mode: "table", rowKey: "id", columns: [] } } as never,
      createForm: { title: "New order", fields: [] } as never,
      createLabel: "New Order",
      createAction: "createSaleOrder",
      createPermission: { resource: "sale_order", action: "create" },
    },
  ],
} as never

function renderView(opts: { permissions: PolicyRule[]; ready?: boolean; state?: ModuleDataState }) {
  return render(
    <RBACProvider
      initialUser={user}
      initialRoles={opts.permissions.length || opts.ready === false ? [role(opts.permissions)] : []}
      initialPolicies={[]}
      permissionsReady={opts.ready}
    >
      <ModuleView config={config} data={{ orders: [{ id: 1 }] }} dataState={opts.state ? { orders: opts.state } : undefined} />
    </RBACProvider>,
  )
}

beforeAll(() => {
  // jsdom lacks scrollIntoView, which ModuleView calls for the active tab.
  Element.prototype.scrollIntoView = vi.fn()
})

describe("ModuleView scoped dashboard composition", () => {
  const dashboardConfig: ModuleConfig = { ...config, defaultTab: "dashboard", tabs: [{ id: "dashboard", label: "Overview", type: "dashboard", sections: [] }, ...config.tabs] }
  const view = (content?: ReactNode, state?: ModuleDataState) => <RBACProvider initialUser={user} initialRoles={[role([])]} initialPolicies={[]}><ModuleView config={dashboardConfig} dashboardContent={content} dashboardTimeRange="30d" onDashboardTimeRangeChange={() => {}} dataState={state ? { dashboard: state } : undefined} /></RBACProvider>
  it("lets the scoped composition own controls and exports without also rendering legacy figures", () => {
    render(view(<div>Scoped financial overview</div>))
    expect(screen.getByText("Scoped financial overview")).toBeTruthy()
    expect(screen.queryByTestId("legacy-dashboard-grid")).toBeNull()
    expect(screen.getByTestId("dashboard-header-contract").dataset.timeRange).toBe("none")
    expect(screen.getByTestId("dashboard-header-contract").dataset.hasExport).toBe("false")
    fireEvent.click(screen.getByRole("link", { name: "Orders" }))
    expect(screen.queryByText("Scoped financial overview")).toBeNull()
    expect(screen.getByTestId("entity-view")).toBeTruthy()
  })
  it("leaves legacy dashboard rendering, controls and export available to other modules", () => {
    render(view())
    expect(screen.getByTestId("legacy-dashboard-grid")).toBeTruthy()
    expect(screen.getByTestId("dashboard-header-contract").dataset.timeRange).toBe("30d")
    expect(screen.getByTestId("dashboard-header-contract").dataset.hasExport).toBe("true")
  })
  it("honors dashboard denial before rendering custom or legacy content", () => {
    render(view(<div>Scoped financial overview</div>, { status: "denied" }))
    expect(screen.queryByText("Scoped financial overview")).toBeNull()
    expect(screen.queryByTestId("legacy-dashboard-grid")).toBeNull()
  })
})
afterEach(() => {
  cleanup()
  navigation.pathname = "/sales"
  navigation.search = ""
  window.history.replaceState(null, "", "/")
  vi.clearAllMocks()
})

describe("ModuleView workspace URL state", () => {
  const workspaceConfig: ModuleConfig = {
    id: "sales", title: "Sales", defaultTab: "dashboard",
    workspaceNav: { workspaces: [
      { id: "overview", label: "Overview", tabIds: ["dashboard"] },
      { id: "receivables", label: "Receivables", tabIds: ["invoices", "credit-control"] },
    ] },
    tabs: ["dashboard", "invoices", "credit-control"].map((id) => ({ id, label: id, type: "custom", customContent: `${id} records` })),
  }
  const view = () => <RBACProvider initialUser={user} initialRoles={[role([])]} initialPolicies={[]}><ModuleView config={workspaceConfig} /></RBACProvider>

  it("restores a secondary deep link and resets overview when history removes the tab parameter", () => {
    navigation.search = "tab=credit-control"
    const { rerender } = render(view())
    expect(screen.getByRole("tab", { name: "credit-control" }).getAttribute("aria-selected")).toBe("true")
    navigation.search = ""
    rerender(view())
    expect(screen.queryByRole("tablist")).toBeNull()
    expect(screen.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page")
    expect(screen.getByRole("tabpanel", { name: "dashboard" }).textContent).toBe("dashboard records")
    navigation.search = "tab=invoices"
    rerender(view())
    expect(screen.getByRole("tabpanel").textContent).toBe("invoices records")
  })

  it("creates canonical history entries and clears filters when entering another workspace", () => {
    navigation.search = "company=2&filter=state:posted"
    render(view())
    const link = screen.getByRole("link", { name: "Receivables" })
    expect(link.getAttribute("href")).toBe("/sales?company=2&tab=invoices")
    fireEvent.click(link)
    expect(navigation.push).toHaveBeenCalledWith("/sales?company=2&tab=invoices", { scroll: false })
    expect(navigation.replace).not.toHaveBeenCalled()
    expect(screen.getByRole("tabpanel").textContent).toBe("invoices records")
  })
})

describe("ModuleView header create button", () => {
  const testId = "module-create-sales-orders"

  it("shows the button when the user may create", () => {
    renderView({ permissions: [rule("sale_order", "create")] })
    expect(screen.getByTestId("dashboard-header-contract").contains(screen.getByTestId(testId))).toBe(true)
  })

  it("hides the button when the user lacks the create permission", () => {
    renderView({ permissions: [rule("sale_order", "read")] })
    expect(screen.queryByTestId(testId)).toBeNull()
  })

  it("keeps the button while permissions are still loading", () => {
    renderView({ permissions: [], ready: false })
    expect(screen.getByTestId(testId)).toBeTruthy()
  })
})


describe("ModuleView collection states", () => {
  it("suppresses stale rows and create actions when access is denied", () => {
    renderView({ permissions: [rule("sale_order", "create")], state: { status: "denied" } })
    expect(screen.getByRole("status").textContent).toContain("do not have access")
    expect(screen.queryByTestId("entity-view")).toBeNull()
    expect(screen.queryByTestId("module-create-sales-orders")).toBeNull()
  })

  it("shows retry instead of an empty list on failure", () => {
    const retry = vi.fn()
    renderView({ permissions: [], state: { status: "error", onRetry: retry } })
    expect(screen.queryByTestId("entity-view")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(retry).toHaveBeenCalledOnce()
  })

  it("labels a partial refresh while retaining cached records", () => {
    renderView({ permissions: [], state: { status: "partial" } })
    expect(screen.getByRole("alert").textContent).toContain("out of date")
    expect(screen.getByTestId("entity-view")).toBeTruthy()
  })

  it("forwards loading without showing a failure notice", () => {
    renderView({ permissions: [], state: { status: "loading" } })
    expect(screen.getByTestId("entity-view").getAttribute("data-loading")).toBe("true")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("leaves tab order and arrow navigation to the tab primitive", async () => {
    const twoTabs = { ...config,
      tabGroups: [{ label: "Orders workspace", tabIds: ["orders", "other"] }],
      tabs: [...config.tabs, { ...config.tabs[0]!, id: "other", label: "Other" }],
    }
    render(<RBACProvider initialUser={user} initialRoles={[role([])]} initialPolicies={[]}>
      <ModuleView config={twoTabs} />
    </RBACProvider>)
    const tabs = screen.getAllByRole("tab")
    expect(tabs[0]!.tabIndex).toBe(0)
    expect(tabs[1]!.tabIndex).toBe(-1)
    tabs[0]!.focus()
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" })
    // Base UI's composite root moves focus in a microtask after updating the highlight.
    await waitFor(() => expect(document.activeElement).toBe(tabs[1]))
    expect(tabs.every((tab) => tab.tabIndex <= 0)).toBe(true)
  })
})

describe("ModuleView dialogs follow collection availability", () => {
  it.each([false, true])("forwards the tab preview to the create dialog (runtime=%s)", (runtime) => {
    const preview = vi.fn((_tabId, values) => <output>{String(values.name)}</output>)
    render(
      <RBACProvider initialUser={user} initialRoles={[role([rule("sale_order", "create")])]} initialPolicies={[]}>
        <ModuleView
          config={config}
          runtimeForms={runtime ? { organizationId: 1 } : undefined}
          renderCreatePreview={preview}
        />
      </RBACProvider>,
    )
    fireEvent.click(screen.getByTestId("module-create-sales-orders"))
    expect(screen.getByText("Draft order")).toBeTruthy()
    expect(preview).toHaveBeenCalledWith("orders", { name: "Draft order" }, config.tabs[0]!.createForm)
  })

  it.each([false, true])("omits previews for ineligible tab forms (runtime=%s)", (runtime) => {
    const preview = vi.fn(() => <output>Unexpected preview</output>)
    render(
      <RBACProvider initialUser={user} initialRoles={[role([rule("sale_order", "create")])]} initialPolicies={[]}>
        <ModuleView
          config={config}
          runtimeForms={runtime ? { organizationId: 1 } : undefined}
          hasCreatePreview={() => false}
          renderCreatePreview={preview}
        />
      </RBACProvider>,
    )
    fireEvent.click(screen.getByTestId("module-create-sales-orders"))
    expect(screen.getByTestId("create-form")).toBeTruthy()
    expect(preview).not.toHaveBeenCalled()
  })

  it("closes an open create form when the collection becomes denied and keeps it closed on recovery", () => {
    const view = (state: ModuleDataState) => (
      <RBACProvider initialUser={user} initialRoles={[role([rule("sale_order", "create")])]} initialPolicies={[]}>
        <ModuleView config={config} data={{ orders: [{ id: 1 }] }} dataState={{ orders: state }} />
      </RBACProvider>
    )
    const { rerender } = render(view({ status: "ready" }))
    fireEvent.click(screen.getByTestId("module-create-sales-orders"))
    expect(screen.getByTestId("create-form")).toBeTruthy()
    rerender(view({ status: "denied" }))
    expect(screen.queryByTestId("create-form")).toBeNull()
    rerender(view({ status: "ready" }))
    expect(screen.getByTestId("entity-view")).toBeTruthy()
    expect(screen.queryByTestId("create-form")).toBeNull()
  })
})


describe("ModuleView opt-in create form retention", () => {
  const twoTabs: ModuleConfig = { ...config, tabs: [...config.tabs, { id: "other", label: "Other", type: "custom", customContent: "Other workspace" }] }
  const view = (activeTab: string, onOpenFormChange?: (tab: string | null) => void, state?: ModuleDataState) => (
    <RBACProvider initialUser={user} initialRoles={[role([rule("sale_order", "create")])]} initialPolicies={[]}>
      <ModuleView config={twoTabs} activeTab={activeTab} onOpenFormChange={onOpenFormChange} dataState={state ? { orders: state } : undefined} />
    </RBACProvider>
  )
  it("retains the original form and reports its workspace after navigating, then clears it on source denial", async () => {
    const onOpen = vi.fn()
    const { rerender } = render(view("orders", onOpen))
    fireEvent.click(screen.getByTestId("module-create-sales-orders"))
    expect(screen.getByTestId("create-form")).toBeTruthy()
    expect(onOpen).toHaveBeenLastCalledWith("orders")
    rerender(view("other", onOpen))
    expect(screen.getByTestId("create-form")).toBeTruthy()
    expect(screen.getByText("Other workspace")).toBeTruthy()
    expect(onOpen).toHaveBeenLastCalledWith("orders")
    rerender(view("other", onOpen, { status: "denied" }))
    await waitFor(() => expect(screen.queryByTestId("create-form")).toBeNull())
    expect(onOpen).toHaveBeenLastCalledWith(null)
  })
  it("preserves the existing unmount behavior without the opt-in callback", () => {
    const { rerender } = render(view("orders"))
    fireEvent.click(screen.getByTestId("module-create-sales-orders"))
    expect(screen.getByTestId("create-form")).toBeTruthy()
    rerender(view("other"))
    expect(screen.queryByTestId("create-form")).toBeNull()
  })
})


describe("ModuleView domain-owned static create form", () => {
  const withEmpty: ModuleConfig = { ...config, tabs: config.tabs.map((tab) => ({ ...tab, entityConfig: { view: { mode: "table", rowKey: "id", columns: [], emptyState: { title: "No orders" } } } as never })) }
  function view(opts: { allowed?: boolean; state?: ModuleDataState; runtime?: boolean; open?: (tabId: string) => void } = {}) {
    return <RBACProvider initialUser={user} initialRoles={[role([rule("sale_order", opts.allowed === false ? "read" : "create")])]} initialPolicies={[]}>
      <ModuleView config={withEmpty} data={{ orders: [] }} dataState={opts.state ? { orders: opts.state } : undefined} runtimeForms={opts.runtime ? { organizationId: 1 } : undefined} onOpenCreateForm={opts.open} />
    </RBACProvider>
  }
  it.each(["module-create-sales-orders", "empty-create"])("delegates %s once without mounting a second form", (testId) => {
    const open = vi.fn(); render(view({ open }))
    fireEvent.click(screen.getByTestId(testId))
    expect(open).toHaveBeenCalledExactlyOnceWith("orders")
    expect(screen.queryByTestId("create-form")).toBeNull()
  })
  it("preserves permission and collection gates for delegated controls", () => {
    const open = vi.fn(); const { rerender } = render(view({ open, allowed: false }))
    expect(screen.queryByTestId("module-create-sales-orders")).toBeNull()
    expect(screen.queryByTestId("empty-create")).toBeNull()
    rerender(view({ open, state: { status: "denied" } }))
    expect(screen.queryByTestId("entity-view")).toBeNull()
    expect(open).not.toHaveBeenCalled()
  })
  it.each([false, true])("preserves existing static/runtime form ownership without a static override (runtime=%s)", (runtime) => {
    const open = runtime ? vi.fn() : undefined
    render(view({ runtime, open }))
    fireEvent.click(screen.getByTestId("module-create-sales-orders"))
    expect(screen.getByTestId("create-form")).toBeTruthy()
    if (open) expect(open).not.toHaveBeenCalled()
  })
})

describe("ModuleView Quick Create", () => {
  const navigate = (href: string) => {
    const url = new URL(href, window.location.origin)
    window.history.pushState(null, "", url)
    navigation.pathname = url.pathname
    navigation.search = url.search
  }

  const view = (options: {
    state?: ModuleDataState
    readiness?: ModuleDataState
    companyId?: bigint
    module?: ModuleConfig
    open?: (tab: string) => "opened" | "unavailable"
    denied?: boolean
  } = {}) => {
    const module = options.module ?? config
    const records: Record<string, string> = { sales: "sale_order", accounting: "account_move", expenses: "hr_expense" }
    const record = records[module.id] ?? ""
    const permissions = [rule(`module:${module.id}`, "read"), rule(record, "read")]
    if (!options.denied) permissions.push(rule(record, "create"))
    return <RBACProvider initialUser={user} initialRoles={[role(permissions)]} initialPolicies={[]}>
      <ModuleView
        config={module}
        quickCreate={{ companyId: options.companyId ?? 1n, readiness: options.readiness }}
        assistantCreate={module.id === "accounting" && options.open ? { tabIds: ["invoices", "bills"], open: options.open } : undefined}
        onOpenCreateForm={module.id === "expenses" ? (tab) => options.open?.(tab) === "opened" : undefined}
        dataState={Object.fromEntries(module.tabs.map(({ id }) => [id, options.state ?? { status: "ready" }]))}
        onFormSubmit={vi.fn()}
      />
    </RBACProvider>
  }

  it("opens the standard order editor from its current route, consumes the URL and allows another command", () => {
    navigate("/sales?tab=orders")
    const { rerender } = render(view())
    expect(screen.queryByTestId("create-form")).toBeNull()

    navigate("/sales?tab=orders&create=1&filter=state:draft#orders")
    rerender(view({ state: { status: "loading" } }))
    expect(screen.queryByTestId("create-form")).toBeNull()
    expect(new URLSearchParams(window.location.search).get("create")).toBe("1")

    rerender(view())
    expect(screen.getByTestId("create-form")).toBeTruthy()
    expect(new URLSearchParams(window.location.search).get("create")).toBeNull()
    expect(new URLSearchParams(window.location.search).get("filter")).toBe("state:draft")
    expect(window.location.hash).toBe("#orders")

    // A remount is equivalent to reloading the consumed URL.
    navigate(`/sales${window.location.search}${window.location.hash}`)
    cleanup()
    render(view())
    expect(screen.queryByTestId("create-form")).toBeNull()

    navigate("/sales?tab=orders&create=1")
    cleanup()
    render(view())
    expect(screen.getByTestId("create-form")).toBeTruthy()
  })

  it.each([
    ["accounting", "invoices"],
    ["accounting", "bills"],
    ["expenses", "expenses"],
  ])("opens the %s %s domain editor exactly once after cross-route navigation", (moduleId, tab) => {
    navigate(`/${moduleId}?tab=${tab}&create=1`)
    const open = vi.fn(() => "opened" as const)
    const module = { ...config, id: moduleId, tabs: [{
      ...config.tabs[0]!,
      id: tab,
      createPermission: { resource: moduleId === "accounting" ? "account_move" : "hr_expense", action: "create" as const },
    }] }
    const { rerender } = render(view({ module, open, readiness: { status: "loading" } }))
    expect(open).not.toHaveBeenCalled()
    rerender(view({ module, open }))
    expect(open).toHaveBeenCalledExactlyOnceWith(tab)
    rerender(view({ module, open }))
    expect(open).toHaveBeenCalledOnce()
    expect(window.location.search).toBe(`?tab=${tab}`)
  })

  it.each([
    [{ denied: true }, "permission"],
    [{ readiness: { status: "error" } as const }, "unavailable"],
    [{ companyId: 0n }, "active company"],
  ])("focuses terminal feedback and consumes blocked intents", (options, reason) => {
    navigate("/sales?tab=orders&create=1")
    const wrappedView = (opts?: typeof options) => <StrictMode>{view(opts)}</StrictMode>
    const { rerender } = render(wrappedView(options))
    const notice = screen.getByRole("alert")
    expect(notice.textContent).toContain(reason)
    expect(document.activeElement).toBe(notice)
    expect(window.location.search).toBe("?tab=orders")
    rerender(wrappedView())
    expect(screen.queryByTestId("create-form")).toBeNull()
  })
})
