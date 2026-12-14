import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DocumentArchiveDownload } from "../../../../web/components/document-archive-download"

const f = vi.hoisted(() => ({
  session: { identity: "user", organizationId: 7, activeCompanyId: 12, activeCompanyReady: true },
  fetch: vi.fn(),
  admin: false,
}))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => f.session }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    permissionsReady: true,
    currentUser: { id: f.session.identity },
    checkPermission: (_resource: string, action: string) => ({ allowed: action === "read" || f.admin }),
  }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch: f.fetch }))
vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

describe("Document archive downloads", () => {
  const file = { documentId: "9007199254740993", companyId: 12n }
  beforeEach(() => {
    f.session.activeCompanyId = 12
    f.admin = false
    f.fetch.mockReset()
  })
  afterEach(cleanup)

  it("only offers discarded files to document administrators in the right company", () => {
    const { rerender } = render(<DocumentArchiveDownload {...file} kind="discard" />)
    expect(screen.queryByRole("button")).toBeNull()
    f.admin = true
    rerender(<DocumentArchiveDownload {...file} kind="discard" />)
    expect(screen.getByRole("button").textContent).toBe("documents.archive.all")
    f.session.activeCompanyId = 13
    rerender(<DocumentArchiveDownload {...file} kind="discard" />)
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("uses the current scope and exact ID and refuses a non-ZIP response", async () => {
    f.fetch.mockResolvedValue(new Response("unavailable"))
    render(<DocumentArchiveDownload {...file} kind="archive" />)
    fireEvent.click(screen.getByRole("button"))
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(f.fetch.mock.calls[0]?.[0]).toBe("/api/documents/archive?organizationId=7&companyId=12&documentId=9007199254740993&kind=archive")
  })

  it("cancels work on company changes", async () => {
    f.fetch.mockImplementation(() => new Promise(() => {}))
    const { rerender } = render(<DocumentArchiveDownload {...file} kind="archive" />)
    fireEvent.click(screen.getByRole("button"))
    const signal = f.fetch.mock.calls[0]?.[1].signal
    expect(signal.aborted).toBe(false)
    f.session.activeCompanyId = 13
    rerender(<DocumentArchiveDownload {...file} kind="archive" />)
    await waitFor(() => expect(signal.aborted).toBe(true))
  })
})
