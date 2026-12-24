import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { CalendarSyncPanel } from "../../../../web/app/(modules)/calendar/calendar-sync-panel"
import { setWorkspaceProvider, workspaceProvider } from "../../../../web/app/(modules)/calendar/calendar-sync-workspace"
import { WorkspaceCalendarChecks } from "../../../../web/app/(modules)/calendar/workspace-calendar-checks"

const actions = vi.hoisted(() => ({ refetch: vi.fn(), update: vi.fn() }))
const context = vi.hoisted(() => ({ pathname: "/inventory", actor: "ab".repeat(32), company: 9, write: true }))
vi.mock("next/navigation", () => ({ usePathname: () => context.pathname }))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ organizationId: 7, identity: context.actor, activeCompanyId: context.company, activeCompanyReady: true }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    currentUser: { id: context.actor }, permissionsReady: true, roles: [], policies: [],
    checkPermission: (_resource: string, action: string) => ({ allowed: action !== "write" || context.write }),
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/calendar", () => ({
  useCalendarEvents: () => ({ data: [], refetch: actions.refetch }),
  useUpdateCalendarEvent: () => ({ mutateAsync: actions.update }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: "en" },
  }),
}))

const scope = { actor: "ab".repeat(32), organizationId: "7", companyId: "9" }
const props = { scope, orgId: 7n, scopeKey: "test", timeZone: "UTC", canWrite: true }
const tomorrow = Math.floor(Date.now() / 1000) * 1000 + 86400_000
const at = (hours: number) => new Date(tomorrow + hours * 3600_000).toISOString()
const baseline = { start: at(0), stop: at(1) }
const block = {
  id: "72", description: "lumiere:activity-block:v1:40", name: "Sensitive activity", privacy: "private",
  userId: scope.actor, allday: false, recurrency: false, state: "confirmed", showAs: "busy", ...baseline,
}
const description = `${block.description}:if-confirmed:${BigInt(Date.parse(baseline.start)) * 1000n}:${BigInt(Date.parse(baseline.stop)) * 1000n}`
const remote = { start: at(2), stop: at(3) }
const binding = { localId: block.id, baseline, lastVersion: "v1", remote, version: "v2" }
const requests: Array<{ action: string }> = []

function api(enabled: boolean, bindings: unknown[] = [], schedule?: {
  background: boolean
  backgroundAvailable: boolean
  lastRun?: string
  outcome?: "ok" | "review" | "error"
}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/calendar/sync")
    expect(init.method).toBe("POST")
    const request = JSON.parse(String(init.body))
    expect(request).toMatchObject(scope)
    requests.push(request)
    const { action } = request
    if (action === "enable") enabled = true
    if (action === "disable") enabled = false
    const provider = "microsoft"
    if (schedule && ["backgroundon", "backgroundoff", "disable"].includes(action)) schedule.background = action === "backgroundon"
    if (["status", "enable", "disable", "backgroundon", "backgroundoff"].includes(action)) {
      return Response.json({ connected: true, enabled, provider, ...schedule })
    }
    if (action === "pull") return Response.json({ provider, bindings, busy: [] })
    return Response.json({ ok: true })
  }))
}

const calls = () => requests.map(request => request.action)
beforeEach(() => {
  Object.assign(context, { actor: scope.actor, company: 9, pathname: "/inventory", write: true })
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [block] })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  requests.length = 0
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it("refreshes automatically only while the calendar is visible and stops on unmount", async () => {
  vi.useFakeTimers()
  api(true, [{ ...binding, remote: baseline, version: "v1" }])
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
  try {
    const view = render(<CalendarSyncPanel {...props} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(calls()).toEqual(["status", "pull"])
    visibility.mockReturnValue("hidden")
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(calls()).toEqual(["status", "pull"])
    visibility.mockReturnValue("visible")
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(calls()).toEqual(["status", "pull", "status", "pull"])
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(calls()).toHaveLength(4)
  } finally {
    visibility.mockRestore()
  }
})

it("requests explicit opt-in, publishes only references and stops on demand", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent)
  api(false)
  render(<CalendarSyncPanel {...props} />)
  fireEvent.click(await screen.findByText("Set up sync"))
  expect(calls()).toEqual(["status"])
  fireEvent.click(screen.getByText("Enable two-way sync"))
  await waitFor(() => expect(calls()).toEqual(["status", "enable", "pull", "push"]))
  expect(requests[3]).toEqual({ ...scope, action: "push", provider: "microsoft", localId: "72", version: null })
  expect(JSON.stringify(requests)).not.toMatch(/Sensitive|activity-block/)
  expect(workspaceProvider(scope)).toBeNull()
  expect(screen.queryByText("Set up background sync")).toBeNull()
  fireEvent.click(screen.getByRole("checkbox", { name: /Keep syncing/ }))
  expect(workspaceProvider(scope)).toBe("microsoft")
  fireEvent.click(screen.getByText("Stop sync"))
  await screen.findByText("Sync off")
  expect(workspaceProvider(scope)).toBeNull()
  expect(calls().at(-1)).toBe("disable")
})

it("requires a separate background grant and revokes it without switching off browser checks", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent)
  api(false, [], { backgroundAvailable: true, background: false })
  render(<CalendarSyncPanel {...props} />)
  fireEvent.click(await screen.findByText("Set up sync"))
  fireEvent.click(await screen.findByText("Enable two-way sync"))
  await waitFor(() => expect(calls()).toEqual(["status", "enable", "pull", "push"]))
  fireEvent.click(screen.getByRole("checkbox", { name: /Keep syncing/ }))
  expect(screen.getByText(/Sync activity blocks both ways.*browser is closed/)).toBeTruthy()
  fireEvent.click(screen.getByText("Set up background sync"))
  await screen.findByText(/act on your behalf.*close your browser/)
  expect(screen.getByText(/Moving or cancelling.*either calendar.*updates the other if there is no conflict/)).toBeTruthy()
  expect(screen.getByText(/Deleting a linked block.*cancels it in Lumière.*Conflicts wait for your review/)).toBeTruthy()
  fireEvent.click(screen.getByText("Cancel"))
  expect(calls()).not.toContain("backgroundon")
  fireEvent.click(screen.getByText("Set up background sync"))
  fireEvent.click(await screen.findByText("Allow background sync"))
  await screen.findByText(/Waiting for the first background check/)
  expect(requests.at(-1)).toEqual({ ...scope, action: "backgroundon", provider: "microsoft" })
  fireEvent.click(screen.getByText("Stop background sync"))
  await screen.findByText("Set up background sync")
  expect(requests.at(-1)).toEqual({ ...scope, action: "backgroundoff", provider: "microsoft" })
  expect(workspaceProvider(scope)).toBe("microsoft")
  expect(calls()).toEqual(["status", "enable", "pull", "push", "backgroundon", "backgroundoff"])
  fireEvent.click(screen.getByText("Stop sync"))
  await screen.findByText("Sync off")
})

it.each([
  ["ok", /Background check completed/],
  ["review", /review any conflicts/],
  ["error", /last background check failed/],
] as const)("shows the last server result (%s) independently of a successful browser sync", async (outcome, message) => {
  const lastRun = new Date().toISOString()
  api(true, [], { backgroundAvailable: true, background: true, lastRun, outcome })
  render(<CalendarSyncPanel {...props} />)
  await screen.findByText(message)
  expect(screen.getByText(/Last background check/).getAttribute("datetime")).toBe(lastRun)
  await waitFor(() => expect(calls()).toEqual(["status", "pull", "push"]))
  fireEvent.click(screen.getByText("Stop all sync"))
  await screen.findByText("Sync off")
  expect(screen.queryByText("Background sync on")).toBeNull()
  expect(calls().at(-1)).toBe("disable")
})

it("warns when the worker stopped after an earlier success", async () => {
  const lastRun = new Date(Date.now() - 16 * 60_000).toISOString()
  api(true, [], { backgroundAvailable: true, background: true, lastRun, outcome: "ok" })
  render(<CalendarSyncPanel {...props} />)
  await screen.findByText(/No background check in the last 15 minutes/)
  expect(screen.queryByText("Background check completed.")).toBeNull()
})

it("allows revoking delegated access even after write permission and background availability lapse", async () => {
  api(true, [], { backgroundAvailable: false, background: true })
  render(<CalendarSyncPanel {...props} canWrite={false} />)
  await screen.findByText(/Background sync is unavailable/)
  fireEvent.click(screen.getByText("Stop background sync"))
  await waitFor(() => expect(screen.queryByText("Background sync on")).toBeNull())
  expect(screen.queryByText("Set up background sync")).toBeNull()
  expect(calls()).toEqual(["status", "backgroundoff"])
})

it("offers setup guidance without granting background access when the server is unavailable", async () => {
  api(true, [], { backgroundAvailable: false, background: false })
  render(<CalendarSyncPanel {...props} />)
  await screen.findByText(/ask your administrator to set up background sync/)
  expect(screen.queryByText("Set up background sync")).toBeNull()
  await waitFor(() => expect(calls()).toEqual(["status", "pull", "push"]))
})

it("never displays a successful revocation on a conflicting write lease", async () => {
  api(true, [], { backgroundAvailable: true, background: true })
  render(<CalendarSyncPanel {...props} canWrite={false} />)
  const revoke = await screen.findByText("Stop background sync")
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({}, { status: 409 }))
  fireEvent.click(revoke)
  await screen.findByText(/Could not confirm your sync settings/)
  expect(screen.getByText("Background sync on")).toBeTruthy()
})

it("keeps workspace checks off until this browser, actor and company opt in and permissions allow them", async () => {
  api(true)
  const view = render(<WorkspaceCalendarChecks />)
  expect(calls()).toEqual([])
  context.actor = "cd".repeat(32)
  view.rerender(<WorkspaceCalendarChecks />)
  act(() => { setWorkspaceProvider(scope, "microsoft") })
  expect(calls()).toEqual([])
  context.actor = scope.actor
  context.company = 10
  view.rerender(<WorkspaceCalendarChecks />)
  context.company = 9
  context.write = false
  view.rerender(<WorkspaceCalendarChecks />)
  context.write = true
  context.pathname = "/calendar"
  view.rerender(<WorkspaceCalendarChecks />)
  expect(calls()).toEqual([])
  context.pathname = "/messages"
  view.rerender(<WorkspaceCalendarChecks />)
  await waitFor(() => expect(calls()).toEqual(["status", "pull", "push"]))
  expect(actions.refetch).toHaveBeenCalledOnce()
})

it("does not enable a disconnected or switched provider and clears stale local consent", async () => {
  api(true)
  setWorkspaceProvider(scope, "google")
  render(<WorkspaceCalendarChecks />)
  await waitFor(() => expect(workspaceProvider(scope)).toBeNull())
  expect(calls()).toEqual(["status"])
  expect(actions.refetch).not.toHaveBeenCalled()
})

it("waits for connectivity and rechecks the server switch before reading any events", async () => {
  api(false)
  setWorkspaceProvider(scope, "microsoft")
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  try {
    render(<WorkspaceCalendarChecks />)
    expect(calls()).toEqual([])
    online.mockReturnValue(true)
    fireEvent(window, new Event("online"))
    await waitFor(() => expect(workspaceProvider(scope)).toBeNull())
    expect(calls()).toEqual(["status"])
    expect(actions.refetch).not.toHaveBeenCalled()
  } finally {
    online.mockRestore()
  }
})

it("revalidates before pulling a move and never makes a conflict choice in the workspace", async () => {
  vi.useFakeTimers()
  api(true, [binding])
  setWorkspaceProvider(scope, "microsoft")
  actions.refetch.mockResolvedValueOnce({ isSuccess: true, data: [{ ...block, start: at(4), stop: at(5) }] })
  render(<WorkspaceCalendarChecks />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(calls()).toEqual(["status", "pull"])
  expect(actions.update).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
  expect(calls()).toEqual(["status", "pull", "status", "pull", "status", "accept"])
  expect(actions.update).toHaveBeenCalledOnce()
  act(() => { setWorkspaceProvider(scope, null) })
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
  expect(calls()).toHaveLength(6)
})

it("aborts a pending workspace check if write permission disappears", async () => {
  api(true, [binding])
  setWorkspaceProvider(scope, "microsoft")
  const pending = Promise.withResolvers<unknown>()
  actions.refetch.mockReturnValue(pending.promise)
  const view = render(<WorkspaceCalendarChecks />)
  await waitFor(() => expect(actions.refetch).toHaveBeenCalledOnce())
  context.write = false
  view.rerender(<WorkspaceCalendarChecks />)
  await act(async () => { pending.resolve({ isSuccess: true, data: [block] }) })
  expect(actions.update).not.toHaveBeenCalled()
  expect(calls()).toEqual(["status", "pull"])
})

it("skips a poll if another tab already holds the workspace lock", async () => {
  api(true)
  setWorkspaceProvider(scope, "microsoft")
  const request = vi.fn(async (_key, _options, acquired) => acquired(null))
  const original = Object.getOwnPropertyDescriptor(navigator, "locks")
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } })
  try {
    render(<WorkspaceCalendarChecks />)
    await waitFor(() => expect(request).toHaveBeenCalledOnce())
    expect(request.mock.calls[0]?.[1]).toEqual({ ifAvailable: true })
    expect(calls()).toEqual([])
  } finally {
    if (original) Object.defineProperty(navigator, "locks", original)
    else Reflect.deleteProperty(navigator, "locks")
  }
})

it("receives managed moves through the authorized mutation and acknowledges the exact provider revision", async () => {
  api(true, [binding])
  render(<CalendarSyncPanel {...props} />)
  await waitFor(() => expect(calls()).toEqual(["status", "pull", "accept"]))
  expect(actions.update).toHaveBeenCalledWith({
    eventId: "72", params: {
      description,
      start: { microsSinceUnixEpoch: BigInt(Date.parse(remote.start)) * 1000n },
      stop: { microsSinceUnixEpoch: BigInt(Date.parse(remote.stop)) * 1000n },
    },
  })
  expect(requests[2]).toMatchObject({ localId: "72", version: "v2" })
})

it("cancels the local reservation when the provider deletes it and never acknowledges a failed write", async () => {
  api(true, [{ ...binding, remote: null, version: null }])
  actions.update.mockRejectedValueOnce(new Error("not allowed"))
  render(<CalendarSyncPanel {...props} />)
  await screen.findByRole("alert")
  expect(calls()).toEqual(["status", "pull"])
  expect(actions.update).toHaveBeenCalledWith({ eventId: "72", params: { description, state: "cancelled" } })
  fireEvent.click(screen.getByText("Sync now"))
  await waitFor(() => expect(calls().at(-1)).toEqual("accept"))
  expect(requests.at(-1)).toMatchObject({ localId: "72", version: null })
})

it("requires a fresh conflict decision and never touches an arbitrary remote record", async () => {
  api(true, [binding])
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [{ ...block, start: at(4), stop: at(5) }] })
  render(<CalendarSyncPanel {...props} />)
  const useLocal = await screen.findByText("Use Lumière time")
  expect(calls()).toEqual(["status", "pull"])
  expect(actions.update).not.toHaveBeenCalled()
  fireEvent.click(useLocal)
  await waitFor(() => expect(calls()).toEqual(["status", "pull", "status", "pull", "push"]))
  expect(requests.at(-1)).toEqual({ ...scope, provider: "microsoft", action: "push", version: "v2", localId: "72" })
})

it("does not perform any synchronization without write access", async () => {
  api(true, [binding])
  render(<CalendarSyncPanel {...props} canWrite={false} />)
  await screen.findByText(/write access is needed/)
  expect(calls()).toEqual(["status"])
  expect(actions.refetch).not.toHaveBeenCalled()
  expect(actions.update).not.toHaveBeenCalled()
})

it("stops a pending refresh before a local mutation when the scope unmounts", async () => {
  api(true, [binding])
  const pending = Promise.withResolvers<unknown>()
  actions.refetch.mockReturnValue(pending.promise)
  const { unmount } = render(<CalendarSyncPanel {...props} />)
  await waitFor(() => expect(actions.refetch).toHaveBeenCalledOnce())
  unmount()
  await act(async () => { pending.resolve({ isSuccess: true, data: [block] }) })
  expect(actions.update).not.toHaveBeenCalled()
  expect(calls()).toEqual(["status", "pull"])
})

it("resolves simultaneous edit conflicts using the Merge times strategy", async () => {
  api(true, [binding])
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [{ ...block, start: at(4), stop: at(5) }] })
  render(<CalendarSyncPanel {...props} />)
  const mergeBtn = await screen.findByText("Merge times")
  const comparison = screen.getByTestId("history-field-diff")
  expect(comparison.textContent).toContain("Lumière")
  expect(comparison.textContent).toContain("Microsoft 365")
  expect(comparison.textContent).not.toContain(block.name)
  expect(screen.getByText("Time on both calendars after merging · UTC")).toBeTruthy()
  expect(Array.from(document.querySelectorAll("time"), node => node.dateTime)).toEqual([at(2), at(5)])
  expect(calls()).toEqual(["status", "pull"])
  expect(actions.update).not.toHaveBeenCalled()
  fireEvent.click(mergeBtn)
  await waitFor(() => expect(calls()).toEqual(["status", "pull", "status", "pull", "push"]))
  expect(actions.update).toHaveBeenCalledWith({
    eventId: "72",
    params: {
      description: `${block.description}:if-confirmed:${BigInt(Date.parse(at(4))) * 1000n}:${BigInt(Date.parse(at(5))) * 1000n}`,
      start: { microsSinceUnixEpoch: BigInt(Date.parse(at(2))) * 1000n },
      stop: { microsSinceUnixEpoch: BigInt(Date.parse(at(5))) * 1000n },
    },
  })
  expect(requests.at(-1)).toEqual({ ...scope, provider: "microsoft", action: "push", version: "v2", localId: "72" })
})

it("distinguishes repeated local times and keeps the exact seconds across a daylight-saving change", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2027-11-06T01:00:00Z"))
  const local = { start: "2027-11-07T05:10:17.000Z", stop: "2027-11-07T05:30:25.000Z" }
  const repeated = { start: "2027-11-07T06:10:17.000Z", stop: "2027-11-07T06:30:25.000Z" }
  api(true, [{ ...binding, baseline: { start: "2027-11-07T04:00:00Z", stop: "2027-11-07T05:00:00Z" }, remote: repeated }])
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [{ ...block, ...local }] })
  render(<CalendarSyncPanel {...props} timeZone="America/New_York" />)
  const comparison = await screen.findByTestId("history-field-diff")
  expect(comparison.textContent).toContain("GMT-4")
  expect(comparison.textContent).toContain("GMT-5")
  const times = Array.from(document.querySelectorAll("time"))
  expect(times.map(node => node.dateTime)).toEqual([local.start, repeated.stop])
  expect(times[0]?.textContent).toContain("1:10:17")
  expect(times[1]?.textContent).toContain("1:30:25")
  expect(actions.update).not.toHaveBeenCalled()
})

it("shows the actual local fallback when the interval would exceed a day and clears a stale choice", async () => {
  const match = { ...binding }
  api(true, [match])
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [{ ...block, start: at(29), stop: at(30) }] })
  render(<CalendarSyncPanel {...props} />)
  const merge = await screen.findByText("Merge times")
  expect(Array.from(document.querySelectorAll("time"), node => node.dateTime)).toEqual([at(29), at(30)])
  match.version = "v3"
  fireEvent.click(merge)
  await screen.findByRole("alert")
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(actions.update).not.toHaveBeenCalled()
  expect(calls()).toEqual(["status", "pull", "status", "pull"])
})

it("keeps a confirmed provider cancellation separate from mergeable time changes", async () => {
  api(true, [{ ...binding, remote: null, version: null }])
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [{ ...block, start: at(4), stop: at(5) }] })
  render(<CalendarSyncPanel {...props} />)
  await screen.findByText("Cancel in Lumière")
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.queryByText("Merge times")).toBeNull()
  expect(actions.update).not.toHaveBeenCalled()
})

it("supports self-service OAuth start for Google and Microsoft, iCloud CalDAV connect, and disconnect/revoke", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent)
  const connectorCalls: Array<{ url: string; body: Record<string, string> }> = []
  let connected = false
  let activeProvider: "google" | "microsoft" | "icloud" | null = null
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    connectorCalls.push({ url, body })
    if (url === "/api/calendar/sync") {
      return Response.json({ connected, enabled: false, provider: activeProvider })
    }
    expect(url).toBe("/api/calendar/connectors")
    if (body.action === "oauth_start") {
      return Response.json({
        provider: body.provider,
        authorizationUrl: `https://auth.example.test/${body.provider}?state=nonce-1`,
        state: "nonce-1",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      })
    }
    if (body.action === "icloud_connect") {
      connected = true
      activeProvider = "icloud"
      return Response.json({ connected: true, provider: "icloud", status: "active" })
    }
    if (body.action === "disconnect") {
      connected = false
      activeProvider = null
      return Response.json({ disconnected: true, provider: body.provider, status: "revoked" })
    }
    return Response.json({ ok: true })
  }))

  render(<CalendarSyncPanel {...props} />)
  // Google OAuth PKCE start
  fireEvent.click(await screen.findByText("Connect Google Calendar"))
  await screen.findByText(/Authorization started/)
  expect(connectorCalls.at(-1)?.body).toMatchObject({ ...scope, action: "oauth_start", provider: "google" })

  // Microsoft OAuth PKCE start
  fireEvent.click(screen.getByText("Connect Microsoft 365"))
  await waitFor(() =>
    expect(connectorCalls.at(-1)?.body).toMatchObject({ ...scope, action: "oauth_start", provider: "microsoft" }),
  )

  // iCloud CalDAV connect via Apple ID + app-specific password
  fireEvent.click(screen.getByText("Connect Apple iCloud"))
  fireEvent.change(await screen.findByLabelText("Apple ID"), { target: { value: "ops@icloud.com" } })
  fireEvent.change(screen.getByLabelText("App-specific password"), { target: { value: "abcd-efgh-ijkl-mnop" } })
  fireEvent.click(screen.getByText("Verify & connect iCloud"))
  await screen.findByText("Disconnect & revoke")
  expect(connectorCalls.some(c => c.body.action === "icloud_connect" && c.body.appleId === "ops@icloud.com")).toBe(true)

  // Disconnect & revoke returns to self-service connect buttons cleanly
  fireEvent.click(screen.getByText("Disconnect & revoke"))
  await screen.findByText(/disconnected and credentials revoked/i)
  expect(await screen.findByText("Connect Google Calendar")).toBeTruthy()
  expect(connectorCalls.at(-1)?.body).toMatchObject({ ...scope, action: "disconnect", provider: "icloud" })
})
