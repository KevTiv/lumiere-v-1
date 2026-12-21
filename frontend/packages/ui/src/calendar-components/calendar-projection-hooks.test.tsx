import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "../../../query-hooks/node_modules/@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { calendarProjectionQueryKey, useCalendarActivities, useCalendarContacts, useCalendarEvents, useUpdateCalendarEvent } from "../../../query-hooks/src/hooks/calendar"

const state = vi.hoisted(() => ({ rows: vi.fn(), post: vi.fn() }))
vi.mock("../../../query-hooks/src/http", () => ({ apiFetch: state.post, fetchQueryList: state.rows, rqBigIntKey: String }))
afterEach(() => { cleanup(); state.rows.mockReset(); state.post.mockReset() })

function pendingRead() {
  let resolve!: (rows: never[]) => void
  const promise = new Promise<never[]>((done) => { resolve = done })
  return { promise, resolve }
}

describe("calendar authorization projection requests", () => {
  for (const resource of ["calendar-events", "activities", "contacts"] as const) {
    it(`isolates an unresolved ${resource} read when the acting context changes`, async () => {
      const first = pendingRead()
      const second = pendingRead()
      state.rows.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
      // These unscoped rows are not proof for the scoped HTTP projection.
      client.setQueryData([resource, "9"], [{ id: "unscoped-secret" }])
      const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
      const hook = renderHook(({ actorScope }: { actorScope: string }) => {
        const scope = { key: actorScope, enabled: true }
        const events = useCalendarEvents(9n, [{ id: "unbound-SSR-secret" }] as never[], { ...scope, enabled: resource === "calendar-events" })
        const activities = useCalendarActivities(9n, { ...scope, enabled: resource === "activities" })
        const contacts = useCalendarContacts(9n, { ...scope, enabled: resource === "contacts" })
        return resource === "calendar-events" ? events : resource === "activities" ? activities : contacts
      }, { wrapper, initialProps: { actorScope: "actor-a/company-1/policy-a" } })
      try {
        await waitFor(() => expect(state.rows).toHaveBeenCalledTimes(1))
        expect(hook.result.current.data).toBeUndefined()
        hook.rerender({ actorScope: "actor-b/company-2/policy-b" })
        await waitFor(() => expect(state.rows).toHaveBeenCalledTimes(2))
        await act(async () => { first.resolve([{ id: "actor-a-secret" }] as never[]) })
        expect(hook.result.current.data).toBeUndefined()
        expect(hook.result.current.isSuccess).toBe(false)
        await act(async () => { second.resolve([{ id: "actor-b-record" }] as never[]) })
        await waitFor(() => expect(hook.result.current.data).toEqual([{ id: "actor-b-record" }]))
        expect(calendarProjectionQueryKey(resource, 9n, { key: "actor-a/company-1/policy-a", enabled: true })).not.toEqual(calendarProjectionQueryKey(resource, 9n, { key: "actor-b/company-2/policy-b", enabled: true }))
      } finally {
        hook.unmount()
        client.clear()
      }
    })
  }
})

it("sends a guarded calendar move with every required SATS option", async () => {
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const hook = renderHook(() => useUpdateCalendarEvent(9n), { wrapper })
  const description = "lumiere:activity-block:v1:27:if-confirmed:100:200"
  state.post.mockResolvedValueOnce({ ok: true })
  try {
    await act(() => hook.result.current.mutateAsync({
      eventId: "71", params: { description, start: { microsSinceUnixEpoch: 300n }, stop: { microsSinceUnixEpoch: 400n } },
    }))
    const { params } = JSON.parse(state.post.mock.calls[0]![1].body)
    expect(Object.keys(params)).toHaveLength(20)
    expect(params.description).toEqual({ some: description })
    expect(params.start).toEqual({ some: { __timestamp_micros_since_unix_epoch__: 300 } })
    expect(params.stop).toEqual({ some: { __timestamp_micros_since_unix_epoch__: 400 } })
    expect(params.state).toEqual({ none: [] })
    expect(params.partner_ids).toEqual({ none: [] })
  } finally {
    hook.unmount()
    client.clear()
  }
})
