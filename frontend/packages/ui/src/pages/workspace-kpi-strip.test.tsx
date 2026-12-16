// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react"
import { toast } from "sonner"
import { WorkspaceKpiStrip } from "./workspace-kpi-strip"
import { useOptimisticRowMutations } from "../hooks/use-optimistic-row-mutations"

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe("WorkspaceKpiStrip", () => {
  it("renders compact metrics with tabular numerals and interactive filter state", () => {
    const onSelect = vi.fn()
    render(
      <WorkspaceKpiStrip
        items={[
          { id: "ar", label: "Receivables", value: "$12,400.00", active: true, onSelect },
          { id: "overdue", label: "Overdue", value: "$1,200.00", tone: "destructive" },
        ]}
      />,
    )

    const button = screen.getByRole("button", { name: /Receivables/ })
    expect(button.getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(button)
    expect(onSelect).toHaveBeenCalledOnce()
    expect(screen.getByText("$1,200.00").className).toContain("tabular-nums")
  })
})

describe("useOptimisticRowMutations", () => {
  it("tracks pendingRowIds during flight and emits truthful success or error toasts", async () => {
    const { result } = renderHook(() => useOptimisticRowMutations())

    let resolveFn!: (v: string) => void
    const deferred = new Promise<string>((resolve) => {
      resolveFn = resolve
    })

    let promise!: Promise<string | undefined>
    act(() => {
      promise = result.current.runRowMutation("row-1", () => deferred, {
        successMessage: "Invoice posted",
      })
    })

    expect(result.current.pendingRowIds.has("row-1")).toBe(true)
    expect(toast.success).not.toHaveBeenCalled()

    await act(async () => {
      resolveFn("ok")
      await promise
    })

    expect(result.current.pendingRowIds.has("row-1")).toBe(false)
    expect(toast.success).toHaveBeenCalledWith("Invoice posted", { action: undefined })

    await act(async () => {
      await result.current.runRowMutation(
        "row-2",
        () => Promise.reject(new Error("Period closed")),
        { successMessage: "Posted" },
      )
    })

    expect(result.current.pendingRowIds.has("row-2")).toBe(false)
    expect(toast.error).toHaveBeenCalledWith("Period closed")
  })
})
