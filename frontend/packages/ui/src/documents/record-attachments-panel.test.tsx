import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RecordDocumentAttachments } from "../../../../web/components/record-document-attachments"

const source = {
  id: "9007199254740993",
  organizationId: "7",
  companyId: "3",
  name: "Signed agreement",
  fileName: "agreement.pdf",
  resId: "24",
  resModel: "sale_order",
  isDeleted: false,
}

const fixture = vi.hoisted(() => ({
  canRead: true,
  canReadVersions: true,
  failed: false,
  rows: [] as Record<string, unknown>[],
}))

vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ identity: "buyer" }),
}))
vi.mock("@lumiere/query-hooks/hooks/use-operating-company", () => ({
  useOperatingCompanyBigInt: () => 3n,
}))
vi.mock("@lumiere/query-hooks/hooks/documents", () => ({
  useDocuments: () => ({
    data: fixture.rows,
    isLoading: false,
    isSuccess: !fixture.failed,
    isError: fixture.failed,
    error: fixture.failed ? { status: 403 } : undefined,
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    checkPermission: (resource: string, action: string) => ({
      allowed: resource === "document_version" && action === "read" && fixture.canReadVersions,
    }),
  }),
}))
vi.mock("../../../../web/lib/use-managed-document-upload", () => ({
  useManagedDocumentUpload: () => ({ canRead: fixture.canRead, rows: [] }),
}))
vi.mock("../../../../web/components/document-upload-receipts", () => ({
  DocumentUploadReceipts: () => null,
}))
vi.mock("../../../../web/components/document-viewer-dialog", () => ({
  DocumentViewerDialog: () => null,
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; name?: string }) =>
      (options?.defaultValue ?? key).replace("{{name}}", options?.name ?? ""),
  }),
}))

const props = { organizationId: 7n, resId: 24n, resModel: "sale_order" }

beforeEach(() => {
  fixture.canRead = true
  fixture.canReadVersions = true
  fixture.failed = false
  fixture.rows = [source]
})
afterEach(cleanup)

describe("linked ERP attachment history", () => {
  it("links only permitted files on this record to their exact Versions tab", () => {
    fixture.rows.push(
      { ...source, id: "11", companyId: "4" },
      { ...source, id: "12", organizationId: "8" },
      { ...source, id: "13", isDeleted: true },
      { ...source, id: "14", resModel: "purchase_order" },
      { ...source, id: "15", resId: "25" },
      { ...source, id: "16?tab=other" },
      { ...source, id: Number.MAX_SAFE_INTEGER + 2 },
    )
    render(<RecordDocumentAttachments {...props} />)
    const links = screen.getAllByRole("link")
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute("href")).toBe("/documents/9007199254740993?tab=versions")
    expect(links[0]?.getAttribute("aria-label")).toBe("Versions of Signed agreement")
  })

  it("removes the link immediately on revoked access or denied reads", () => {
    const { rerender } = render(<RecordDocumentAttachments {...props} />)
    expect(screen.getByRole("link")).toBeTruthy()
    fixture.canReadVersions = false
    rerender(<RecordDocumentAttachments {...props} />)
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.getByRole("button", { name: "Signed agreement" })).toBeTruthy()
    fixture.canReadVersions = true
    fixture.canRead = false
    rerender(<RecordDocumentAttachments {...props} />)
    expect(screen.queryByRole("link")).toBeNull()
    fixture.canRead = true
    fixture.failed = true
    rerender(<RecordDocumentAttachments {...props} />)
    expect(screen.queryByRole("link")).toBeNull()
  })
})
