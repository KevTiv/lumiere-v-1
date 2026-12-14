import { webcrypto } from "node:crypto"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PaymentReviewButton } from "../../../../web/components/payment-review-button"

const f = vi.hoisted(() => ({
  session: { identity: "reviewer", activeCompanyId: 3, organizationId: 1, activeCompanyReady: true },
  fetch: vi.fn(),
}))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => f.session }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: true, currentUser: { id: f.session.identity } }),
}))
vi.mock("@lumiere/query-hooks/hooks/settings", () => ({
  useCurrencies: () => ({ data: [{ id: 2, code: "EUR" }] }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => f.fetch(...args),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").at(-1), i18n: { language: "en" } }),
}))

const hash = "sha256:" + "ab".repeat(32)
const task = { id: 7, revision: 3, organizationId: 1, companyId: 3, subjectId: 15, subjectRevisionHash: hash }
const props = { task, organizationId: 1, companyId: 3, actor: "", disabled: false, approve: vi.fn() }
const manifest = {
  payment: { paymentId: "15", revisionHash: hash, reference: "Invoice 13", settlement: 12, currencyId: "2", partnerId: null },
  files: [{
    documentId: "5", versionId: "12", versionNumber: 2, fileName: "receipt.txt",
    checksum: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  }],
}
const open = () => fireEvent.click(screen.getByTestId("approval-review-payment-7"))
const approve = () => screen.getByTestId("approval-approve-7") as HTMLButtonElement
const download = async () => fireEvent.click(await screen.findByRole("button", { name: "download" }))

beforeEach(() => {
  f.session.activeCompanyId = 3
  f.fetch.mockReset()
  props.approve.mockClear()
  vi.stubGlobal("crypto", webcrypto)
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Payment review", () => {
  it("only enables the exact decision after downloading and checking the submitted file", async () => {
    const objectURL = vi.fn(() => "blob:test")
    class DownloadURL extends URL {
      static createObjectURL = objectURL
      static revokeObjectURL = vi.fn()
    }
    vi.stubGlobal("URL", DownloadURL)
    f.fetch.mockResolvedValueOnce(Response.json(manifest)).mockResolvedValueOnce(new Response("abc"))
    render(<PaymentReviewButton {...props} />)
    open()
    await screen.findByText("receipt.txt")
    expect(approve().disabled).toBe(true)
    await download()
    await waitFor(() => expect(approve().disabled).toBe(false))
    expect(objectURL).toHaveBeenCalledOnce()
    expect(f.fetch.mock.calls[1][0]).toBe("/api/documents/payment-review?organizationId=1&companyId=3&taskId=7&revision=3&versionId=12")
    fireEvent.click(approve())
    expect(props.approve).toHaveBeenCalledOnce()
  })

  it("rejects changed bytes for an authorized delegate and clears the review on a company switch", async () => {
    f.fetch.mockResolvedValueOnce(Response.json(manifest)).mockResolvedValueOnce(new Response("xyz"))
    const actor = "12".repeat(32)
    const view = render(<PaymentReviewButton {...props} actor={actor} />)
    open()
    await download()
    expect(f.fetch.mock.calls[1][0]).toContain("actingFor=" + actor + "&versionId=12")
    await screen.findByRole("alert")
    expect(approve().disabled).toBe(true)
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
    f.session.activeCompanyId = 5
    view.rerender(<PaymentReviewButton {...props} actor={actor} />)
    expect(screen.queryByTestId("approval-approve-7")).toBeNull()
    open()
    expect(f.fetch).toHaveBeenCalledTimes(2)
    expect(props.approve).not.toHaveBeenCalled()
  })
})
