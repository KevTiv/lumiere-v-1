import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { AgreementsWorkspace } from "../../../../web/app/(modules)/documents/agreements/agreements-workspace"

const access = vi.hoisted(() => ({
  companyId: 7 as number | null, identity: "viewer", allowed: true, query: vi.fn(),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ organizationId: 3, identity: access.identity }),
}))
vi.mock("@lumiere/query-hooks/hooks/use-operating-company", () => ({
  useOperatingCompanyId: () => access.companyId,
}))
vi.mock("@lumiere/query-hooks/hooks/documents", () => ({ useAgreementDocuments: access.query }))
vi.mock("../lib/rbac-context", () => ({
  useRBAC: () => ({ currentUser: { id: "viewer" }, permissionsReady: true, checkPermission: () => ({ allowed: access.allowed }) }),
}))

afterEach(cleanup)

it("only displays terms after a successful scoped read and removes them on company, actor or permission changes", () => {
  const agreement = {
    agreementId: "A1", title: "Confidential agreement", state: "draft", organizationId: 3, companyId: 7,
    counterparty: { displayName: "Supplier" }, documentId: 8, commitments: [], revisions: [], erpLinks: [],
  }
  const doc = { id: 8n, companyId: 7n, metadata: JSON.stringify({ commercialAgreement: agreement }) }
  const ready = { data: [doc], isSuccess: true, isFetchedAfterMount: true }
  access.query.mockReturnValue({ ...ready, isFetchedAfterMount: false })
  const { rerender } = render(<AgreementsWorkspace />)
  const hidden = () => expect(screen.queryAllByText(agreement.title)).toHaveLength(0)
  hidden()
  access.query.mockReturnValue(ready)
  rerender(<AgreementsWorkspace />)
  expect(access.query).toHaveBeenLastCalledWith(3, 7, "viewer")
  expect(screen.getAllByText(agreement.title).length).toBeGreaterThan(0)
  access.query.mockReturnValue({ ...ready, isSuccess: false, isError: true })
  rerender(<AgreementsWorkspace />)
  hidden()
  access.query.mockReturnValue(ready)
  access.companyId = 9
  rerender(<AgreementsWorkspace />)
  hidden()
  access.companyId = null
  rerender(<AgreementsWorkspace />)
  hidden()
  access.companyId = 7
  access.allowed = false
  rerender(<AgreementsWorkspace />)
  hidden()
  access.allowed = true
  access.identity = "other"
  rerender(<AgreementsWorkspace />)
  hidden()
})
