import { createHash, webcrypto } from "node:crypto"
import { useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import { DocumentViewerDialog } from "../../../../web/components/document-viewer-dialog"
import { DocumentVersionComparison } from "../../../../web/components/document-version-comparison"
import { DocumentVersionRestore } from "../../../../web/components/document-version-restore"
import type { DocumentRegistration, DocumentUploadReceipt } from "../../../../web/lib/document-upload-receipts"
import { changedLines } from "../../../../web/lib/document-version-comparison"
import { DocumentSelectionActionsContext } from "../../../../web/lib/document-selection-actions"

type DocumentRow = {
  id: string
  organizationId: number
  companyId: number
  name: string
  fileName: string
  fileSize: number
  mimetype: string
  checksum: string
  url: string
  isDeleted: boolean
  currentVersionId: number
  versionCount: number
}
type VersionRow = Omit<
  DocumentRow,
  "companyId" | "isDeleted" | "currentVersionId" | "versionCount"
> & { documentId: number; versionNumber: number; isCurrent: boolean }
const fixture = vi.hoisted(() => ({
  session: {
    identity: "actor-one",
    connected: true,
    organizationId: 7,
    activeCompanyId: 3,
    activeCompanyReady: true,
    companyIds: [3, 4],
  },
  currentUser: { id: "actor-one" },
  permissionsReady: true,
  allowed: true,
  versionsAllowed: true,
  documents: [] as DocumentRow[],
  versions: [] as VersionRow[],
  files: new Map<string, { bytes: Uint8Array; mime: string }>(),
  fetcher: vi.fn(),
  permission: vi.fn(),
}))

vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => fixture.session,
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    currentUser: fixture.currentUser,
    permissionsReady: fixture.permissionsReady,
    checkPermission: fixture.permission,
  }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => fixture.fetcher(...args),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: { defaultValue?: string; [key: string]: unknown },
    ) =>
      (options?.defaultValue ?? key).replace(
        /\{\{(\w+)\}\}/g,
        (_, name: string) => String(options?.[name] ?? name),
      ),
  }),
}))

const props = { organizationId: 7n, documentId: "1", onOpenChange: vi.fn() }
const currentUrl = "/api/documents/blobs/object/7/default/current"
const olderUrl = "/api/documents/blobs/object/7/default/older"

function file(
  body: string | Uint8Array,
  name = "records.csv",
  mime = "text/csv",
) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body
  return {
    bytes,
    fileName: name,
    fileSize: bytes.byteLength,
    mimetype: mime,
    checksum: createHash("sha256").update(bytes).digest("hex"),
  }
}

function setupFile(body: string | Uint8Array, name?: string, mime?: string) {
  const current = file(body, name, mime)
  fixture.documents = [
    {
      ...current,
      id: "1",
      organizationId: 7,
      companyId: 3,
      name: "Farm records",
      url: currentUrl,
      isDeleted: false,
      currentVersionId: 11,
      versionCount: 2,
    },
  ]
  fixture.versions = [
    {
      ...current,
      id: "11",
      documentId: 1,
      organizationId: 7,
      name: "Current file",
      versionNumber: 2,
      isCurrent: true,
      url: currentUrl,
    },
  ]
  fixture.files.set(currentUrl, {
    bytes: current.bytes,
    mime: current.mimetype,
  })
}

function responseFor(url: string): Response {
  if (url.startsWith("/api/query/documents?"))
    return Response.json({ data: fixture.documents })
  if (url.startsWith("/api/query/document-versions?"))
    return Response.json({ data: fixture.versions })
  const stored = fixture.files.get(url.split("?")[0]!)
  return stored
    ? new Response(new Uint8Array(stored.bytes), {
        headers: { "content-type": stored.mime },
      })
    : new Response("missing", { status: 404 })
}

const blobRequests = () =>
  fixture.fetcher.mock.calls.filter(([url]) =>
    String(url).startsWith("/api/documents/blobs/object/"),
  )

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
  if (typeof globalThis.PointerEvent === "undefined")
    Object.defineProperty(globalThis, "PointerEvent", {
      value: MouseEvent,
      configurable: true,
    })
})

beforeEach(() => {
  vi.clearAllMocks()
  fixture.session = {
    identity: "actor-one",
    connected: true,
    organizationId: 7,
    activeCompanyId: 3,
    activeCompanyReady: true,
    companyIds: [3, 4],
  }
  fixture.currentUser = { id: "actor-one" }
  fixture.permissionsReady = true
  fixture.allowed = true
  fixture.versionsAllowed = true
  fixture.files.clear()
  fixture.permission.mockImplementation((resource: string) => ({
    allowed:
      fixture.allowed &&
      (resource !== "document_version" || fixture.versionsAllowed),
  }))
  fixture.fetcher.mockImplementation(async (url: string) => responseFor(url))
  setupFile("Name,Amount\nCoffee,1200\n")
  const older = file("Name,Amount\nTea,300\n", "older.csv")
  fixture.versions.push({
    ...older,
    id: "10",
    documentId: 1,
    organizationId: 7,
    name: "Older file",
    versionNumber: 1,
    isCurrent: false,
    url: olderUrl,
  })
  fixture.files.set(olderUrl, { bytes: older.bytes, mime: older.mimetype })
  vi.stubGlobal("crypto", webcrypto)
  let objectUrlNumber = 0
  URL.createObjectURL = vi
    .fn()
    .mockImplementation(() => `blob:document-${++objectUrlNumber}`)
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("shared saved-file viewer", () => {
  it("shows exact CSV content with version selection and fresh authorized reads", async () => {
    render(<DocumentViewerDialog {...props} />)
    const table = await screen.findByRole("grid", { name: "CSV preview" })
    expect(
      await within(table).findByRole("gridcell", { name: "Coffee" }),
    ).toBeTruthy()
    expect(screen.getByRole("combobox", { name: "File version" })).toBeTruthy()
    expect(blobRequests()[0]?.[0]).toBe(
      `${currentUrl}?sha256=${fixture.documents[0]!.checksum}`,
    )
    expect(blobRequests()[0]?.[1]).toEqual(
      expect.objectContaining({
        cache: "no-store",
        credentials: "include",
        redirect: "error",
      }),
    )
    fireEvent.click(screen.getByRole("combobox", { name: "File version" }))
    fireEvent.click(await screen.findByRole("option", { name: "Version 1" }))
    await screen.findByRole("gridcell", { name: "Tea" })
    expect(screen.queryByRole("gridcell", { name: "Coffee" })).toBeNull()
    expect(blobRequests()[1]?.[0]).toContain(olderUrl)
    expect(
      fixture.fetcher.mock.calls.filter(([url]) =>
        String(url).startsWith("/api/query/documents?"),
      ).length,
    ).toBe(2)
  })

  it("virtualizes CSV records and finds offscreen cells without interpreting formulas", async () => {
    // Quoting is part of the original file and is displayed as a cell value.
    setupFile(
      "Report\n" +
        Array.from(
          { length: 60 },
          (_, index) =>
            `item-${index},${index === 0 ? '"=HYPERLINK(""https://example.com"")"' : index}`,
        ).join("\n"),
    )
    render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("gridcell", {
      name: '=HYPERLINK("https://example.com")',
    })
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.queryByRole("gridcell", { name: "item-59" })).toBeNull()
    fireEvent.change(screen.getByRole("searchbox", { name: "Find in sheet" }), {
      target: { value: "item-59" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Next match" }))
    await screen.findByText("A61", { selector: "[role=status]" })
    const grid = screen.getByRole("grid")
    // JSDOM does not generate scroll events when a scroll offset is assigned.
    fireEvent.scroll(grid)
    expect(
      (await screen.findByRole("gridcell", { name: "item-59" })).getAttribute(
        "aria-selected",
      ),
    ).toBe("true")
    expect(screen.queryByRole("gridcell", { name: "item-0" })).toBeNull()
  })

  it("reparses verified CSV bytes after an encoding error", async () => {
    setupFile(new Uint8Array([78, 97, 109, 101, 10, 67, 97, 102, 233]))
    render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("alert")
    expect(screen.getByRole("button", { name: "Download file" })).toBeTruthy()
    fireEvent.click(screen.getByRole("combobox", { name: "Encoding" }))
    fireEvent.click(await screen.findByRole("option", { name: "Windows-1252" }))
    await screen.findByRole("gridcell", { name: "Café" })
    expect(screen.queryByRole("alert")).toBeNull()
    expect(blobRequests()).toHaveLength(1)
  })

  it("copies a keyboard range and shows the untruncated cell", async () => {
    setupFile('Name,Notes\nCoffee,"two\nlines"\n')
    render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("gridcell", { name: "Coffee" })
    const grid = screen.getByRole("grid")
    fireEvent.click(screen.getByRole("gridcell", { name: "Coffee" }))
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true })
    const clipboardData = { setData: vi.fn() }
    fireEvent.copy(grid, { clipboardData })
    expect(clipboardData.setData).toHaveBeenCalledWith(
      "text/plain",
      'Coffee\t"two\nlines"',
    )
    fireEvent.click(screen.getByRole("button", { name: "Cell details" }))
    expect(
      screen.getByLabelText("Cell details", { selector: "div" }).textContent,
    ).toContain("two\nlines")
  })

  it("extends a selection with the touch range toggle", async () => {
    render(<DocumentViewerDialog {...props} />)
    fireEvent.click(await screen.findByRole("gridcell", { name: "Name" }))
    const extend = screen.getByRole("button", { name: "Extend selection" })
    fireEvent.click(extend)
    expect(extend.getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(screen.getByRole("gridcell", { name: "1200" }))
    expect(screen.getByText("A1:B2")).toBeTruthy()
    expect(
      screen
        .getByRole("gridcell", { name: "Coffee" })
        .getAttribute("aria-selected"),
    ).toBe("true")
    fireEvent.click(extend)
    fireEvent.click(screen.getByRole("gridcell", { name: "1200" }))
    expect(screen.getByText("B2")).toBeTruthy()
    expect(
      screen
        .getByRole("gridcell", { name: "Coffee" })
        .getAttribute("aria-selected"),
    ).toBe("false")
  })

  it("passes canonical CSV coordinates and parse settings to an authorized selection action", async () => {
    const action = vi.fn().mockResolvedValue(undefined)
    render(
      <DocumentSelectionActionsContext.Provider value={action}>
        <DocumentViewerDialog {...props} />
      </DocumentSelectionActionsContext.Provider>,
    )
    fireEvent.click(await screen.findByRole("gridcell", { name: "Coffee" }))
    fireEvent.click(screen.getByRole("button", { name: "CSV options" }))
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Use first row as headings" }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Explain" }))
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith(
        "explain",
        expect.objectContaining({
          organizationId: 7n,
          companyId: 3n,
          source: expect.objectContaining({ documentId: "1", versionId: "11" }),
          sheetName: "CSV",
          range: { firstRow: 2, lastRow: 2, firstColumn: 1, lastColumn: 1 },
          text: "Coffee",
          parsing: { delimiter: ",", encoding: "utf-8", headerRow: 1 },
        }),
        expect.any(AbortSignal),
      ),
    )
  })

  it("switches inspected worksheets and displays cells as literal text", async () => {
    setupFile(
      "workbook bytes",
      "ledger.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    const source = fixture.documents[0]!
    fixture.fetcher.mockImplementation(async (url: string) =>
      url.startsWith("/api/documents/spreadsheet/")
        ? new Response("unreadable", { status: 422 })
        : url.includes("preview=true")
          ? Response.json({
              sourceSha256: source.checksum,
              sourceSize: source.fileSize,
              preview: {
                kind: "xlsx",
                sheets: [
                  {
                    name: "Ledger",
                    columns: 1,
                    rows: [["Rent"]],
                    truncated: false,
                  },
                  {
                    name: "Notes",
                    columns: 1,
                    rows: [["<script>"]],
                    truncated: true,
                  },
                ],
              },
            })
          : responseFor(url),
    )
    render(<DocumentViewerDialog {...props} />)
    const ledger = await screen.findByRole("table", { name: "Ledger" })
    expect(within(ledger).getByRole("cell", { name: "Rent" })).toBeTruthy()
    fireEvent.click(screen.getByRole("combobox", { name: "Worksheet" }))
    fireEvent.click(await screen.findByRole("option", { name: "Notes" }))
    const notes = await screen.findByRole("table", { name: "Notes" })
    expect(within(notes).getByRole("cell", { name: "<script>" })).toBeTruthy()
    expect(notes.querySelector("script")).toBeNull()
    expect(screen.getByText(/worksheet preview is limited/)).toBeTruthy()
    expect(blobRequests()).toHaveLength(1)
    expect(blobRequests()[0]?.[0]).toBe(
      `${currentUrl}?sha256=${source.checksum}&preview=true&documentId=1&versionId=11&companyId=3`,
    )
  })

  it("renders inspected Word paragraphs and tables without active markup", async () => {
    setupFile(
      "word bytes",
      "records.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    const source = fixture.documents[0]!
    fixture.fetcher.mockImplementation(async (url: string) =>
      url.includes("preview=true")
        ? Response.json({
            sourceSha256: source.checksum,
            sourceSize: source.fileSize,
            preview: {
              kind: "docx",
              truncated: false,
              blocks: [
                { kind: "paragraph", text: "<img src=x onerror=alert(1)>" },
                { kind: "table", rows: [["Rent", "1200"]] },
              ],
            },
          })
        : responseFor(url),
    )
    const { container } = render(<DocumentViewerDialog {...props} />)
    await screen.findByText("<img src=x onerror=alert(1)>")
    const table = screen.getByRole("table")
    expect(within(table).getByRole("cell", { name: "1200" })).toBeTruthy()
    expect(container.querySelector("img")).toBeNull()
    expect(screen.queryByRole("img")).toBeNull()
  })

  it("displays Markdown as plain text without creating HTML or clickable links", async () => {
    setupFile(
      "<script>window.secret=1</script>\n[remote](https://example.com)",
      "notes.md",
      "text/markdown",
    )
    render(<DocumentViewerDialog {...props} />)
    await screen.findByText(/<script>window.secret=1<\/script>/)
    expect(
      document.querySelector("[data-testid=document-viewer] script"),
    ).toBeNull()
    expect(screen.queryByRole("link")).toBeNull()
  })

  it("cleans up image URLs on permission loss and does not keep cached content visible", async () => {
    setupFile(new Uint8Array([1, 2, 3]), "image.png", "image/png")
    const view = render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("img", { name: "image.png" })
    const url = screen.getByRole("img").getAttribute("src")
    fixture.allowed = false
    view.rerender(<DocumentViewerDialog {...props} />)
    expect(screen.queryByRole("img")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain(
      "You do not have access",
    )
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url)
  })

  it("renders PDFs through the native typed viewer and provides a fallback", async () => {
    setupFile("%PDF-1.7\n%%EOF", "receipt.pdf", "application/pdf")
    const view = render(<DocumentViewerDialog {...props} />)
    const preview = await screen.findByTestId("document-viewer-pdf")
    expect(preview.getAttribute("type")).toBe("application/pdf")
    expect(preview.getAttribute("data")).toMatch(/^blob:document-/)
    expect(preview.textContent).toContain("Your browser cannot show this PDF")
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(
      preview.getAttribute("data"),
    )
  })

  it("drops current content immediately on company change without reopening it in the new scope", async () => {
    const view = render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("gridcell", { name: "Coffee" })
    const previousRequests = fixture.fetcher.mock.calls.length
    fixture.session = { ...fixture.session, activeCompanyId: 4 }
    view.rerender(<DocumentViewerDialog {...props} />)
    expect(screen.queryByRole("grid")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain(
      "Your workspace changed",
    )
    expect(fixture.fetcher.mock.calls.length).toBe(previousRequests)
  })

  it("discards a delayed response after another exact version is selected", async () => {
    let finish: (response: Response) => void = () => {
      throw new Error("pending request not started")
    }
    const oldRequest: { signal?: AbortSignal | null } = {}
    fixture.fetcher.mockImplementation((url: string, init: RequestInit) => {
      if (url.startsWith(`${currentUrl}?`)) {
        oldRequest.signal = init.signal
        return new Promise<Response>((resolve) => {
          finish = resolve
        })
      }
      return Promise.resolve(responseFor(url))
    })
    const view = render(<DocumentViewerDialog {...props} />)
    await waitFor(() => expect(oldRequest.signal).toBeDefined())
    view.rerender(<DocumentViewerDialog {...props} versionId="10" />)
    await screen.findByRole("gridcell", { name: "Tea" })
    await act(async () => {
      finish(responseFor(`${currentUrl}?sha256=ignored`))
    })
    expect(oldRequest.signal?.aborted).toBe(true)
    expect(screen.queryByRole("gridcell", { name: "Coffee" })).toBeNull()
    expect(screen.getByRole("gridcell", { name: "Tea" })).toBeTruthy()
  })

  it("allows current-file reads without requesting unauthorized version history", async () => {
    fixture.versionsAllowed = false
    render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("gridcell", { name: "Coffee" })
    expect(screen.queryByRole("combobox")).toBeNull()
    expect(
      fixture.fetcher.mock.calls.some(([url]) =>
        String(url).includes("document-versions"),
      ),
    ).toBe(false)
  })

  it("rechecks the exact record before downloading and clears preview after revocation", async () => {
    render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("gridcell", { name: "Coffee" })
    fixture.documents = []
    fireEvent.click(screen.getByRole("button", { name: "Download file" }))
    await screen.findByRole("alert")
    expect(screen.queryByRole("grid")).toBeNull()
    expect(blobRequests()).toHaveLength(1)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it("reauthorizes and pins a successful download instead of using a cached preview URL", async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {})
    render(<DocumentViewerDialog {...props} />)
    await screen.findByRole("gridcell", { name: "Coffee" })
    fireEvent.click(screen.getByRole("button", { name: "Download file" }))
    await waitFor(() => expect(click).toHaveBeenCalledOnce())
    expect(blobRequests()).toHaveLength(2)
    expect(blobRequests()[1]?.[0]).toBe(blobRequests()[0]?.[0])
    expect(
      fixture.fetcher.mock.calls.filter(([url]) =>
        String(url).startsWith("/api/query/documents?"),
      ).length,
    ).toBe(2)
  })

  it("renders scoped XLSX ranges, keeps merged values at the scroll edge, and switches sheets", async () => {
    setupFile(
      "workbook",
      "book.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    const identity = {
      documentId: "1",
      versionId: "11",
      checksum: fixture.documents[0]!.checksum,
    }
    const maxRows = 1_048_576
    const merge = {
      rowStart: 0,
      rowCount: 170,
      columnStart: 0,
      columnCount: 2,
    }
    fixture.fetcher.mockImplementation(async (url: string) => {
      if (!url.startsWith("/api/documents/spreadsheet/"))
        return responseFor(url)
      const { pathname, searchParams } = new URL(url, "https://viewer.test")
      if (!pathname.endsWith("/range"))
        return Response.json({
          ...identity,
          format: "xlsx",
          dateSystem: "1900",
          sheets: [
            {
              id: "0",
              name: "Summary",
              visibility: "visible",
              rowCount: maxRows,
              columnCount: 3,
              merges: [merge],
            },
            {
              id: "1",
              name: "Archive",
              visibility: "hidden",
              rowCount: 1,
              columnCount: 1,
            },
          ],
        })
      const sheetId = searchParams.get("sheetId")
      const rowStart = Number(searchParams.get("rowStart"))
      const rowCount = Number(searchParams.get("rowCount"))
      const columnStart = Number(searchParams.get("columnStart"))
      const columnCount = Number(searchParams.get("columnCount"))
      const value = sheetId === "0" ? "Merged summary" : "Previous harvest"
      return Response.json({
        ...identity,
        sheetId,
        rowStart,
        rowCount,
        columnStart,
        columnCount,
        cells:
          rowStart === 0
            ? [{ row: 0, column: 0, kind: "text", value, displayValue: value }]
            : rowStart + rowCount === maxRows
              ? [
                  {
                    row: maxRows - 1,
                    column: 2,
                    kind: "text",
                    value: "Final record",
                    displayValue: "Final record",
                  },
                ]
              : [],
        merges: sheetId === "0" && rowStart < 170 ? [merge] : [],
      })
    })
    render(<DocumentViewerDialog {...props} />)
    const cell = await screen.findByRole("gridcell", {
      name: "Merged summary",
    })
    expect(cell.getAttribute("aria-colspan")).toBe("2")
    const grid = screen.getByRole("grid", { name: "Spreadsheet preview" })
    const trackScale = (maxRows * 28 + 30 - 400) / (8_000_000 - 400)
    grid.scrollTop = (140 * 28) / trackScale
    fireEvent.scroll(grid)
    await waitFor(() =>
      expect(
        fixture.fetcher.mock.calls.some(([url]) =>
          String(url).includes("rowStart=0&rowCount=1"),
        ),
      ).toBe(true),
    )
    expect(
      await screen.findByRole("gridcell", { name: "Merged summary" }),
    ).toBeTruthy()
    expect(
      screen.queryByRole("rowheader", { name: "1", exact: true }),
    ).toBeNull()
    fireEvent.keyDown(grid, { key: "End", ctrlKey: true })
    fireEvent.scroll(grid)
    expect(
      await screen.findByRole("gridcell", { name: "Final record" }),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("combobox", { name: "Sheet" }))
    fireEvent.click(
      await screen.findByRole("option", { name: "Archive (hidden)" }),
    )
    await screen.findByRole("gridcell", { name: "Previous harvest" })
    expect(
      screen.queryByRole("gridcell", { name: "Merged summary" }),
    ).toBeNull()
    expect(blobRequests()).toHaveLength(0)
  })

  it("keeps authorized original download available when workbook parsing fails", async () => {
    setupFile(
      "workbook",
      "book.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    fixture.fetcher.mockImplementation(async (url: string) =>
      url.startsWith("/api/documents/spreadsheet/") ||
      url.includes("preview=true")
        ? new Response("unreadable", { status: 422 })
        : responseFor(url),
    )
    render(<DocumentViewerDialog {...props} />)
    await screen.findByText("The workbook could not be read as a spreadsheet.")
    expect(
      blobRequests().every(([url]) => String(url).includes("preview=true")),
    ).toBe(true)
    expect(screen.queryByRole("grid")).toBeNull()
    expect(screen.getByRole("button", { name: "Download file" })).toBeTruthy()
  })

  it("does not render unsupported documents or fetch their bytes automatically", async () => {
    setupFile("legacy workbook", "book.xls", "application/vnd.ms-excel")
    render(<DocumentViewerDialog {...props} />)
    await screen.findByText(/A preview is not available for this format yet/)
    expect(blobRequests()).toHaveLength(0)
    expect(screen.queryByRole("table")).toBeNull()
    expect(screen.getByRole("button", { name: "Download file" })).toBeTruthy()
  })

  it("keeps a failed permission read distinct from a missing attachment", async () => {
    fixture.fetcher.mockResolvedValue(new Response("denied", { status: 403 }))
    render(<DocumentViewerDialog {...props} />)
    await screen.findByText("You do not have access to this file.")
    expect(blobRequests()).toHaveLength(0)
    expect(screen.queryByRole("button", { name: "Download file" })).toBeNull()
  })

  it("restores keyboard focus to the opening control on close", async () => {
    function Host() {
      const [selected, setSelected] = useState<string | null>(null)
      return (
        <>
          <button onClick={() => setSelected("1")}>Open attachment</button>
          <DocumentViewerDialog
            {...props}
            documentId={selected}
            onOpenChange={(open) => {
              if (!open) setSelected(null)
            }}
          />
        </>
      )
    }
    render(<Host />)
    const trigger = screen.getByRole("button", { name: "Open attachment" })
    trigger.focus()
    fireEvent.click(trigger)
    await screen.findByRole("grid")
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})

describe("document version comparison", () => {
  it("compares changed lines without shifting equal lines, including repeats and blank lines", () => {
    expect(changedLines("One\r\nTwo\r\nOne", "One\n\nTwo\nOne")).toEqual([
      { kind: "added", line: 2, text: "" },
    ])
    expect(changedLines("One\nTwo\nThree", "One\nOther\nThree")).toEqual([
      { kind: "removed", line: 2, text: "Two" },
      { kind: "added", line: 2, text: "Other" },
    ])
    expect(changedLines("One\nTwo", "One")).toEqual([
      { kind: "removed", line: 2, text: "Two" },
    ])
    expect(changedLines("One\n", "One\r\n")).toEqual([])
    expect(changedLines("line\n".repeat(1_000), "line")).toBeNull()
    expect(changedLines("x".repeat(200_000), "line")).toBeNull()
  })

  it("requires both permissions before querying the two versions", async () => {
    fixture.versionsAllowed = false
    const { rerender } = render(<DocumentVersionComparison {...props} />)
    expect(await screen.findByRole("alert")).toBeTruthy()
    fixture.allowed = false
    fixture.versionsAllowed = true
    rerender(<DocumentVersionComparison {...props} />)
    expect(screen.getByRole("alert")).toBeTruthy()
    expect(fixture.fetcher).not.toHaveBeenCalled()
  })

  it("compares CSV cells and retains the changed source lines and uses fresh pinned reads for both versions", async () => {
    Object.assign(fixture.versions[0]!, {
      changes_description: "Updated order",
      createdBy: "Maya",
      createdAt: { __timestamp_micros_since_unix_epoch__: "1700000000000000" },
    })
    render(<DocumentVersionComparison {...props} />)
    await screen.findByText("File contents changed.")
    expect(screen.getByText("Updated order")).toBeTruthy()
    expect(screen.getByText("Uploaded by Maya")).toBeTruthy()
    expect(document.querySelector("time")?.dateTime).toBe(
      "2023-11-14T22:13:20.000000Z",
    )
    const comparison = within(screen.getByTestId("history-field-diff"))
    expect(comparison.getByText("A2")).toBeTruthy()
    expect(comparison.getByText("B2")).toBeTruthy()
    expect(comparison.getByText("1200")).toBeTruthy()
    expect(comparison.getByText("300")).toBeTruthy()
    expect(comparison.queryByText("Name")).toBeNull()
    fireEvent.click(screen.getByText("Show changed CSV lines"))
    expect(screen.getByText("Removed · line 2")).toBeTruthy()
    expect(screen.getByText("Added · line 2")).toBeTruthy()
    expect(screen.getByText("Tea,300")).toBeTruthy()
    expect(screen.getByText("Coffee,1200")).toBeTruthy()
    expect(screen.queryByText("Name,Amount")).toBeNull()
    for (const version of fixture.versions) {
      expect(screen.getByText(version.checksum)).toBeTruthy()
      expect(fixture.fetcher).toHaveBeenCalledWith(
        `${version.url}?sha256=${version.checksum}`,
        expect.objectContaining({ cache: "no-store", credentials: "include" }),
      )
    }
    expect(fixture.fetcher).toHaveBeenCalledTimes(4)
  })

  it("selects arbitrary permitted pairs and pins both IDs on revalidation", async () => {
    const old = file("Name,Amount\nJuice,40\n")
    const url = olderUrl + "-first"
    fixture.files.set(url, { bytes: old.bytes, mime: old.mimetype })
    fixture.versions[0]!.versionNumber = 3
    fixture.versions[1]!.versionNumber = 2
    fixture.versions.push({
      ...fixture.versions[1]!,
      ...old,
      id: "9",
      versionNumber: 1,
      url,
    })
    render(<DocumentVersionComparison {...props} />)
    await screen.findByText("Tea,300")
    fireEvent.click(screen.getByRole("combobox", { name: "Earlier version" }))
    fireEvent.click(await screen.findByRole("option", { name: "Version 1" }))
    await screen.findByText("Juice,40")
    expect(screen.queryByText("Tea,300")).toBeNull()
    fireEvent.click(screen.getByRole("combobox", { name: "Later version" }))
    fireEvent.click(await screen.findByRole("option", { name: "Version 2" }))
    await screen.findByText("Tea,300")
    expect(screen.queryByText("Coffee,1200")).toBeNull()
    fixture.versions.pop()
    fireEvent.focus(window)
    await screen.findByRole("alert")
    expect(screen.queryByText("Juice,40")).toBeNull()
    expect(screen.queryByText("Tea,300")).toBeNull()
    expect(blobRequests()).toHaveLength(6)
  })

  it("rejects unavailable, reversed, repeated and ambiguous versions before either byte read", async () => {
    const { rerender } = render(
      <DocumentVersionComparison {...props} beforeVersionId="404" />,
    )
    await screen.findByRole("alert")
    rerender(
      <DocumentVersionComparison
        {...props}
        beforeVersionId="11"
        afterVersionId="10"
      />,
    )
    await screen.findByRole("alert")
    rerender(
      <DocumentVersionComparison
        {...props}
        beforeVersionId="11"
        afterVersionId="11"
      />,
    )
    await screen.findByRole("alert")
    fixture.versions[1]!.versionNumber = 2
    rerender(<DocumentVersionComparison {...props} />)
    await screen.findByRole("alert")
    expect(blobRequests()).toHaveLength(0)
  })

  it("never substitutes a historical version when the requested current version is hidden", async () => {
    fixture.versions.shift()
    fixture.versions.push({
      ...fixture.versions[0]!,
      id: "12",
      versionNumber: 2,
    })
    render(<DocumentVersionComparison {...props} beforeVersionId="10" />)
    await screen.findByRole("alert")
    expect(blobRequests()).toHaveLength(0)
  })

  it("clears both sides on workspace change and aborts their requests", async () => {
    const { rerender } = render(<DocumentVersionComparison {...props} />)
    await screen.findByText("Tea,300")
    fixture.session.activeCompanyId = 4
    rerender(<DocumentVersionComparison {...props} />)
    expect(screen.getByRole("alert").textContent).toContain("workspace changed")
    expect(screen.queryByText("Tea,300")).toBeNull()
    expect(screen.queryByText("Coffee,1200")).toBeNull()
    expect(blobRequests().every(([, options]) => options.signal.aborted)).toBe(
      true,
    )
  })

  it("hides both sides when one blob fails verification and retries with fresh access", async () => {
    const stored = fixture.files.get(olderUrl)!
    fixture.files.set(olderUrl, {
      ...stored,
      bytes: new Uint8Array(stored.bytes.length),
    })
    render(<DocumentVersionComparison {...props} />)
    await screen.findByRole("alert")
    expect(screen.queryByText(/Coffee/)).toBeNull()
    fixture.files.set(olderUrl, stored)
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    await screen.findByText("Coffee,1200")
    fixture.fetcher.mockImplementation(async (url: string) =>
      url.startsWith(olderUrl)
        ? new Response("", { status: 403 })
        : responseFor(url),
    )
    fireEvent.focus(window)
    await screen.findByRole("alert")
    expect(screen.queryByText("Coffee,1200")).toBeNull()
    expect(blobRequests()).toHaveLength(6)
  })

  it("compares plain text literally and keeps identical content distinct from a renamed file", async () => {
    setupFile("<b>Fee</b>\n500", "terms.txt", "text/plain")
    const previous = file("<b>Fee</b>\n100", "terms-draft.txt", "text/plain")
    fixture.versions.push({
      ...fixture.versions[0]!,
      ...previous,
      id: "10",
      versionNumber: 1,
      isCurrent: false,
      url: olderUrl,
    })
    fixture.files.set(olderUrl, {
      bytes: previous.bytes,
      mime: previous.mimetype,
    })
    render(<DocumentVersionComparison {...props} />)
    await screen.findByText("File contents changed.")
    expect(screen.getByText("100")).toBeTruthy()
    expect(screen.getByText("500")).toBeTruthy()
    expect(document.querySelector("b")).toBeNull()
    fixture.versions[1]!.checksum = fixture.versions[0]!.checksum
    fixture.files.set(olderUrl, fixture.files.get(currentUrl)!)
    fireEvent.focus(window)
    await screen.findByText("File contents are identical.")
    expect(screen.queryByText("Added · line 2")).toBeNull()
  })

  it("renders two checksum-bound PDF previews and revokes both URLs when access is lost", async () => {
    revisions("application/pdf", "invoice.pdf", () => ({ kind: "pdf", text: null }))
    const { rerender } = render(<DocumentVersionComparison {...props} />)
    await waitFor(() =>
      expect(screen.getAllByTestId("document-viewer-pdf")).toHaveLength(2),
    )
    expect(screen.getByText(/Text comparison is unavailable/)).toBeTruthy()
    fixture.versionsAllowed = false
    rerender(<DocumentVersionComparison {...props} />)
    expect(screen.queryByTestId("document-viewer-pdf")).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  function pair(left: string, right: string, name = "records.csv", mime = "text/csv") {
    setupFile(right, name, mime)
    const previous = file(left, name, mime)
    fixture.versions.push({
      ...fixture.versions[0]!,
      ...previous,
      id: "10",
      versionNumber: 1,
      isCurrent: false,
      url: olderUrl,
    })
    fixture.files.set(olderUrl, { bytes: previous.bytes, mime })
  }

  function revisions(
    mime: string,
    name: string,
    preview: (current: boolean) => unknown,
  ) {
    pair("old", "new", name, mime)
    fixture.fetcher.mockImplementation(async (url: string) => {
      if (!url.includes("preview=true")) return responseFor(url)
      const version = fixture.versions.find((item) => url.startsWith(item.url))!
      const params = new URL(url, "https://localhost").searchParams
      expect(params.get("sha256")).toBe(version.checksum)
      expect(params.get("versionId")).toBe(version.id)
      expect(params.get("companyId")).toBe("3")
      expect(params.get("documentId")).toBe("1")
      return Response.json({
        sourceSha256: version.checksum,
        sourceSize: version.fileSize,
        preview: preview(version.isCurrent),
      })
    })
  }

  it("highlights PDF text changes and clears both previews when extracted text fails verification", async () => {
    revisions("application/pdf", "order.pdf", (current) => ({
      kind: "pdf",
      text: current ? "Order\nPay in 60 days" : "Order\nPay in 30 days",
    }))
    render(<DocumentVersionComparison {...props} />)
    const diff = await screen.findByTestId("history-field-diff")
    expect(diff.querySelector("del")?.textContent).toBe("30")
    expect(diff.querySelector("ins")?.textContent).toBe("60")
    expect(diff.textContent).not.toContain("Order")
    expect(screen.getAllByTestId("document-viewer-pdf")).toHaveLength(2)
    fixture.fetcher.mockImplementation(async (url: string) =>
      url.includes("preview=true")
        ? Response.json({
            sourceSha256: "a".repeat(64),
            sourceSize: 3,
            preview: { kind: "pdf", text: "Wrong account" },
          })
        : responseFor(url),
    )
    fireEvent.focus(window)
    await screen.findByRole("alert")
    expect(screen.queryByTestId("history-field-diff")).toBeNull()
    expect(screen.queryByTestId("document-viewer-pdf")).toBeNull()
    expect(screen.queryByText("Wrong account")).toBeNull()
  })

  it("pairs DOCX text replacements, additions and table rows around unchanged passages", async () => {
    revisions(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "terms.docx",
      (current) => ({
        kind: "docx",
        truncated: false,
        blocks: [
          { kind: "paragraph", text: current ? "In 60 days" : "In 30 days" },
          ...(current
            ? [{ kind: "paragraph", text: "Additional clause" }]
            : []),
          { kind: "paragraph", text: "Signature" },
          { kind: "table", rows: [["Freight", current ? "120" : "45"]] },
        ],
      }),
    )
    render(<DocumentVersionComparison {...props} />)
    const diff = await screen.findByTestId("history-field-diff")
    expect(diff.textContent).toContain("Additional clause")
    expect(diff.textContent).not.toContain("Signature")
    expect([...diff.querySelectorAll("del")].map((e) => e.textContent)).toEqual(
      ["30", "45"],
    )
    expect([...diff.querySelectorAll("ins")].map((e) => e.textContent)).toEqual(
      ["60", "120"],
    )
    expect(blobRequests()).toHaveLength(2)
  })

  it("matches XLSX values by sheet and cell, omitting clipped sheets and reporting sheet removals", async () => {
    revisions(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "ledger.xlsx",
      (current) => {
        const ledger = {
          name: "Ledger",
          columns: 2,
          rows: [["Tea", current ? "7" : "3"]],
          truncated: false,
        }
        const clipped = {
          name: "Total",
          columns: 1,
          rows: [[current ? "999" : "1"]],
          truncated: !current,
        }
        return {
          kind: "xlsx",
          sheets: current
            ? [clipped, ledger]
            : [
                ledger,
                clipped,
                { name: "Last year", rows: [], columns: 0, truncated: false },
              ],
        }
      },
    )
    render(<DocumentVersionComparison {...props} />)
    const diff = within(await screen.findByTestId("history-field-diff"))
    expect(diff.getByText("Ledger · B1")).toBeTruthy()
    expect(diff.getByText("7")).toBeTruthy()
    expect(diff.getByText("3")).toBeTruthy()
    expect(diff.queryByText("Tea")).toBeNull()
    expect(diff.queryByText("999")).toBeNull()
    expect(screen.getByText(/Incomplete previews.*Total/)).toBeTruthy()
    expect(screen.getByText("Removed worksheet · Last year")).toBeTruthy()
  })

  it("uses logical CSV rows with quoted line breaks and keeps ambiguous rows as source text", async () => {
    pair('Item;Amount\n"Tea\nBox";1', 'Item;Amount\n"Tea\nBox";2')
    render(<DocumentVersionComparison {...props} />)
    const diff = await screen.findByTestId("history-field-diff")
    expect(diff.textContent).toContain("B2")
    expect(diff.textContent).not.toContain("B3")
    pair("Item,Qty;Price\nTea,1;3", "Item,Qty;Price\nTea,2;4")
    fireEvent.focus(window)
    await screen.findByText("Tea,2;4")
    expect(screen.queryByTestId("history-field-diff")).toBeNull()
  })

  it("bounds the visible cell changes and still counts the remaining edits", async () => {
    const rows = (text: string) =>
      Array.from({ length: 201 }, () => text).join("\n")
    pair(rows("Tea"), rows("Coffee"))
    render(<DocumentVersionComparison {...props} />)
    await screen.findByText("Showing the first 200 of 201 changed cells.")
    const diff = within(screen.getByTestId("history-field-diff"))
    expect(diff.getByText("A200")).toBeTruthy()
    expect(diff.queryByText("A201")).toBeNull()
  })

  it("uses inspected Office previews pinned to each version and shows clipping notices", async () => {
    const mime =
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    revisions(mime, "terms.docx", (current) => ({
      kind: "docx",
      blocks: [
        {
          kind: "paragraph",
          text: current ? "Payment in 60 days" : "Payment in 30 days",
        },
      ],
      truncated: !current,
    }))
    render(<DocumentVersionComparison {...props} />)
    await screen.findByText("Payment in 30 days")
    expect(screen.getByText("Payment in 60 days")).toBeTruthy()
    expect(screen.queryByTestId("history-field-diff")).toBeNull()
    expect(screen.getByText(/Some content is omitted/)).toBeTruthy()
    expect(blobRequests()).toHaveLength(2)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})

describe("restoring an earlier document", () => {
  function restoreProps() {
    const submit = vi.fn(async (file: File, registration: DocumentRegistration): Promise<DocumentUploadReceipt> => ({
      submissionId: "a".repeat(32),
      objectKey: "org-7/default/" + "b".repeat(32),
      url: "/api/documents/blobs/object/7/default/" + "b".repeat(32),
      fileName: file.name,
      fileSize: String(file.size),
      mimetype: file.type,
      checksum: fixture.versions[1]!.checksum,
      fileSaved: true,
      bytesUploaded: true,
      registration,
      registrationState: "registered",
      documentId: "1",
      versionId: "12",
      indexing: "queued",
    }))
    return {
      organizationId: 7n,
      companyId: 3n,
      documentId: "1",
      versionId: "10",
      uploads: { canVersion: true, pending: false, assertCurrent: vi.fn(), submit },
    }
  }

  it("asks for a reason before reading the file and submitting a fresh version", async () => {
    const input = restoreProps()
    render(<DocumentVersionRestore {...input} />)
    fireEvent.click(screen.getByRole("button", { name: "Restore as new version" }))
    const reason = await screen.findByLabelText("Reason for restoring")
    expect(screen.getByText(/Copy older.csv from version 1/)).toBeTruthy()
    const save = screen.getByRole("button", { name: "Save new version" })
    expect(save.hasAttribute("disabled")).toBe(true)
    expect(blobRequests()).toHaveLength(0)
    fireEvent.change(reason, { target: { value: "Approved by purchasing" } })
    fireEvent.click(save)
    await screen.findByText("The earlier file was saved as a new version.")
    expect(blobRequests()[0]?.[0]).toBe(olderUrl + "?sha256=" + fixture.versions[1]!.checksum)
    expect(input.uploads.submit).toHaveBeenCalledTimes(1)
    expect(input.uploads.submit).toHaveBeenCalledWith(
      expect.objectContaining({ name: "older.csv", type: "text/csv" }),
      expect.objectContaining({
        versionDocumentId: "1",
        restoreFromVersionId: "10",
        restoreBaseVersionId: "11",
        changesDescription: "Restored version 1 — Approved by purchasing",
      }),
      "default",
    )
  })

  it("removes the confirmation and its contents when version access is revoked", async () => {
    const input = restoreProps()
    const view = render(<DocumentVersionRestore {...input} />)
    fireEvent.click(screen.getByRole("button", { name: "Restore as new version" }))
    await screen.findByLabelText("Reason for restoring")
    fixture.versionsAllowed = false
    view.rerender(<DocumentVersionRestore {...input} />)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByText("Restore as new version")).toBeNull()
    expect(input.uploads.submit).not.toHaveBeenCalled()
  })
})
