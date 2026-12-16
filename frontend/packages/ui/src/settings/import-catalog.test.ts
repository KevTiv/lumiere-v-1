import { cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import { useImportCatalog } from "../../../../web/lib/use-import-catalog"

const read = vi.hoisted(() => vi.fn())
vi.mock("@lumiere/query-hooks/http", () => ({ fetchQueryListState: read }))
afterEach(cleanup)

it("keeps denied or unreadable lists distinct from empty lists and scopes every read", async () => {
  const client = new QueryClient()
  read
    .mockResolvedValueOnce({ status: "unavailable", rows: [], message: "invalid" })
    .mockResolvedValueOnce({ status: "empty", rows: [] })
    .mockResolvedValueOnce({ status: "denied", rows: [], message: "forbidden" })
    .mockResolvedValueOnce({ status: "ready", rows: [{ id: "1" }] })
  const scope = { companyId: 8, identity: "a", organizationId: 7n }
  let resource: "contacts" | "products" = "contacts"
  const { result, rerender } = renderHook(() => useImportCatalog(resource, scope), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  })
  await waitFor(() => expect(result.current.isError).toBe(true))
  expect(read).toHaveBeenLastCalledWith("/api/query/contacts?companyId=8")
  scope.companyId = 9
  rerender()
  await waitFor(() => expect(result.current.data).toEqual([]))
  expect(read).toHaveBeenLastCalledWith("/api/query/contacts?companyId=9")
  scope.identity = "b"
  rerender()
  await waitFor(() => expect(result.current.isError).toBe(true))
  expect(result.current.data).toBeUndefined()
  resource = "products"
  rerender()
  await waitFor(() => expect(result.current.data).toEqual([{ id: "1" }]))
  expect(read).toHaveBeenLastCalledWith("/api/query/products")
})
