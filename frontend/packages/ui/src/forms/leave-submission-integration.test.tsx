import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { useTranslation } from "@lumiere/i18n"
import { newLeaveRequestForm } from "../lib/hr-form-configs"
import { mergeSelectOptionsForFields } from "../lib/form-config-merge"
import { useLeaveSubmission } from "../../../../web/app/(modules)/hr/use-leave-submission"

const mocks = vi.hoisted(() => ({ command: vi.fn(), review: vi.fn(), rows: vi.fn(), legacy: vi.fn() }))
vi.mock("@lumiere/ui", async () => ({
  FormModal: (await import("./form-modal")).FormModal,
  mergeFieldDefaultValues: (await import("../lib/form-config-merge")).mergeFieldDefaultValues,
}))
vi.mock("@lumiere/query-hooks/hooks/ai-forms", () => ({
  useAiFormSuggest: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("@lumiere/query-hooks/hooks/hr", () => {
  const mutation = () => ({ mutateAsync: mocks.legacy })
  return { useApproveLeave: mutation, useSubmitLeave: mutation, useRefuseLeave: mutation, useResetLeaveToDraft: mutation }
})
vi.mock("@lumiere/query-hooks/http", () => ({ fetchQueryList: mocks.rows, rqBigIntKey: String }))
vi.mock("../../../../web/components/submission-review", async importOriginal => ({
  ...await importOriginal<typeof import("../../../../web/components/submission-review")>(),
  fetchSubmissionReview: mocks.review, runSubmissionCommand: mocks.command,
}))

const row = {
  organizationId: "1", companyId: "2", id: "9007199254740993", state: "Confirm",
  dateFrom: "1772323200123456", dateTo: "1772409600000000", numberOfDays: 2,
  leaveTypeId: "9007199254740994", notes: "Private information",
}
const other = { ...row, id: "19" }
const review = {
  state: "Confirm", revision: "9007199254740995", resubmitted: true, kind: "leave",
  lines: [{ recordId: row.id, previousSubmittedAt: row.dateFrom, submittedAt: row.dateTo,
    fields: [{ field: "number_of_days", before: 1.5, after: 2 }] }],
}
const client = new QueryClient()
function Harness({ company = 2n, granted = true }: { company?: bigint; granted?: boolean }) {
  const { t } = useTranslation()
  const controller = useLeaveSubmission({
    organizationId: 1n, companyId: company, workspace: "workspace-" + company, ready: true,
    canUpdate: true, canApprove: granted, form: mergeSelectOptionsForFields(newLeaveRequestForm(t), {
      leaveTypeId: [{ value: row.leaveTypeId, label: "Annual leave" }],
    }),
  })
  return <>
    <button onClick={() => controller.open("approve", [row])}>Open approval</button>
    <button onClick={() => controller.open("approve", [row, other])}>Approve both</button>
    <button onClick={() => controller.open("submit", [{ ...row, state: "Draft" }])}>Submit draft</button>
    {controller.modal}
  </>
}
function ui(company = 2n, granted = true) {
  return <QueryClientProvider client={client}><Harness company={company} granted={granted} /></QueryClientProvider>
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  Element.prototype.scrollIntoView ??= () => {}
})
beforeEach(() => {
  vi.resetAllMocks()
  mocks.review.mockResolvedValue(review)
  mocks.rows.mockResolvedValue([row])
})
afterEach(() => { cleanup(); client.clear() })

describe("reviewing submitted leave", () => {
  it("shows a real comparison and sends only the displayed revision and stage", async () => {
    mocks.rows.mockResolvedValueOnce([row]).mockResolvedValue([{ ...row, state: "Validated" }])
    render(ui())
    fireEvent.click(screen.getByText("Open approval"))
    const diff = await screen.findByTestId("submission-review")
    expect(diff.textContent).toContain("1.5")
    expect(screen.queryByText(row.notes)).toBeNull()
    expect(mocks.command).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mocks.review).toHaveBeenCalledOnce()
    expect(mocks.legacy).not.toHaveBeenCalled()
    expect(mocks.command).toHaveBeenCalledWith({
      command: "decide_leave_submission", organizationId: 1n, companyId: 2n,
      payload: { leaveId: row.id, expectedRevision: review.revision, expectedState: "Confirm", decision: "approve" },
    })
  })

  it("shows each selected comparison and retries only the outstanding approval", async () => {
    mocks.review.mockResolvedValueOnce(review).mockResolvedValueOnce({
      ...review, revision: "22", lines: [{ ...review.lines[0], recordId: other.id }],
    })
    mocks.rows.mockResolvedValueOnce([row, other]).mockResolvedValue([
      { ...row, state: "Validated" }, { ...other, state: "Validated" },
    ])
    mocks.command.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Please try again"))
    render(ui())
    fireEvent.click(screen.getByText("Approve both"))
    expect(await screen.findAllByTestId("submission-review")).toHaveLength(2)
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    await screen.findByText("Please try again")
    expect(screen.getAllByTestId("submission-review")).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mocks.command.mock.calls.map(([request]) => request.payload.expectedRevision))
      .toEqual([review.revision, "22", "22"])
  })

  it("employees can correct a returned draft while private notes and employee identity remain fixed", async () => {
    mocks.review.mockResolvedValue({ ...review, state: "Draft", canCorrect: true, resubmitted: false, lines: [] })
    mocks.rows.mockResolvedValueOnce([{ ...row, state: "Draft" }])
    render(ui())
    fireEvent.click(screen.getByText("Submit draft"))
    const days = await screen.findByTestId("form-field-numberOfDays")
    expect(screen.queryByTestId("form-field-notes")).toBeNull()
    expect(screen.queryByTestId("form-field-employeeId")).toBeNull()
    fireEvent.change(days, { target: { value: "1.5" } })
    fireEvent.click(screen.getByTestId("form-submit-correct-leave"))
    await waitFor(() => expect(mocks.command).toHaveBeenCalledWith({
      command: "resubmit_leave", companyId: 2n, organizationId: 1n,
      payload: {
        leaveId: row.id, expectedRevision: review.revision,
        correction: { leaveTypeId: row.leaveTypeId, dateFrom: row.dateFrom, dateTo: row.dateTo, numberOfDays: 1.5 },
      },
    }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("keeps a failed decision visible and clears private review data on loss of access", async () => {
    const mounted = render(ui())
    fireEvent.click(screen.getByText("Open approval"))
    await screen.findByTestId("submission-review")
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    expect((await screen.findByRole("alert")).textContent).toContain("pending workflow review")
    mounted.rerender(ui(2n, false))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mocks.command).toHaveBeenCalledOnce()
  })

  it("does not offer correction fields on a first submission or to a different employee", async () => {
    mocks.review.mockResolvedValue({ ...review, state: "Draft", canCorrect: false, resubmitted: false, lines: [] })
      .mockResolvedValueOnce({ state: "Draft", revision: null, resubmitted: false, lines: [] })
    mocks.rows.mockResolvedValue([{ ...row, state: "Draft" }])
    const mounted = render(ui())
    fireEvent.click(screen.getByText("Submit draft"))
    await waitFor(() => expect(mocks.legacy).toHaveBeenCalledWith(row.id))
    fireEvent.click(screen.getByText("Submit draft"))
    await screen.findByRole("dialog")
    expect(screen.queryByTestId("form-field-dateTo")).toBeNull()
    mounted.rerender(ui(3n))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mocks.command).not.toHaveBeenCalled()
  })
})
