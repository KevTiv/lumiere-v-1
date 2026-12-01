// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LedgerSourceAction } from "@/app/(modules)/accounting/ledger-source-action"
import { chooseSelectValue } from "../components/select-test-utils"

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  fetchQueryList: vi.fn(),
  canReadDocuments: true,
}))

vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    organizationId: 7,
    identity: "actor",
    activeCompanyId: 4097,
    activeCompanyReady: true,
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    currentUser: { id: "actor" },
    roles: [],
    policies: [],
    permissionsReady: true,
    checkPermission: (resource: string) => ({
      allowed: resource !== "document" || mocks.canReadDocuments,
    }),
  }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? key).replace(/{{(\w+)}}/g, (_, name) =>
        String(options?.[name] ?? ""),
      ),
  }),
}))
vi.mock("@lumiere/query-hooks/http", () => ({
  apiFetch: mocks.fetch,
  fetchQueryList: mocks.fetchQueryList,
}))
vi.mock("../../../../web/components/document-viewer-dialog", () => ({
  DocumentViewerDialog: ({
    documentId,
    versionId,
  }: {
    documentId: string
    versionId: string
  }) => (
    <p>
      Viewing file {documentId} version {versionId}
    </p>
  ),
}))
vi.mock("../../../../web/lib/document-workbook", () => ({
  readDocumentWorkbook: async () => ({
    sheets: [{ id: "0", name: "CSV", visibility: "visible", rowCount: 5000 }],
  }),
}))

const scope = {
  resource: "account_move_line",
  companyId: "4097",
  recordId: "9007199254740993",
} as const
const path = `/api/history/records/${scope.resource}/${scope.recordId}/source-links`
const link = {
  id: "5",
  documentId: "12",
  documentCompanyId: "4097",
  versionId: "34",
  sheet: "CSV",
  firstRow: 1168,
  lastRow: 1168,
}
const checksum = "a".repeat(64)
const file = {
  organizationId: "7",
  fileName: "Kicukiro.csv",
  mimetype: "text/csv",
  fileSize: "7000",
  url: "/api/documents/blobs/object/7/synthetic/0123456789abcdef0123456789abcdef",
  checksum,
}

const response = (data: object[], canAttach = false) =>
  Response.json({ schemaVersion: 1, ...scope, canAttach, data })

beforeEach(() => {
  mocks.canReadDocuments = true
  mocks.fetch.mockReset()
  mocks.fetchQueryList.mockReset()
})
afterEach(cleanup)

function renderSource() {
  const queryClient = new QueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <LedgerSourceAction organizationId={7n} {...scope} />
    </QueryClientProvider>,
  )
}

it("loads the exact linked record on demand and reauthorizes its pinned version on open", async () => {
  mocks.fetch.mockImplementation(async () => response([link]))
  renderSource()
  expect(mocks.fetch).not.toHaveBeenCalled()
  fireEvent.click(
    screen.getByRole("button", { name: "businessHistory.sources" }),
  )
  expect(await screen.findByText("CSV · row 1168")).toBeTruthy()
  expect(screen.queryByText("Attach spreadsheet source")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "View source" }))
  expect(await screen.findByText("Viewing file 12 version 34")).toBeTruthy()
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
  expect(mocks.fetch).toHaveBeenLastCalledWith(
    `${path}?companyId=4097`,
    expect.objectContaining({ cache: "no-store" }),
  )
})

it("does not open a previously listed file when the link loses visibility", async () => {
  mocks.fetch
    .mockResolvedValueOnce(response([link]))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  renderSource()
  fireEvent.click(
    screen.getByRole("button", { name: "businessHistory.sources" }),
  )
  fireEvent.click(await screen.findByRole("button", { name: "View source" }))
  expect(await screen.findByText("No viewable source documents.")).toBeTruthy()
  expect(screen.queryByText("Viewing file 12 version 34")).toBeNull()
  expect(screen.queryByText("CSV · row 1168")).toBeNull()
})

it("offers no source request to a ledger viewer without document read permission", () => {
  mocks.canReadDocuments = false
  renderSource()
  expect(screen.queryByRole("button")).toBeNull()
  expect(mocks.fetch).not.toHaveBeenCalled()
})

it("attaches a reviewed source from the existing catalog and requires an exact readback", async () => {
  mocks.fetch
    .mockResolvedValueOnce(response([], true))
    .mockResolvedValueOnce(response([link], true))
    .mockResolvedValueOnce(response([link], true))
  mocks.fetchQueryList.mockImplementation(async (url: string) =>
    url.endsWith("/documents")
      ? [
          {
            ...file,
            id: "12",
            name: "Kicukiro",
            companyId: "4097",
            currentVersionId: "34",
            versionCount: "2",
            isDeleted: false,
          },
        ]
      : [
          {
            ...file,
            id: "34",
            documentId: "12",
            versionNumber: "2",
            isCurrent: true,
          },
        ],
  )
  renderSource()
  fireEvent.click(
    screen.getByRole("button", { name: "businessHistory.sources" }),
  )
  fireEvent.click(
    await screen.findByRole("button", { name: "Attach spreadsheet source" }),
  )
  const document = screen.getByRole("combobox", { name: "Spreadsheet" })
  await waitFor(() => expect(document.hasAttribute("disabled")).toBe(false))
  chooseSelectValue(document, "12")
  chooseSelectValue(
    screen.getByRole("combobox", { name: "File version" }),
    "34",
  )
  chooseSelectValue(await screen.findByRole("combobox", { name: "Sheet" }), "0")
  fireEvent.change(screen.getByRole("spinbutton", { name: "First row" }), {
    target: { value: "1168" },
  })
  fireEvent.change(screen.getByRole("spinbutton", { name: "Last row" }), {
    target: { value: "1168" },
  })
  fireEvent.change(
    screen.getByRole("textbox", {
      name: "Why does this source match the entry?",
    }),
    { target: { value: "Reviewed invoice source row" } },
  )
  fireEvent.click(screen.getByRole("button", { name: "Save source link" }))
  expect(await screen.findByText("CSV · row 1168")).toBeTruthy()
  expect(mocks.fetch).toHaveBeenCalledTimes(3)
  expect(mocks.fetch.mock.calls[1]?.[0]).toBe(path)
  expect(mocks.fetch.mock.calls[1]?.[1].method).toBe("POST")
  expect(JSON.parse(mocks.fetch.mock.calls[1]?.[1].body)).toEqual({
    companyId: "4097",
    documentId: "12",
    versionId: "34",
    checksum,
    sheet: "CSV",
    firstRow: 1168,
    lastRow: 1168,
    reason: "Reviewed invoice source row",
  })
})
