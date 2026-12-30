import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createLumiereApiClient, registerLumiereApiClient } from "../../../api-client/src/index"
import { I18nProvider } from "@lumiere/i18n"
import { QueryClient, QueryClientProvider } from "../../../query-hooks/node_modules/@tanstack/react-query"
import { useWorkflowSurface } from "../../../../web/hooks/use-workflow-surface"
import { useReplenishmentTabActions } from "../../../../web/app/(modules)/inventory/replenishment-tab-actions"
import { EntityTable } from "../entity-views/entity-table"
import type { EntityTableConfig } from "../lib/entity-view-types"
import { RBACProvider } from "../lib/rbac-context"

// Base UI's checkbox reads `PointerEvent`, which jsdom does not provide.
if (typeof globalThis.PointerEvent === "undefined") {
  Object.defineProperty(globalThis, "PointerEvent", { value: MouseEvent, configurable: true })
}

const spies = vi.hoisted(() => ({ push: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/inventory",
  useRouter: () => ({ push: spies.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("sonner", () => ({
  toast: { success: spies.success, error: spies.error, info: vi.fn() },
  Toaster: () => null,
}))
// The barrel pulls in app-only modules, so expose just the real exports used here.
vi.mock("@lumiere/ui", async () => ({
  ...(await import("../lib/workflow-toast")),
  buildModuleTabHref: (await import("../lib/dashboard-drill-down")).buildModuleTabHref,
  newReplenishmentRuleForm: () => ({}),
  mergeSelectOptionsForFields: (form: object) => form,
}))
vi.mock("@/lib/posthog-browser", () => ({ phCapture: vi.fn() }))

type Row = { id: number; [field: string]: unknown }
const PO = { id: 30, partnerRef: "RPL-9", state: "Draft" }
const PICKING = { id: 40, name: "INT-RPL-9", state: "draft" }
const EXECUTE = "execute_replenishment_rule"

/** What the server holds. `command` commits the run, or returns the reducer's rejection. */
const server = {
  denied: new Set<string>(),
  broken: new Set<string>(),
  rows: {} as { [resource: string]: Row[] },
  commands: 0,
  command: (): Response => Response.json({ ok: true }),
}

function commit(demandType: string, demandId: number | null) {
  server.rows["replenishment-rules"] = [{
    id: 9,
    lastRun: "2026-12-29T10:00:00Z",
    metadata: JSON.stringify({ demand_type: demandType, demand_id: demandId }),
  }]
  return Response.json({ ok: true })
}

function RuleTable() {
  const { configureTab } = useReplenishmentTabActions({
    orgId: 7n, operatingCompanyId: 11n, workflowSurface: useWorkflowSurface(),
    products: [], warehouses: [], locationParentOptions: [], uomFieldOptions: [],
  })
  const tab = configureTab({
    id: "replenishment", label: "Replenishment", type: "entity",
    entityConfig: { id: "rules", title: "Rules", view: { mode: "table", rowKey: "id", columns: [{ key: "id", label: "ID" }] } },
  })
  return <EntityTable config={tab.entityConfig?.view as EntityTableConfig} data={[{ id: 9 }]} />
}

async function runRule() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <I18nProvider language="en">
      <QueryClientProvider client={client}>
        <RBACProvider><RuleTable /></RBACProvider>
      </QueryClientProvider>
    </I18nProvider>,
  )
  fireEvent.click(screen.getByTestId("entity-select-row-9"))
  fireEvent.click(screen.getByTestId("entity-action-execute-replenishment-rule"))
  fireEvent.click(await screen.findByText("Confirm"))
  await waitFor(() => expect(spies.success.mock.calls.length + spies.error.mock.calls.length).toBeGreaterThan(0))
  // The button settles after every toast has been raised.
  await waitFor(() =>
    expect(screen.getByTestId("entity-action-execute-replenishment-rule").getAttribute("aria-busy")).not.toBe("true"),
  )
  expect(screen.queryByTestId("entity-action-confirm")).toBeNull()
}

beforeEach(() => {
  server.denied.clear()
  server.broken.clear()
  server.commands = 0
  server.rows = {
    "replenishment-rules": [{ id: 9, lastRun: null, metadata: null }],
    "purchase-orders": [],
    "stock-pickings": [],
  }
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    const resource = /\/api\/query\/([\w-]+)/.exec(url)?.[1]
    if (resource) {
      if (server.denied.has(resource)) return Response.json({ error: "Read permission denied" }, { status: 403 })
      if (server.broken.has(resource)) return Response.json({ error: "Unavailable" }, { status: 503 })
      return Response.json({ data: server.rows[resource] ?? [] })
    }
    if (!url.includes(EXECUTE)) throw new Error(`Unexpected request ${url}`)
    server.commands += 1
    return server.command()
  }))
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://erp.test" }))
})

afterEach(() => {
  cleanup()
  registerLumiereApiClient(null)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it("runs the rule when purchase orders cannot be read, without claiming none exist", async () => {
  server.denied.add("purchase-orders")
  server.command = () => commit("buy", 30)
  await runRule()
  expect(server.commands).toBe(1)
  expect(spies.error).not.toHaveBeenCalled()
  expect(spies.success).toHaveBeenCalledExactlyOnceWith("Done", {
    description: "A purchase order or transfer is in place, but you don't have access to view it.",
  })
  expect(spies.push).not.toHaveBeenCalled()
})

it("says that nothing was ordered when stock is sufficient", async () => {
  server.command = () => commit("none", null)
  await runRule()
  expect(server.commands).toBe(1)
  expect(spies.error).not.toHaveBeenCalled()
  expect(spies.success).toHaveBeenCalledExactlyOnceWith("Done", {
    description: "Stock is sufficient, so nothing was ordered.",
  })
  expect(spies.push).not.toHaveBeenCalled()
})

it("opens the purchase order it created", async () => {
  server.command = () => {
    server.rows["purchase-orders"] = [PO]
    return commit("buy", 30)
  }
  await runRule()
  expect(spies.error).not.toHaveBeenCalled()
  expect(spies.success).toHaveBeenCalledTimes(1)
  expect(spies.success.mock.calls[0]?.[1]).toMatchObject({ description: "1 linked record created." })
  expect(spies.push).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("filter=id%3A30"))
})

it("opens the transfer it created", async () => {
  server.command = () => {
    server.rows["stock-pickings"] = [PICKING]
    return commit("transfer", 40)
  }
  await runRule()
  expect(spies.error).not.toHaveBeenCalled()
  expect(spies.success).toHaveBeenCalledTimes(1)
  expect(spies.push).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("filter=id%3A40"))
})

it("shows a server rejection once", async () => {
  server.command = () => Response.json({ error: "Rule is not active" }, { status: 422 })
  await runRule()
  expect(server.commands).toBe(1)
  expect(spies.success).not.toHaveBeenCalled()
  expect(spies.error).toHaveBeenCalledTimes(1)
  expect(spies.error.mock.calls[0]?.[1]?.description).toContain("Rule is not active")
})

it("stops before dispatch and reports once when a list fails for another reason", async () => {
  server.broken.add("purchase-orders")
  await runRule()
  expect(server.commands).toBe(0)
  expect(spies.success).not.toHaveBeenCalled()
  expect(spies.error).toHaveBeenCalledTimes(1)
})

it("reports an unknown result when the server fails and the rule did not run", async () => {
  server.command = () => Response.json({ error: "Upstream failed" }, { status: 502 })
  await runRule()
  expect(server.commands).toBe(1)
  expect(spies.success).not.toHaveBeenCalled()
  expect(spies.error).toHaveBeenCalledTimes(1)
  expect(spies.error.mock.calls[0]?.[0]).toBe("Result unknown, check the record before retrying")
})
