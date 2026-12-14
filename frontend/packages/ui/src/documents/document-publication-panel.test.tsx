import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DocumentPublicationPanel } from "../../../../web/components/document-publication-panel"

const f = vi.hoisted(() => ({
  session: {
    identity: "author",
    activeCompanyId: 3,
    organizationId: 1,
    activeCompanyReady: true,
    companyIds: [3, 5],
  },
  permission: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => f.session }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    permissionsReady: true,
    currentUser: { id: f.session.identity },
    checkPermission: f.permission,
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/organization-company", () => ({
  useCompanies: () => ({
    data: [
      { id: 3, name: "Acme" },
      { id: 5, name: "Delta" },
    ],
  }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => f.fetch(...args),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, opts: Record<string, string>) =>
      (opts.defaultValue ?? key).replace(/{{(\w+)}}/g, (_, name) => opts[name]),
  }),
}))

const revision = {
  documentId: "6",
  versionId: "9007199254740993",
  versionNumber: 2,
  fileName: "Terms.txt",
  checksum: "ab".repeat(32),
}
const pending = {
  revision,
  status: "pending",
  reason: "Price update",
  author: "Author",
  submittedAt: "2026-03-04T00:00:00Z",
  canReview: false,
  canWithdraw: true,
  canDownload: true,
}
const props = { organizationId: 1n, companyId: 3n }
const results = (items: unknown[], draft: unknown = null) =>
  Response.json({ draft, items, hasMore: false })
beforeEach(() => {
  f.session.activeCompanyId = 3
  f.permission.mockReturnValue({ allowed: true })
  f.fetch.mockReset()
})
afterEach(cleanup)

describe("DocumentPublicationPanel", () => {
  it("binds the private draft to the exact version and sends only the reason and pin", async () => {
    f.fetch
      .mockResolvedValueOnce(results([], revision))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(results([pending]))
    render(<DocumentPublicationPanel {...props} documentId="6" />)
    const send = await screen.findByRole("button", { name: "Send for review" })
    expect((send as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "  Price update  " },
    })
    fireEvent.click(send)
    await screen.findByText("Price update")
    expect(f.fetch.mock.calls[0][0]).toBe(
      "/api/documents/publications?organizationId=1&companyId=3&offset=0&documentId=6",
    )
    expect(JSON.parse(f.fetch.mock.calls[1][1].body)).toEqual({
      action: "submit",
      documentId: "6",
      versionId: revision.versionId,
      checksum: revision.checksum,
      reason: "Price update",
    })
    expect(
      screen.queryByRole("button", { name: "Approve and publish" }),
    ).toBeNull()
  })
  it("confirms the publication audience and removes stale review state after conflicts", async () => {
    f.fetch
      .mockResolvedValueOnce(results([{ ...pending, canReview: true }]))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
    render(<DocumentPublicationPanel {...props} />)
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve and publish" }),
    )
    expect(
      screen.getByText("Publish this version to document readers at Acme?"),
    ).toBeTruthy()
    expect(f.fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Approve and publish" }))
    await screen.findByRole("alert")
    expect(screen.queryByText("Terms.txt")).toBeNull()
    expect(JSON.parse(f.fetch.mock.calls[1][1].body).action).toBe("publish")
  })
  it("clears file names and cancels pending reads on a company switch", async () => {
    f.fetch
      .mockResolvedValueOnce(results([pending]))
      .mockResolvedValueOnce(results([]))
    const { rerender } = render(<DocumentPublicationPanel {...props} />)
    await screen.findByText("Terms.txt")
    f.session.activeCompanyId = 5
    rerender(<DocumentPublicationPanel {...props} companyId={5n} />)
    expect(screen.queryByText("Terms.txt")).toBeNull()
    await waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(2))
    expect(f.fetch.mock.calls[0][1].signal.aborted).toBe(true)
  })
  it("requests archive results across the entire company and preserves exact identifiers", async () => {
    f.fetch
      .mockResolvedValueOnce(results([pending]))
      .mockResolvedValueOnce(
        results([{ ...pending, status: "archived", reason: "First copy" }]),
      )
    render(<DocumentPublicationPanel {...props} />)
    fireEvent.click(await screen.findByRole("button", { name: "Archive" }))
    await screen.findByText("First copy")
    expect(f.fetch.mock.calls[1][0]).toBe(
      "/api/documents/publications?organizationId=1&companyId=3&offset=0&status=archived",
    )
    expect(screen.queryByText("Price update")).toBeNull()
  })
  it("keeps a review note bound to the selected draft on refresh", async () => {
    f.fetch
      .mockResolvedValueOnce(results([], revision))
      .mockResolvedValueOnce(
        results([], {
          ...revision,
          versionId: "9007199254740994",
          fileName: "Revised.txt",
        }),
      )
    render(<DocumentPublicationPanel {...props} documentId="6" />)
    fireEvent.change(await screen.findByRole("textbox"), {
      target: { value: "Terms for prior draft" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
    await screen.findByText("Revised.txt")
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("")
  })
  it("hides private submissions without current version read access", () => {
    f.permission.mockReturnValue({ allowed: false })
    render(<DocumentPublicationPanel {...props} />)
    expect(f.fetch).not.toHaveBeenCalled()
  })
})
