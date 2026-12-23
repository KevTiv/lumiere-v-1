import React from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  ReviewVocabulary,
  useVocabularySections,
} from "../../../../web/lib/product-vocabulary-panel"

const { apiFetch, access } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  access: { admin: true, companyId: 4097, ready: true, product: "Whole chicken" },
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch }))
vi.mock("../../../../web/lib/use-company-handoff", () => ({ useCompanyHandoff: () => false }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: access.ready, isAdmin: () => access.admin }),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ identity: "owner", organizationId: 7, activeCompanyReady: true }),
}))
vi.mock("@lumiere/query-hooks/hooks/use-operating-company", () => ({
  useOperatingCompanyId: () => access.companyId,
}))
vi.mock("@lumiere/query-hooks/hooks/inventory", () => ({
  useProducts: () => ({
    data: [{ id: 21n, name: access.product, active: true, organizationId: 7n }],
    refetch: vi.fn(),
  }),
}))
vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const entry = { productId: "21", label: "Whole chicken", term: "Poulet entier" }
const snapshot = { organizationId: "7", companyId: "4097", revision: 3, entries: [entry] }
const change = {
  ...entry,
  reason: "Source confirmed",
  actor: "owner",
  createdAt: "2026-03-10T12:15:00Z",
  action: "publish",
  revision: 1,
}
const usage = { ...entry, reviewRows: 8, draftRows: 2 }
function history(
  revision: number,
  changes: (typeof change)[],
  nextBeforeRevision: number | null = null,
) {
  return Response.json({
    organizationId: "7",
    companyId: "4097",
    revision,
    changes,
    nextBeforeRevision,
    usage: revision === 3 ? [usage] : [],
  })
}
function Settings() {
  const sections = useVocabularySections(7)
  return <>{sections[0]?.content}</>
}
function mount(child: React.ReactNode) {
  const client = new QueryClient()
  return render(child, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
}

afterEach(() => {
  cleanup()
  apiFetch.mockReset()
  Object.assign(access, { admin: true, ready: true, companyId: 4097, product: "Whole chicken" })
})

it("makes no requests before permissions resolve or for non-admins", () => {
  access.ready = false
  const view = mount(<Settings />)
  access.admin = false
  access.ready = true
  view.rerender(<Settings />)
  expect(apiFetch).not.toHaveBeenCalled()
  expect(view.container.textContent).toBe("")
})

it("rechecks the company on every review and never auto-publishes a source value", async () => {
  apiFetch.mockImplementation(async () => Response.json(snapshot))
  const source = {
    key: "test",
    label: "Sale",
    issue: "Check",
    source: { file: "test.csv", row: 1, sha256: "test" },
    proposed: { observation_kind: "historical_shop_sale" },
    fields: [
      {
        key: "product_label",
        label: "Product",
        sourceValue: "POULET ENTIER",
        kind: "text" as const,
        required: true,
      },
    ],
  }
  const row = () => <ReviewVocabulary source={source} organizationId={7} companyId={4097} />
  const view = mount(row())
  expect(apiFetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText("productVocabulary.remember"))
  await screen.findByText(/Whole chicken/)
  expect(screen.queryByText("productVocabulary.revoke")).toBeNull()
  access.companyId = 4098
  view.rerender(row())
  expect(screen.queryByText(/Whole chicken/)).toBeNull()
  expect(apiFetch).toHaveBeenCalledTimes(1)
})

it("requires a reason to revoke and removes the old term after server readback", async () => {
  const revoked = { ...snapshot, revision: 4, entries: [] }
  apiFetch
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(
      history(3, [
        { ...change, revision: 3 },
        { ...change, action: "revoke", revision: 2 },
        change,
      ]),
    )
    .mockResolvedValueOnce(Response.json(revoked))
    .mockResolvedValueOnce(Response.json(revoked))
  mount(<Settings />)
  fireEvent.click(await screen.findByText(/Whole chicken/))
  await screen.findByText("productVocabulary.impact")
  const button = screen.getByText("productVocabulary.revoke") as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText("productVocabulary.reason"), {
    target: { value: "Correcting mapping" },
  })
  fireEvent.click(button)
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(4))
  expect(JSON.parse(apiFetch.mock.calls[2][1].body)).toMatchObject({
    companyId: 4097,
    expectedRevision: 3,
    productId: null,
    reason: "Correcting mapping",
    term: entry.term,
  })
  await waitFor(() => expect(screen.queryByText(/Whole chicken/)).toBeNull())
  expect(screen.getByText("productVocabulary.saved")).toBeTruthy()
})

it("pages through authorized edits and prepares restoration without mutating an existing review", async () => {
  const retired = { ...snapshot, revision: 2, entries: [] }
  apiFetch
    .mockResolvedValueOnce(Response.json(retired))
    .mockResolvedValueOnce(
      history(2, [{ ...change, revision: 2, action: "revoke", reason: "Incorrect label" }], 2),
    )
    .mockResolvedValueOnce(history(2, [change]))
    .mockResolvedValueOnce(Response.json(retired))
  mount(<Settings />)
  fireEvent.click(await screen.findByText("productVocabulary.history"))
  await screen.findByText("Incorrect label")
  fireEvent.click(screen.getByText("productVocabulary.older"))
  await screen.findByText("Source confirmed")
  expect(apiFetch.mock.calls[2][0]).toContain("beforeRevision=2")
  fireEvent.click(screen.getByText("productVocabulary.prepareRestore"))
  await screen.findByText("productVocabulary.restoreDraft")
  expect((screen.getByLabelText("productVocabulary.term") as HTMLInputElement).value).toBe(
    entry.term,
  )
  expect((screen.getByText("productVocabulary.publish") as HTMLButtonElement).disabled).toBe(true)
  const diff = screen.getByTestId("history-field-diff")
  expect(diff.textContent).toContain(entry.term)
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toContain(
    "Whole chicken · #21",
  )
  expect(diff.querySelector('[data-diff-mark="removed"]')).toBeNull()
  expect(screen.getByText(/Incorrect label/)).toBeTruthy()
  expect(screen.getByText("productVocabulary.restoreImpact")).toBeTruthy()
  expect(screen.queryByText("productVocabulary.impact")).toBeNull()
  expect(apiFetch).toHaveBeenCalledTimes(4)
  expect(apiFetch.mock.calls.every(([, options]) => !options.method)).toBe(true)
  fireEvent.change(screen.getByLabelText("productVocabulary.term"), { target: { value: "New" } })
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.queryByText(/Incorrect label/)).toBeNull()
})

const retired = { ...snapshot, revision: 2, entries: [] }
async function openRestore(latest: typeof snapshot = retired) {
  apiFetch
    .mockResolvedValueOnce(Response.json(retired))
    .mockResolvedValueOnce(history(2, [{ ...change, revision: 2, action: "revoke" }, change]))
    .mockResolvedValueOnce(Response.json(latest))
  const view = mount(<Settings />)
  fireEvent.click(await screen.findByText("productVocabulary.history"))
  fireEvent.click(await screen.findByText("productVocabulary.prepareRestore"))
  return view
}

it("rejects a term reclaimed by another product after opening history", async () => {
  await openRestore({ ...snapshot, entries: [{ ...entry, productId: "22", label: "Other" }] })
  await screen.findByText("productVocabulary.conflict")
  await screen.findByText(/Other/)
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect((screen.getByLabelText("productVocabulary.term") as HTMLInputElement).value).toBe("")
  expect(apiFetch.mock.calls.every(([, options]) => !options.method)).toBe(true)
})

it("blocks a renamed target and clears the preview when permissions change", async () => {
  const view = await openRestore()
  await screen.findByTestId("history-field-diff")
  fireEvent.change(screen.getByLabelText("productVocabulary.reason"), {
    target: { value: "Restore the confirmed alias" },
  })
  const publish = screen.getByText("productVocabulary.publish") as HTMLButtonElement
  expect(publish.disabled).toBe(false)
  access.product = "Renamed"
  view.rerender(<Settings />)
  expect(publish.disabled).toBe(true)
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.getByText("productVocabulary.conflict")).toBeTruthy()
  access.admin = false
  view.rerender(<Settings />)
  expect(view.container.textContent).toBe("")
  expect(apiFetch.mock.calls.every(([, options]) => !options.method)).toBe(true)
})

it("publishes only the reviewed mapping and new reason after confirmation", async () => {
  await openRestore()
  await screen.findByTestId("history-field-diff")
  apiFetch
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json(snapshot))
  fireEvent.change(screen.getByLabelText("productVocabulary.reason"), {
    target: { value: "Confirmed again" },
  })
  fireEvent.click(screen.getByText("productVocabulary.publish"))
  await screen.findByText("productVocabulary.saved")
  expect(JSON.parse(apiFetch.mock.calls[3][1].body)).toEqual({
    companyId: 4097,
    expectedRevision: 2,
    productId: "21",
    reason: "Confirmed again",
    term: entry.term,
    requestId: expect.stringMatching(/^[a-f0-9]{32}$/),
  })
  await waitFor(() => expect(screen.queryByTestId("history-field-diff")).toBeNull())
})

it("hides stale history when the dictionary changed between requests", async () => {
  apiFetch
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(history(1, [change]))
  mount(<Settings />)
  fireEvent.click(await screen.findByText("productVocabulary.history"))
  await screen.findByText("productVocabulary.historyUnavailable")
  expect(screen.queryByText("Source confirmed")).toBeNull()
  expect(screen.queryByText("productVocabulary.prepareRestore")).toBeNull()
})
