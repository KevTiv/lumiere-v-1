import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useImportDuplicateReview } from "../../../../web/lib/use-import-duplicate-review"
import { wizardEntityByKey } from "../../../../web/lib/import-entities"

const { catalog } = vi.hoisted(() => ({
  catalog: {
    data: [{ id: 21n, name: "Poulet" }],
    isError: false,
    refetch: vi.fn(),
  },
}))
vi.mock("@lumiere/query-hooks/hooks/crm", () => ({ useContacts: () => ({ data: [] }) }))
vi.mock("@lumiere/query-hooks/hooks/inventory", () => ({ useProducts: () => catalog }))
const preview = {
  target_entity: "product",
  rows: [{ name: "Poulet" }],
  validation_errors: [],
  warnings: [],
  safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
}
const product = wizardEntityByKey("product")!
const mapping = { name: "name" }

afterEach(() => {
  cleanup()
  catalog.data = [{ id: 21n, name: "Poulet" }]
  catalog.isError = false
  catalog.refetch.mockClear()
})

it("requires a choice for a name and discards it when another candidate appears", () => {
  const { result, rerender } = renderHook(() =>
    useImportDuplicateReview(7n, product, preview, mapping),
  )
  expect(result.current.pending).toBe(1)
  expect(result.current.skipped).toBe(0)
  act(() => result.current.select(0, "update"))
  expect(result.current.pending).toBe(1)
  act(() => result.current.select(0, "skip"))
  expect(result.current.skipped).toBe(1)
  catalog.data = [...catalog.data, { id: 43n, name: "Poulet" }]
  rerender()
  expect(result.current.rows[0]?.match.candidateIds).toEqual(["21", "43"])
  expect(result.current.skipped).toBe(0)
  expect(result.current.pending).toBe(1)
  act(() => result.current.select(0, "import"))
  expect(result.current.pending).toBe(0)
})

it("treats a failed catalog as unavailable and never reuses a previous decision after retry", () => {
  const { result, rerender } = renderHook(() =>
    useImportDuplicateReview(7n, product, preview, mapping),
  )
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
  const { result } = renderHook(() => useImportDuplicateReview(7n, product, null, mapping))
  expect(result.current.unavailable).toBe(false)
  expect(result.current.rows).toEqual([])
})
