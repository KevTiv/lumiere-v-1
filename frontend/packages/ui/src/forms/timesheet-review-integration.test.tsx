import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const request = vi.hoisted(() => vi.fn())
const readback = vi.hoisted(() => vi.fn())
const unguarded = vi.hoisted(() => vi.fn())
vi.mock("@lumiere/ui", () => import("./form-modal"))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch: request }))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ activeCompanyId: 8, organizationId: 7, activeCompanyReady: true, identity: "logger" }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ currentUser: { id: "logger" }, permissionsReady: true }),
}))
vi.mock("../../../query-hooks/src/http", async importOriginal => ({
  ...await importOriginal<typeof import("../../../query-hooks/src/http")>(),
  fetchQueryList: readback,
}))
vi.mock("@lumiere/query-hooks/hooks/projects", async importOriginal => ({
  useValidateTimesheets: () => ({ mutateAsync: unguarded }),
  useRejectTimesheets: () => ({ mutateAsync: unguarded }),
  useReviewedTimesheetCommand: (await importOriginal<typeof import("@lumiere/query-hooks/hooks/projects")>()).useReviewedTimesheetCommand,
}))

import { TimesheetReviewDialog } from "../../../../web/app/(modules)/projects/timesheet-review-dialog"

const row = { id: "9007199254740993", companyId: 8, organizationId: 7, unitAmount: 3, name: "Site visit" }
const review = {
  kind: "timesheet", subjectId: row.id, companyId: "8", organizationId: "7", state: "draft",
  revision: "9007199254740994", rejectionId: null, canCorrect: false, resubmitted: true,
  lines: [{
    recordId: row.id, reason: "Wrong hours", submittedAt: "1772323200123456", previousSubmittedAt: "1772236800123456",
    fields: [{ field: "unit_amount", before: 2, after: 3 }],
  }],
}
function mount(action: "validate" | "resubmit" = "validate") {
  const client = new QueryClient()
  readback.mockResolvedValue([{ ...row, validationStatus: action === "resubmit" ? "draft" : "validated" }])
  const onClose = vi.fn()
  const rows = [{ ...row, validationStatus: action === "resubmit" ? "rejected" : "draft" }]
  render(
    <QueryClientProvider client={client}>
      <TimesheetReviewDialog organizationId={7n} companyId={8n} action={action} online
        scopeKey="7/8/logger" source="timesheets" onClose={onClose} tasks={[]} approvals={[]}
        rows={rows} currentRows={rows} />
    </QueryClientProvider>,
  )
  return { client, onClose }
}

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  request.mockImplementation(() => Promise.resolve(Response.json(review)))
})

it("shows both submitted hour totals and sends the revision on screen to the guarded decision", async () => {
  const { onClose } = mount()
  expect(await screen.findByTestId("submission-review")).toBeTruthy()
  expect(screen.getByText("2")).toBeTruthy()
  expect(screen.getByText("3")).toBeTruthy()
  expect(screen.getByText(/Wrong hours/)).toBeTruthy()
  fireEvent.click(screen.getByTestId("form-submit-projects-validate-timesheets"))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(unguarded).not.toHaveBeenCalled()
  expect(readback).toHaveBeenCalledWith("/api/query/timesheets", expect.any(String))
  expect(JSON.parse(request.mock.calls[1]![1].body)).toEqual({
    command: "decide_timesheet_submissions", companyId: "8", organizationId: "7",
    payload: { decision: "validate", lines: [{ subjectId: row.id, expectedSubmissionId: review.revision }] },
  })
})

it("keeps a changed revision from being approved during the same dialog", async () => {
  const { client } = mount()
  await screen.findByTestId("submission-review")
  act(() => { client.setQueriesData({ queryKey: ["submission-review"] }, { ...review, revision: "9007199254740995" }) })
  expect(await screen.findByText("projects.timesheets.stale")).toBeTruthy()
  const submit = screen.getByTestId("form-submit-projects-validate-timesheets") as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  fireEvent.click(submit)
  expect(request).toHaveBeenCalledTimes(1)
  expect(unguarded).not.toHaveBeenCalled()
})

it("sends a correction for the exact rejection without stale rates or project overrides", async () => {
  request.mockResolvedValueOnce(Response.json({
    ...review, canCorrect: true, state: "rejected", rejectionId: "17", lines: [], resubmitted: false,
  }))
  const { onClose } = mount("resubmit")
  fireEvent.change(await screen.findByTestId("form-field-unitAmount"), { target: { value: "4" } })
  fireEvent.click(screen.getByTestId("form-submit-projects-resubmit-timesheet"))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(JSON.parse(request.mock.calls[1]![1].body)).toEqual({
    command: "resubmit_timesheet", companyId: "8", organizationId: "7",
    payload: { subjectId: row.id, expectedSubmissionId: review.revision, expectedRejectionId: "17", unitAmount: 4 },
  })
})

it("retains existing first-submission commands after confirmation", async () => {
  request.mockResolvedValueOnce(Response.json({ ...review, resubmitted: false, lines: [] }))
  const { onClose } = mount()
  fireEvent.click(await screen.findByTestId("form-submit-projects-validate-timesheets"))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(request).toHaveBeenCalledTimes(1)
  expect(unguarded).toHaveBeenCalledWith({ companyId: 8n, timesheetIds: [row.id] })
})

it("keeps denied reviews and another employee's rejected entry out of the editor", async () => {
  request.mockResolvedValueOnce(Response.json({ ...review, state: "rejected", canCorrect: false, rejectionId: "17" }))
  mount("resubmit")
  expect(await screen.findByText("common.submissionReview.unavailable")).toBeTruthy()
  expect(screen.queryByTestId("form-field-unitAmount")).toBeNull()
  expect(screen.queryByTestId("form-submit-projects-resubmit-timesheet")).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
})
