import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mutations = vi.hoisted(() => ({ submit: vi.fn(), approve: vi.fn(), refuse: vi.fn(), allowed: true, actor: "first" }))
const review = vi.hoisted(() => ({ status: "ready", refetch: vi.fn(), request: vi.fn() }))
vi.mock("../../../../web/components/submission-review", async importOriginal => ({
  ...await importOriginal<typeof import("../../../../web/components/submission-review")>(),
  useSubmissionReview: (scope: { kind: string; organizationId: bigint; companyId: bigint; subjectId: string }, enabled: boolean) => {
    if (enabled) review.request(scope)
    const data = {
      ...scope, state: review.status === "stale" ? "Refused" : "Submitted",
      revision: review.status === "legacy" ? null : "9007199254740996",
      resubmitted: review.status !== "legacy",
      lines: review.status === "legacy" ? [] : [{
        recordId: scope.subjectId === "4" ? "72" : "71",
        previousContainerId: "63",
        previousSubmittedAt: "1772323200123456", submittedAt: "1772409600000000",
        fields: [
          { field: "total_amount", before: 80.25, after: 95.75 },
          { field: "attachment_ids", before: ["9007199254740994"], after: ["9007199254740995"] },
        ],
      }],
    }
    return {
      data: enabled && !["loading", "error"].includes(review.status) ? data : undefined,
      isFetching: enabled && review.status === "loading",
      isError: enabled && review.status === "error",
      refetch: review.refetch,
    }
  },
}))
vi.mock("@lumiere/query-hooks/hooks/expenses", () => ({
  useSubmitExpenseSheet: () => ({ mutateAsync: mutations.submit }),
  useApproveExpenseSheet: () => ({ mutateAsync: mutations.approve }),
  useRefuseExpenseSheet: () => ({ mutateAsync: mutations.refuse }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({ useRBAC: () => ({ currentUser: { id: mutations.actor }, permissionsReady: true, checkPermission: () => ({ allowed: mutations.allowed }) }) }))
import { useExpenseReportDecision } from "../../../../web/app/(modules)/expenses/expense-report-decision"

function Harness({ enabled = true, companyId = 2n }: { enabled?: boolean; companyId?: bigint }) {
  const decision = useExpenseReportDecision(1n, companyId, enabled)
  const report = { id: "9007199254740993", name: "Trip", state: "Submitted", organizationId: 1n, companyId: 2n }
  return <>
    <button onClick={() => decision.open("refuse", report)}>Open refusal</button>
    <button onClick={() => decision.open("submit", { ...report, state: "Draft" })}>Open submission</button>
    <button onClick={() => decision.openApprovals([report, report, { ...report, id: "4", name: "Training" }])}>Approve selected</button>
    <button onClick={() => decision.openApprovals([report, { ...report, id: "7", companyId: 3n }])}>Approve mixed</button>
    {decision.modal}
  </>
}
afterEach(cleanup)
beforeEach(() => { vi.clearAllMocks(); mutations.allowed = true; mutations.actor = "first"; review.status = "ready" })

describe("shared report decisions", () => {
  it("requires a refusal reason and retains it after a failed request", async () => {
    mutations.refuse.mockRejectedValue(new Error("Approval changed; refresh this report"))
    render(<Harness />)
    fireEvent.click(screen.getByText("Open refusal"))
    expect(review.request).toHaveBeenLastCalledWith({
      kind: "expense", organizationId: 1n, companyId: 2n, subjectId: "9007199254740993",
    })
    expect(screen.getByText("Expense #71 · Previously on report #63")).toBeTruthy()
    const comparison = screen.getByTestId("history-field-diff")
    expect(comparison.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("80.25")
    expect(comparison.querySelector('[data-diff-mark="added"]')?.textContent).toContain("95.75")
    expect(comparison.textContent).toContain("#9007199254740994")
    expect(comparison.textContent).toContain("#9007199254740995")
    fireEvent.click(screen.getByRole("button", { name: "Refuse" }))
    expect(mutations.refuse).not.toHaveBeenCalled()
    fireEvent.change(screen.getByTestId("expense-report-refuse-reason"), { target: { value: "Receipt does not match" } })
    fireEvent.click(screen.getByRole("button", { name: "Refuse" }))
    await screen.findByText("Approval changed; refresh this report")
    expect((screen.getByTestId("expense-report-refuse-reason") as HTMLTextAreaElement).value).toBe("Receipt does not match")
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(mutations.refuse).toHaveBeenCalledWith({ sheetId: "9007199254740993", params: { reason: "Receipt does not match" } })
  })
  it("reviews each selected report before approval and never repeats a successful decision", async () => {
    mutations.approve.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Try again")).mockResolvedValueOnce(undefined)
    render(<Harness />)
    fireEvent.click(screen.getByText("Approve selected"))
    expect(screen.getByText("Expense #71 · Previously on report #63")).toBeTruthy()
    expect(mutations.approve).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    await screen.findByText("Expense #72 · Previously on report #63")
    expect(screen.queryByText("Expense #71 · Previously on report #63")).toBeNull()
    expect(mutations.approve.mock.calls).toEqual([["9007199254740993"]])
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    await screen.findByText("Try again")
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mutations.approve.mock.calls).toEqual([["9007199254740993"], ["4"], ["4"]])
  })
  it("blocks a decision until the exact report review loads and clears it on a company change", async () => {
    review.status = "loading"
    const mounted = render(<Harness />)
    fireEvent.click(screen.getByText("Approve selected"))
    const confirm = screen.getByRole("button", { name: "Approve" })
    fireEvent.click(confirm)
    review.status = "error"
    mounted.rerender(<Harness />)
    fireEvent.click(confirm)
    expect(mutations.approve).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(review.refetch).toHaveBeenCalledOnce()
    review.status = "ready"
    mounted.rerender(<Harness />)
    expect(screen.getByText("Expense #71 · Previously on report #63")).toBeTruthy()
    mounted.rerender(<Harness companyId={3n} />)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mutations.approve).not.toHaveBeenCalled()
  })
  it("submits a draft without asking for evidence that does not exist yet", async () => {
    review.status = "error"
    render(<Harness />)
    fireEvent.click(screen.getByText("Open submission"))
    fireEvent.click(screen.getByRole("button", { name: "Submit for approval" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mutations.submit).toHaveBeenCalledWith("9007199254740993")
    expect(review.request).not.toHaveBeenCalled()
  })
  it("keeps the standard decision when a historical report has no captured submission", () => {
    review.status = "legacy"
    render(<Harness />)
    fireEvent.click(screen.getByText("Approve selected"))
    expect(screen.queryByTestId("submission-review")).toBeNull()
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(false)
  })
  it("blocks already decided reports and closes if the approval permission is withdrawn", async () => {
    review.status = "stale"
    const mounted = render(<Harness />)
    fireEvent.click(screen.getByText("Approve selected"))
    expect(screen.getByText(/selected record is no longer available/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Approve" }))
    expect(mutations.approve).not.toHaveBeenCalled()
    review.status = "ready"
    mounted.rerender(<Harness />)
    expect(screen.getByText("Expense #71 · Previously on report #63")).toBeTruthy()
    mutations.allowed = false
    mounted.rerender(<Harness />)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
  it("rejects a mixed-company selection and drops an unsent reason on account switch", async () => {
    const mounted = render(<Harness />)
    fireEvent.click(screen.getByText("Approve mixed"))
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.click(screen.getByText("Open refusal"))
    fireEvent.change(screen.getByTestId("expense-report-refuse-reason"), { target: { value: "Private review" } })
    mutations.actor = "second"
    mounted.rerender(<Harness />)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    fireEvent.click(screen.getByText("Open refusal"))
    expect((screen.getByTestId("expense-report-refuse-reason") as HTMLTextAreaElement).value).toBe("")
    expect(mutations.refuse).not.toHaveBeenCalled()
    expect(mutations.approve).not.toHaveBeenCalled()
  })
  it("blocks dismissal and duplicate dispatch while pending, then closes only on resolution", async () => {
    let resolve!: () => void
    mutations.refuse.mockImplementation(() => new Promise<void>(done => { resolve = done }))
    render(<Harness />)
    fireEvent.click(screen.getByText("Open refusal"))
    fireEvent.change(screen.getByTestId("expense-report-refuse-reason"), { target: { value: "Missing receipt" } })
    const confirm = screen.getByRole("button", { name: "Refuse" })
    fireEvent.click(confirm); fireEvent.click(confirm)
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(mutations.refuse).toHaveBeenCalledOnce()
    expect(screen.getByRole("dialog")).toBeTruthy()
    await act(async () => { resolve() })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
  it("does not offer a decision without its backend permission", () => {
    mutations.allowed = false
    render(<Harness />)
    fireEvent.click(screen.getByText("Open refusal"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(mutations.refuse).not.toHaveBeenCalled()
  })
  it("does not open or dispatch when its source is unavailable", () => {
    render(<Harness enabled={false} />)
    fireEvent.click(screen.getByText("Open refusal"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(mutations.refuse).not.toHaveBeenCalled()
  })
})
