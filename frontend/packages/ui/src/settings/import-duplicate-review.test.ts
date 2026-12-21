import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { useImportDuplicateReview } from "../../../../web/lib/use-import-duplicate-review"
import { wizardEntityByKey } from "../../../../web/lib/import-entities"

const { access, apiFetch, catalog, contacts } = vi.hoisted(() => ({
  access: { admin: false, ready: true, companyId: 4097, identity: "owner" },
  apiFetch: vi.fn(),
  contacts: {
    data: [
      { id: 21n, name: "Poulet", companyId: 4097, organizationId: 7n },
      { id: 22n, name: "Poulet", companyId: 4098, organizationId: 7n },
    ],
    refetch: vi.fn(),
  },
  catalog: {
    data: [{ id: 21n, name: "Poulet", organizationId: 7n }] as {
      id: bigint
      name: string
      organizationId?: bigint
      active?: boolean
    }[],
    isError: false,
    refetch: vi.fn(),
  },
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    organizationId: 7,
    companyIds: [4097, 4098],
    activeCompanyId: access.companyId,
    identity: access.identity,
    activeCompanyReady: true,
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: access.ready, isAdmin: () => access.admin }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch }))
vi.mock("../../../../web/lib/use-import-catalog", () => ({
  useImportCatalog: (resource: string) => resource === "contacts" ? contacts : catalog,
}))
const preview = {
  target_entity: "product",
  rows: [{ name: "Poulet" }],
  validation_errors: [],
  warnings: [],
  safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
}
const product = wizardEntityByKey("product")!
const mapping = { name: "name" }

function mount(input: ImportPreviewResponse | null = preview, entity = product) {
  const client = new QueryClient()
  return renderHook(() => useImportDuplicateReview(7n, access.companyId, entity, input, mapping), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  })
}

afterEach(() => {
  cleanup()
  catalog.data = [{ id: 21n, name: "Poulet", organizationId: 7n }]
  catalog.isError = false
  catalog.refetch.mockReset()
  contacts.refetch.mockReset()
  apiFetch.mockReset()
  Object.assign(access, { admin: false, ready: true, companyId: 4097, identity: "owner" })
})

it("requires a choice for a name and discards it when another candidate appears", () => {
  const { result, rerender } = mount()
  expect(result.current.pending).toBe(1)
  expect(result.current.skipped).toBe(0)
  act(() => result.current.select(0, "update"))
  expect(result.current.pending).toBe(1)
  act(() => result.current.select(0, "skip"))
  expect(result.current.skipped).toBe(1)
  catalog.data = [...catalog.data, { id: 43n, name: "Poulet", organizationId: 7n }]
  rerender()
  expect(result.current.rows[0]?.match.candidateIds).toEqual(["21", "43"])
  expect(result.current.skipped).toBe(0)
  expect(result.current.pending).toBe(1)
  act(() => result.current.select(0, "import"))
  expect(result.current.pending).toBe(0)
})

it("treats a failed catalog as unavailable and never reuses a previous decision after retry", () => {
  const { result, rerender } = mount()
  act(() => result.current.select(0, "import"))
  catalog.isError = true
  rerender()
  expect(result.current.unavailable).toBe(true)
  expect(result.current.rows).toEqual([])
  result.current.retry()
  expect(catalog.refetch).toHaveBeenCalledOnce()
  catalog.isError = false
  rerender()
  expect(result.current.pending).toBe(1)
})

it("keeps approved source exports independent of an unavailable live catalog", () => {
  catalog.isError = true
  const { result } = mount(null)
  expect(result.current.unavailable).toBe(false)
  expect(result.current.rows).toEqual([])
})

const alias = { term: "Poulet", productId: "21", label: "Chicken" }
const snapshot = { organizationId: "7", companyId: "4097", revision: 3, entries: [alias] }
const active = { id: 21n, organizationId: 7n, active: true, name: "Chicken" }

it("only reads the vocabulary for authorized product previews", async () => {
  access.admin = true
  access.ready = false
  const { result, rerender } = mount()
  expect(result.current.vocabularyLoading).toBe(true)
  expect(apiFetch).not.toHaveBeenCalled()
  access.admin = false
  access.ready = true
  rerender()
  expect(result.current.vocabularyLoading).toBe(false)
  expect(result.current.pending).toBe(1)
  catalog.refetch.mockResolvedValueOnce({ isSuccess: true, data: catalog.data })
  expect(await result.current.revalidate()).toBe(true)
  expect(catalog.refetch).toHaveBeenCalledOnce()
  access.admin = true
  mount(null)
  mount({ ...preview, target_entity: "contact" }, wizardEntityByKey("contact")!)
  expect(apiFetch).not.toHaveBeenCalled()
})

it("checks one scoped snapshot per preview and drops choices when the revision changes", async () => {
  access.admin = true
  catalog.data = [active]
  catalog.refetch.mockResolvedValue({ isSuccess: true, data: catalog.data })
  apiFetch.mockImplementation(async () => Response.json(snapshot))
  const { result } = mount({ ...preview, rows: [{ name: "Poulet" }, { name: "  POULET " }] })
  await waitFor(() => expect(result.current.pending).toBe(2))
  expect(apiFetch).toHaveBeenCalledTimes(1)
  expect(apiFetch.mock.calls[0][0]).toBe("/api/import-product-vocabulary?companyId=4097")
  expect(result.current.rows[0].match.vocabulary).toEqual({ ...alias, revision: 3 })
  act(() => {
    result.current.select(0, "skip")
    result.current.select(1, "import")
  })
  expect(result.current.pending).toBe(0)
  await act(async () => {
    expect(await result.current.revalidate()).toBe(true)
  })
  expect(result.current.skipped).toBe(1)
  apiFetch.mockResolvedValueOnce(Response.json({ ...snapshot, revision: 4 }))
  await act(async () => {
    expect(await result.current.revalidate()).toBe(false)
  })
  await waitFor(() => expect(result.current.pending).toBe(2))
  expect(result.current.skipped).toBe(0)
  apiFetch.mockResolvedValueOnce(Response.json({ ...snapshot, revision: 5, entries: [] }))
  await act(async () => {
    expect(await result.current.revalidate()).toBe(false)
  })
  await waitFor(() => expect(result.current.rows).toEqual([]))
})

it("blocks stale catalog targets even when the term revision stays the same", async () => {
  access.admin = true
  catalog.data = [active]
  catalog.refetch.mockResolvedValue({ isSuccess: true, data: [{ ...active, active: false }] })
  apiFetch.mockImplementation(async () => Response.json(snapshot))
  const { result } = mount()
  await waitFor(() => expect(result.current.pending).toBe(1))
  act(() => result.current.select(0, "skip"))
  await act(async () => {
    expect(await result.current.revalidate()).toBe(false)
  })
})

it("distinguishes an unavailable or mismatched dictionary from an empty one", async () => {
  access.admin = true
  catalog.data = [active]
  const empty = { ...snapshot, revision: 0, entries: [] }
  apiFetch
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, organizationId: "8" }))
    .mockImplementation(async () => Response.json(empty))
  const { result } = mount()
  await waitFor(() => expect(result.current.vocabularyUnavailable).toBe(true))
  expect(await result.current.revalidate()).toBe(false)
  await act(async () => {
    await result.current.retry()
  })
  expect(result.current.rows).toEqual([])
  expect(result.current.vocabularyUnavailable).toBe(true)
  await act(async () => {
    await result.current.retry()
  })
  await waitFor(() => expect(result.current.vocabularyUnavailable).toBe(false))
  expect(result.current.rows).toEqual([])
  catalog.refetch.mockResolvedValueOnce({ isSuccess: true, data: catalog.data })
  await act(async () => {
    expect(await result.current.revalidate()).toBe(true)
  })
  expect(catalog.refetch).toHaveBeenCalledOnce()
})

it("blocks a product that gained a match after an empty preview without vocabulary access", async () => {
  catalog.data = []
  const { result, rerender } = mount()
  expect(result.current.rows).toEqual([])
  catalog.data = [{ id: 21n, name: "Poulet", organizationId: 7n }]
  catalog.refetch.mockResolvedValueOnce({ isSuccess: true, data: catalog.data })
  expect(await result.current.revalidate()).toBe(false)
  rerender()
  expect(result.current.pending).toBe(1)
  expect(apiFetch).not.toHaveBeenCalled()
})

it("clears the previous company, identity and permission evidence before another render", async () => {
  access.admin = true
  catalog.data = [active]
  apiFetch.mockImplementation(async () =>
    Response.json({ ...snapshot, companyId: String(access.companyId) }),
  )
  const { result, rerender } = mount()
  await waitFor(() => expect(result.current.pending).toBe(1))
  access.companyId = 4098
  rerender()
  expect(result.current.rows).toEqual([])
  await waitFor(() => expect(result.current.pending).toBe(1))
  expect(apiFetch.mock.calls[1][0]).toBe("/api/import-product-vocabulary?companyId=4098")
  access.identity = "admin-two"
  rerender()
  expect(result.current.rows).toEqual([])
  await waitFor(() => expect(result.current.pending).toBe(1))
  access.admin = false
  rerender()
  expect(result.current.rows).toEqual([])
  expect(apiFetch).toHaveBeenCalledTimes(3)
})

it("revalidates manual skips without a dictionary and clears decisions across actors and companies", async () => {
  const { result, rerender } = mount()
  act(() => result.current.select(0, "skip"))
  catalog.refetch.mockResolvedValueOnce({ isSuccess: true, data: [] })
  expect(await result.current.revalidate()).toBe(false)
  access.identity = "other"
  rerender()
  expect(result.current.pending).toBe(1)
  act(() => result.current.select(0, "skip"))
  access.companyId = 4098
  rerender()
  expect(result.current.pending).toBe(1)
})

it("selects only the active company's contacts and revalidates before omitting them", async () => {
  const { result, rerender } = mount({ ...preview, target_entity: "contact" }, wizardEntityByKey("contact")!)
  expect(result.current.rows[0].match.candidateIds).toEqual(["21"])
  act(() => result.current.select(0, "skip"))
  contacts.refetch.mockResolvedValueOnce({ isSuccess: true, data: [] })
  expect(await result.current.revalidate()).toBe(false)
  access.companyId = 4098
  rerender()
  expect(result.current.rows[0].match.candidateIds).toEqual(["22"])
  expect(result.current.pending).toBe(1)
})

it("blocks unscoped catalog evidence but accepts a confirmed empty list", () => {
  catalog.data = [{ id: 21n, name: "Poulet" }]
  const { result, rerender } = mount()
  expect(result.current.unavailable).toBe(true)
  catalog.data = []
  rerender()
  expect(result.current.unavailable).toBe(false)
})
