import { chooseSelectValue, installSelectDomShims } from "@lumiere/ui/components/select-test-utils"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import { ModuleBackfillAction } from "../../../../web/lib/module-backfill-action"
import type { ReviewDetail, ReviewRow } from "../../../../web/lib/import-review-model"
import type { ShopSaleProductCandidate } from "../../../../web/lib/module-backfill-record"

const { apiFetch, access } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  access: { admin: true, companyId: 3, identity: "0xABC" },
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: true, isAdmin: () => access.admin }),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    organizationId: 7,
    activeCompanyId: access.companyId,
    companyIds: [3, 4],
    identity: access.identity,
    activeCompanyReady: true,
  }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === "moduleRecords.companyCatalogProductWording")
        return `Company wording · ${values?.product} · Revision ${values?.revision}`
      if (key === "productVocabulary.evidence")
        return `Product #${values?.product} at revision ${values?.revision}`
      return key
    },
  }),
}))

const term = "Wholle chicken"
const candidate: ShopSaleProductCandidate = {
  productId: "9007199254740995",
  name: "Whole chicken",
  sku: "0004",
  reason: "similar_wording",
}
const entry = { term: "WHOLLE  CHICKEN", productId: candidate.productId, label: candidate.name }
const dictionary = { companyId: "3", organizationId: "7", revision: 12, entries: [entry] }
const endpoint = "/api/import-product-vocabulary?companyId=3"
const approved = "Company wording · Whole chicken · 0004 · Revision 12"

function sale(id = "711", label = term): ReviewRow {
  return {
    id,
    revision: 3,
    state: "confirmed",
    values: { product_label: label },
    reason: null,
    reviewedBy: "abc",
    reviewedAt: null,
    source: {
      key: id,
      label,
      issue: "Confirm the product",
      source: { file: "history.csv", row: 1, sha256: "a".repeat(64) },
      fields: [
        {
          key: "product_label",
          label: "Product",
          kind: "text",
          sourceValue: label,
          required: true,
        },
      ],
      proposed: { product_label: label },
    },
  }
}

function mount(
  items: ReviewRow[] = [sale()],
  candidates: ShopSaleProductCandidate[] = [candidate],
  snapshot = dictionary,
) {
  const previews: unknown[] = []
  apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === endpoint) return Response.json(snapshot)
    if (url !== "/api/import-reviews/71/module-backfill") throw new Error("Unexpected request")
    const request = JSON.parse(String(init?.body))
    previews.push(request)
    return Response.json({
      results: items.map(({ id }, index) =>
        request.rows[index].productId
          ? {
              itemId: id,
              status: "ready",
              digest: "a".repeat(64),
              facts: { amount: "20", currency: "RWF" },
            }
          : { itemId: id, status: "held", productCandidates: candidates },
      ),
    })
  })
  const client = new QueryClient()
  function view() {
    const detail: ReviewDetail = {
      id: "71",
      title: "Shop sales",
      targetEntity: "source_observation",
      sourceFile: "history.csv",
      items,
      history: [],
      reviewOperations: [
        {
          key: "shop_sales_backfill",
          version: 1,
          label: "Shop sales",
          destination: "/sales",
          itemIds: items.map((row) => row.id),
          reviewedRecord: { dispatch: "shop_sales", inputs: [], previewFields: [] },
        },
      ],
    }
    return (
      <QueryClientProvider client={client}>
        <ModuleBackfillAction
          detail={detail}
          organizationId={7}
          companyId={3}
          actor="abc"
          taskId={"a".repeat(32)}
          disabled={false}
        />
      </QueryClientProvider>
    )
  }
  const { rerender } = render(view())
  const preview = () => fireEvent.click(screen.getByText("Preview shop sales"))
  preview()
  return { previews, preview, refresh: () => rerender(view()) }
}

afterEach(() => {
  cleanup()
  apiFetch.mockReset()
  Object.assign(access, { admin: true, companyId: 3, identity: "0xABC" })
})

const opened = async () => {
  installSelectDomShims()
  fireEvent.keyDown((await screen.findAllByRole("combobox"))[0]!, { key: "Enter" })
}
const closed = () => fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" })
const undecided = () =>
  screen.getAllByRole("combobox").filter((picker) => picker.textContent === "moduleRecords.chooseCatalogMatch")
/** Pickers that still offer the product as similar wording, not as approved wording. */
const similar = () =>
  screen.getAllByRole("combobox").filter((picker) => {
    installSelectDomShims()
    fireEvent.keyDown(picker, { key: "Enter" })
    const found = screen.queryByRole("option", { name: "moduleRecords.similarCatalogProductWording" })
    closed()
    return found !== null
  })

it("shows exact company wording without applying it, then previews only the chosen catalog ID", async () => {
  const row = sale()
  const { previews, preview, refresh } = mount([row])
  await opened()
  await screen.findByRole("option", { name: approved })
  expect(screen.getAllByRole("option")).toHaveLength(2)
  closed()
  const picker = screen.getByRole("combobox")
  expect(undecided()).toHaveLength(1)
  expect(screen.getByText("Product #9007199254740995 at revision 12")).toBeTruthy()
  expect(apiFetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ cache: "no-store" }))
  expect(previews).toEqual([
    { companyId: 3, module: "shop_sales", preview: true, rows: [{ itemId: row.id, revision: 3 }] },
  ])
  chooseSelectValue(picker, candidate.productId)
  expect(screen.queryByText(/Save and verify/)).toBeNull()
  expect(apiFetch).toHaveBeenCalledTimes(2)
  preview()
  await screen.findByText(/Save and verify 1 records/)
  expect(previews[1]).toEqual({
    companyId: 3,
    module: "shop_sales",
    preview: true,
    rows: [{ itemId: row.id, revision: 3, productId: candidate.productId }],
  })
  expect(apiFetch).toHaveBeenCalledTimes(3)
  row.revision++
  refresh()
  expect(screen.queryByRole("combobox")).toBeNull()
  expect(screen.queryByText(/Save and verify/)).toBeNull()
})

it("keeps pinned, edited, unidentified and conflicting rows out of live wording", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => sale(String(711 + i)))
  rows[1]!.source.productVocabulary = { productId: "55", terms: [term], revision: 1 }
  rows[2]!.values.product_label = "Half chicken"
  rows[3]!.source.proposed.product_label = null
  rows[4]!.state = "needs_review"
  rows[5]!.source.fields.push({
    key: "barcode",
    kind: "text",
    sourceValue: "002",
    label: "Code",
    required: false,
  })
  rows[6]!.values.internal_reference = "0009"
  mount(rows)
  await opened()
  await screen.findByRole("option", { name: approved })
  closed()
  expect(similar()).toHaveLength(6)
  expect(apiFetch).toHaveBeenCalledTimes(2)
})

it.each([
  ["ambiguous", [candidate, { ...candidate, productId: "11" }]],
  ["variant", [{ ...candidate, variantId: "99" }]],
  ["pack", [{ ...candidate, name: "Whole chicken 2 kg" }]],
  ["ordinary catalog", [{ ...candidate, reason: undefined }]],
] as const)("never fetches company wording for %s choices", async (_, options) => {
  mount([sale()], [...options])
  await screen.findByRole("combobox")
  expect(apiFetch).toHaveBeenCalledTimes(1)
})

it("does not fetch for non-admins or a different actor or company, and hides prior evidence on scope change", async () => {
  access.admin = false
  const { refresh } = mount()
  await screen.findByRole("combobox")
  access.admin = true
  access.companyId = 4
  refresh()
  access.companyId = 3
  access.identity = "other"
  refresh()
  expect(apiFetch).toHaveBeenCalledTimes(1)
  access.identity = "0xABC"
  refresh()
  await opened()
  await screen.findByRole("option", { name: approved })
  access.admin = false
  refresh()
  expect(screen.queryByRole("option", { name: approved })).toBeNull()
  expect(screen.queryByText(/at revision/)).toBeNull()
})

it("shows an unavailable status on duplicate dictionary terms and preserves manual choices", async () => {
  mount([sale()], [candidate], {
    ...dictionary,
    entries: [entry, { ...entry, term, productId: "56" }],
  })
  await screen.findByText("productVocabulary.unavailable")
  expect(undecided()).toHaveLength(1)
  expect(similar()).toHaveLength(1)
})

it("never marks a renamed product or a different product ID", async () => {
  const rows = [sale(), sale("712", "Whole chickens"), sale("713", "Chicken whole")]
  mount(rows, [candidate], {
    ...dictionary,
    entries: [
      entry,
      { ...entry, term: "Whole chickens", label: "Renamed" },
      { ...entry, term: "Chicken whole", productId: "42" },
    ],
  })
  await opened()
  await screen.findByRole("option", { name: approved })
  closed()
  expect(similar()).toHaveLength(2)
})
