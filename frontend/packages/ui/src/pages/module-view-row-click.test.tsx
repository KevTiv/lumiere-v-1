import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ModuleConfig } from "../lib/module-types"

const route = vi.hoisted(() => ({ query: "", push: vi.fn(), replace: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/crm",
  useRouter: () => ({ push: route.push, replace: route.replace }),
  useSearchParams: () => new URLSearchParams(route.query),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    identity: "operator",
    organizationId: 1,
    companyIds: [1],
    activeCompanyId: 1,
    activeCompanyReady: true,
  }),
}))
vi.mock("@lumiere/query-hooks/ai-ui-context", () => ({
  buildEntitySelection: vi.fn(),
  resolveAiEntityType: vi.fn(),
}))
vi.mock("@lumiere/query-hooks/erp-ai-selection-context", () => ({
  useErpAiSelectionReporter: () => null,
  useErpAiSelectionState: () => ({ selection: null }),
}))
vi.mock("../lib/rbac-context", () => ({
  useRBAC: () => ({ checkPermission: () => ({ allowed: true }), permissionsReady: true }),
}))
vi.mock("../components/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock("../entity-views/entity-record-sheet", () => ({
  EntityRecordSheet: ({ open, record }: { open: boolean; record: Record<string, unknown> | null }) =>
    open ? <div role="dialog" data-testid="sheet-dialog">Record {String(record?.id)}</div> : null,
}))
vi.mock("../forms/form-modal", () => ({ FormModal: () => null }))
vi.mock("../forms/runtime-form-modal", () => ({ RuntimeFormModal: () => null }))
vi.mock("./dashboard-grid", () => ({ DashboardGrid: () => null }))
vi.mock("./dashboard-header", () => ({ DashboardHeader: () => null }))
vi.mock("../lib/export-dashboard-png", () => ({ exportDashboardToPng: vi.fn() }))

import { ModuleView } from "./module-view"

const rows = [{ id: "1", name: "Acme Corp" }]

const makeConfig = (): ModuleConfig => ({
  id: "crm",
  title: "CRM",
  defaultTab: "readonly",
  tabs: [
    {
      id: "readonly",
      label: "Readonly",
      type: "entity",
      entityConfig: {
        id: "crm-readonly",
        title: "Readonly",
        view: {
          mode: "table",
          rowKey: "id",
          columns: [{ key: "name", label: "Name" }],
        },
      },
    },
    {
      id: "sheet",
      label: "With Sheet",
      type: "entity",
      entityConfig: {
        id: "crm-sheet",
        title: "With Sheet",
        view: {
          mode: "table",
          rowKey: "id",
          columns: [{ key: "name", label: "Name" }],
        },
      },
      recordSheet: {
        titleKey: "name",
        detailConfig: { mode: "detail", sections: [] },
      },
    },
  ],
})

beforeAll(() => {
  Element.prototype.scrollIntoView ??= vi.fn()
})
beforeEach(() => {
  route.query = ""
  route.push.mockReset()
  route.replace.mockReset()
})
afterEach(cleanup)

describe("ModuleView row interactivity (#24)", () => {
  it("does not style or focus rows as clickable when a tab has no recordSheet and no onRowClick", () => {
    render(<ModuleView config={makeConfig()} activeTab="readonly" data={{ readonly: rows }} />)
    const row = screen.getByTestId("entity-row-1")
    expect(row.className).not.toContain("cursor-pointer")
    expect(row.getAttribute("tabindex")).toBeNull()
  })

  it("marks rows as clickable and opens the recordSheet when a tab defines one", () => {
    render(<ModuleView config={makeConfig()} activeTab="sheet" data={{ sheet: rows }} />)
    const row = screen.getByTestId("entity-row-1")
    expect(row.className).toContain("cursor-pointer")
    expect(row.getAttribute("tabindex")).toBe("0")
    fireEvent.click(row)
    expect(screen.getByTestId("sheet-dialog").textContent).toBe("Record 1")
  })

  it("respects rowClickTabs so tabs outside the interactive set do not look clickable", () => {
    const onRowClick = vi.fn()
    render(
      <ModuleView
        config={makeConfig()}
        activeTab="readonly"
        data={{ readonly: rows }}
        onRowClick={onRowClick}
        rowClickTabs={["other-tab"]}
      />,
    )
    const row = screen.getByTestId("entity-row-1")
    expect(row.className).not.toContain("cursor-pointer")
    expect(row.getAttribute("tabindex")).toBeNull()
    fireEvent.click(row)
    expect(onRowClick).not.toHaveBeenCalled()
  })
})
