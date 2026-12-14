import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { SpecialistTools } from "../../../../web/components/specialist-tools"
import { PreviewComposer } from "../../../../web/app/(modules)/presentation-preview/preview-composer"

const state = vi.hoisted(() => ({
  path: "/reports",
  search: "",
  company: 7,
  push: vi.fn(),
  replace: vi.fn(),
  fetch: vi.fn(),
}))
vi.mock("next/navigation", () => ({
  usePathname: () => state.path,
  useSearchParams: () => new URLSearchParams(state.search),
  useRouter: () => ({ push: state.push, replace: state.replace }),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    organizationId: 4,
    activeCompanyId: state.company,
    activeCompanyReady: true,
    companyIds: [7, 8],
    identity: "operator",
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    permissionsReady: true,
    isAdmin: () => true,
    checkPermission: () => ({ allowed: true }),
  }),
}))
vi.mock("@lumiere/ui/entity-views/record-business-history", () => ({
  ModuleBusinessHistory: () => null,
  RecordBusinessHistory: () => null,
}))
vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

beforeEach(() => {
  state.company = 7
  state.search = ""
  state.fetch.mockReset()
  vi.stubGlobal("fetch", state.fetch)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it("returns from Trackers to the exact Reports tab and filters", () => {
  state.path = "/reports"
  state.search = "tab=reports&period=30d&filter=id%3A22"
  const { rerender } = render(<SpecialistTools firstOrgProfile={false} />)
  fireEvent.click(screen.getByTestId("specialist-open-trackers"))
  expect(state.push).toHaveBeenCalledWith("/trackers?period=30d")
  state.path = "/trackers"
  state.search = "period=30d"
  rerender(<SpecialistTools firstOrgProfile={false} />)
  fireEvent.click(screen.getByTestId("specialist-return"))
  expect(state.replace).toHaveBeenCalledWith("/reports?tab=reports&period=30d&filter=id%3A22", {
    scroll: false,
  })
})

it("clears the return action when the active company changes", () => {
  state.path = "/fleet"
  const { rerender } = render(<SpecialistTools firstOrgProfile={false} />)
  fireEvent.click(screen.getByTestId("specialist-open-map"))
  state.path = "/map"
  rerender(<SpecialistTools firstOrgProfile={false} />)
  expect(screen.getByTestId("specialist-return")).toBeTruthy()
  for (const company of [8, 7]) {
    state.company = company
    rerender(<SpecialistTools firstOrgProfile={false} />)
    expect(screen.queryByTestId("specialist-return")).toBeNull()
  }
})

it("only offers the editor after the server authorizes fields for the current scope", async () => {
  state.path = "/accounting"
  state.search = "tab=journal-entries"
  state.fetch
    .mockResolvedValueOnce(Response.json({ fields: ["id"] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  const { rerender } = render(<SpecialistTools firstOrgProfile />)
  expect(state.fetch).not.toHaveBeenCalled()
  rerender(<SpecialistTools firstOrgProfile={false} />)
  expect(await screen.findByTestId("specialist-open-presentation-preview")).toBeTruthy()
  state.company = 8
  rerender(<SpecialistTools firstOrgProfile={false} />)
  await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2))
  expect(screen.queryByTestId("specialist-open-presentation-preview")).toBeNull()
})

it("previews the local definition with its evidence and returns focus without saving", async () => {
  const preview = vi.fn()
  state.fetch.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === "/api/presentation/drafts" && !init.method) return Response.json({ drafts: [] })
    if (path !== "/api/presentation/preview") throw new Error("Unexpected request")
    if (!init.method) return Response.json({ applicationContract: "test-contract", fields: ["id", "name"] })
    const { definition } = JSON.parse(String(init.body))
    preview(definition)
    return Response.json({ definition, collections: [] })
  })
  render(<PreviewComposer organizationId={4} />)
  const title = (await screen.findByLabelText("Module title")) as HTMLInputElement
  fireEvent.change(title, { target: { value: "Daily collections" } })
  fireEvent.change(screen.getByLabelText("Accepted decision IDs"), { target: { value: "12, 14" } })
  fireEvent.click(screen.getByRole("button", { name: "Preview module" }))
  const heading = await screen.findByRole("heading", { name: "Daily collections" })
  expect(document.activeElement).toBe(heading)
  expect(preview).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Daily collections",
      evidenceBinding: { companyId: "7", decisionIds: ["12", "14"], claimIds: [] },
    }),
  )
  fireEvent.click(screen.getByRole("button", { name: "specialistTools.backToEditor" }))
  expect(document.activeElement).toBe(title)
  expect(title.value).toBe("Daily collections")
  expect((screen.getByLabelText("Accepted decision IDs") as HTMLInputElement).value).toBe("12, 14")
  expect(state.fetch).toHaveBeenCalledTimes(3)
})

it("takes an exact Activity event into Forensics and returns to the selected event", async () => {
  state.path = "/purchasing"
  state.search = "tab=orders&history=activity&historyCompany=7&historyEvent=org%3A42"
  const { rerender } = render(<SpecialistTools firstOrgProfile={false} />)
  fireEvent.click(await screen.findByTestId("specialist-open-forensics"))
  expect(state.push).toHaveBeenCalledWith("/forensics?area=purchasing&historyCompany=7&historyEvent=org%3A42")
  state.path = "/forensics"
  state.search = "area=sales"
  rerender(<SpecialistTools firstOrgProfile={false} />)
  fireEvent.click(screen.getByTestId("specialist-return"))
  expect(state.replace).toHaveBeenCalledWith(
    "/purchasing?tab=orders&history=activity&historyCompany=7&historyEvent=org%3A42",
    { scroll: false },
  )
})

it("keeps local edits on a mismatched preview, an unavailable service and a save conflict", async () => {
  state.fetch
    .mockResolvedValueOnce(Response.json({ applicationContract: "test-contract", fields: ["id"] }))
    .mockResolvedValueOnce(Response.json({ drafts: [] }))
    .mockImplementationOnce(async (_path: string, init: RequestInit) => {
      const { definition } = JSON.parse(String(init.body))
      return Response.json({ definition: { ...definition, baseRevision: "9" }, collections: [] })
    })
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ revision: "11" }, { status: 409 }))
  render(<PreviewComposer organizationId={4} />)
  const title = (await screen.findByLabelText("Module title")) as HTMLInputElement
  fireEvent.change(title, { target: { value: "Never overwrite this" } })
  const preview = screen.getByRole("button", { name: "Preview module" })
  fireEvent.click(preview)
  expect(await screen.findByText("specialistTools.previewMismatch")).toBeTruthy()
  expect(screen.queryByTestId("composed-module-host")).toBeNull()
  fireEvent.click(preview)
  expect(await screen.findByText("Presentation request failed")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }))
  expect(await screen.findByText("This draft changed elsewhere. Your edits are preserved.")).toBeTruthy()
  expect(title.value).toBe("Never overwrite this")
})
