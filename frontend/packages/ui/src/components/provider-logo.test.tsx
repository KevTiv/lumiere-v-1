import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { ProviderLogo, providerDisplayName, type ProviderId } from "./provider-logo"

afterEach(cleanup)

const ALL_PROVIDERS: ProviderId[] = [
  "whatsapp",
  "google-drive",
  "google-calendar",
  "google",
  "microsoft",
  "icloud",
  "mtn-momo",
  "workos",
  "stripe",
  "mistral",
  "openai",
  "anthropic",
]

describe("ProviderLogo", () => {
  it("renders a recognizable SVG logo for every supported provider", () => {
    for (const provider of ALL_PROVIDERS) {
      const { container, unmount } = render(<ProviderLogo provider={provider} label={providerDisplayName(provider)} />)
      const svg = screen.getByRole("img", { name: providerDisplayName(provider) })
      expect(svg.getAttribute("data-provider-logo")).toBe(provider)
      expect(container.querySelectorAll("path, rect, circle, ellipse").length).toBeGreaterThan(0)
      unmount()
    }
  })

  it("hides logo from assistive tech when accompanied by visible text", () => {
    const { container } = render(<ProviderLogo provider="whatsapp" />)
    const svg = container.querySelector("svg")
    expect(svg?.getAttribute("aria-hidden")).toBe("true")
    expect(svg?.getAttribute("role")).toBeNull()
  })
})
