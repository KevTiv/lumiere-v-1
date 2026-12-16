import { runInNewContext } from "node:vm"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { COMPACT_DESKTOP_QUERY, densityInitScript } from "../lib/workspace-density"
import { ThemeProvider, useTheme } from "./theme-provider"

function Preferences() {
  const { density, setDensity } = useTheme()
  return (
    <button onClick={() => setDensity(density === "compact" ? "comfortable" : "compact")}>{density}</button>
  )
}

function renderPreferences() {
  return render(
    <ThemeProvider>
      <Preferences />
    </ThemeProvider>,
  )
}

const root = document.documentElement
const desktop = Object.assign(new EventTarget(), { matches: false })

beforeEach(() => {
  window.localStorage.clear()
  desktop.matches = false
  vi.stubGlobal("matchMedia", (query: string) =>
    query === COMPACT_DESKTOP_QUERY
      ? desktop
      : { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() },
  )
})

afterEach(() => {
  cleanup()
  delete root.dataset.density
  delete root.dataset.densityAuto
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("workspace density", () => {
  it.each([
    { fineDesktop: true, stored: null, expected: "compact", auto: true },
    { fineDesktop: false, stored: null, expected: "comfortable", auto: true },
    { fineDesktop: true, stored: "comfortable", expected: "comfortable", auto: false },
    { fineDesktop: false, stored: "compact", expected: "compact", auto: false },
    { fineDesktop: true, stored: "unsupported", expected: "compact", auto: true },
  ])(
    "matches first paint for desktop=$fineDesktop and saved=$stored",
    ({ fineDesktop, stored, expected, auto }) => {
      desktop.matches = fineDesktop
      if (stored) window.localStorage.setItem("lumiere-density", stored)
      runInNewContext(densityInitScript, { window, document })
      expect(root.dataset.density).toBe(expected)
      expect(root.hasAttribute("data-density-auto")).toBe(auto)
      renderPreferences()
      expect(screen.getByRole("button").textContent).toBe(expected)
      expect(root.dataset.density).toBe(expected)
      expect(root.hasAttribute("data-density-auto")).toBe(auto)
      expect(window.localStorage.getItem("lumiere-density")).toBe(stored)
    },
  )

  it("follows pointer changes until a user chooses a density", () => {
    const { unmount } = renderPreferences()
    desktop.matches = true
    act(() => {
      desktop.dispatchEvent(new Event("change"))
    })
    fireEvent.click(screen.getByRole("button", { name: "compact" }))
    expect(root.hasAttribute("data-density-auto")).toBe(false)
    expect(window.localStorage.getItem("lumiere-density")).toBe("comfortable")
    unmount()
    renderPreferences()
    expect(root.dataset.density).toBe("comfortable")
  })

  it("uses the same default and keeps manual changes in memory if storage is blocked", () => {
    desktop.matches = true
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    runInNewContext(densityInitScript, { window, document })
    expect(root.dataset.density).toBe("compact")
    renderPreferences()
    expect(root.dataset.density).toBe("compact")
    fireEvent.click(screen.getByRole("button", { name: "compact" }))
    expect(root.dataset.density).toBe("comfortable")
    expect(root.hasAttribute("data-density-auto")).toBe(false)
  })
})
