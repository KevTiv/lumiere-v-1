import { installSelectDomShims } from "@lumiere/ui/components/select-test-utils"
import { it, expect, vi, afterEach } from "vitest"
import { cleanup, screen, fireEvent, render, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import SourceProfiles from "../../../../web/lib/source-profiles"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) => options.defaultValue,
  }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({
  apiFetch: (input: string, init?: RequestInit) => fetch(input, init),
}))
vi.mock("../../../../web/lib/use-authorized-people", () => ({
  useAuthorizedPeople: () => ({ status: "ready", options: [] }),
}))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const scope = { organizationId: 7, companyId: 4097, identity: "a".repeat(64) }
const company = { organizationId: "7", companyId: "4097" }
const assigned = { profileId: "1".repeat(32), revision: 2, role: "recipient" }
const common = {
  ...company,
  profileId: assigned.profileId,
  revision: assigned.revision,
  reviewToken: "c".repeat(64),
}
const fields = ["sale_amount", "product_label"]
const assignment = {
  ...common,
  fields,
  rows: [{ sale_amount: "14", product_label: "Restricted sample" }, { product_label: null }],
  commands: ["inspect", "request_review"],
}
const pending = {
  requestId: "2".repeat(32),
  status: "requested",
  reason: "amount",
  fields: ["sale_amount"],
  rows: [{ row: 1, proposal: { sale_amount: "14" } }],
}
function setup(reviewer: boolean) {
  const send = vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === "POST") {
      const body = JSON.parse(String(options.body))
      return Response.json({
        requestId: body.requestId ?? pending.requestId,
        status: body.decision ?? "requested",
      })
    }
    if (url.includes("/requests?"))
      return Response.json({ ...common, canReview: reviewer, requests: reviewer ? [pending] : [] })
    if (url.includes(assigned.profileId)) return Response.json(assignment)
    return Response.json({
      ...company,
      canPublish: reviewer,
      profiles: [{ ...assigned, role: reviewer ? "reviewer" : "recipient" }],
    })
  })
  vi.stubGlobal("fetch", send)
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <SourceProfiles scope={scope} />
    </QueryClientProvider>,
  )
  return send
}
async function choose(name: RegExp) {
  const picker = screen.getByRole<HTMLButtonElement>("combobox")
  await waitFor(() => expect(picker.disabled).toBe(false))
  installSelectDomShims()
  fireEvent.keyDown(picker, { key: "Enter" })
  fireEvent.click(screen.getByRole("option", { name }))
}
it("sends a recipient review with selected row reference, never its secret cell", async () => {
  const send = setup(false)
  await choose(/Assigned to me/)
  await screen.findByText("Restricted sample")
  fireEvent.click(screen.getByLabelText("sale amount"))
  fireEvent.click(screen.getByLabelText("1"))
  fireEvent.click(screen.getByText(/Request review/))
  await screen.findByText("Profile activity saved.")
  const actions = send.mock.calls.filter(([, options]) => options.method === "POST")
  expect(actions).toHaveLength(1)
  const body = JSON.parse(String(actions[0][1].body))
  expect(body.rows).toEqual([1])
  expect(body.fields).toEqual(["sale_amount"])
  expect(JSON.stringify(body)).not.toContain("Restricted sample")
})
it("publisher reads selected cells only, never a full task", async () => {
  const send = setup(true)
  await choose(/Shared by me/)
  const button = await screen.findByText("Acknowledge")
  expect(screen.queryByText("Restricted sample")).toBeNull()
  fireEvent.click(button)
  await screen.findByText("Profile activity saved.")
  const posts = send.mock.calls.filter(([, options]) => options.method === "POST")
  expect(posts).toHaveLength(1)
  expect(JSON.parse(String(posts[0][1].body))).toEqual({
    companyId: 4097,
    revision: 2,
    reviewToken: common.reviewToken,
    decision: "acknowledge",
  })
})
