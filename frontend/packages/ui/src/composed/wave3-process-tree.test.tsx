import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { HrOffboardingPanel } from "../../../../web/app/(modules)/hr/hr-offboarding-panel"
import { SubscriptionLifecycleSummary } from "../../../../web/app/(modules)/subscriptions/subscription-lifecycle-summary"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (options?.defaultValue) {
        return String(options.defaultValue)
          .replace("{{done}}", String(options.done ?? ""))
          .replace("{{total}}", String(options.total ?? ""))
      }
      return key
    },
  }),
}))

afterEach(cleanup)

describe("Wave 3 ProcessTree integrations", () => {
  it("renders HrOffboardingPanel checklist items with authoritative done/pending status", () => {
    render(
      <HrOffboardingPanel
        employeeId={7}
        isLoading={false}
        isError={false}
        state={{
          status: "ready",
          rows: [
            {
              id: 1,
              employeeId: 7,
              assetsReturned: true,
              accessRevoked: false,
              docsCollected: true,
              notes: "Laptop received at reception",
            },
          ],
        }}
      />,
    )

    const panel = screen.getByTestId("hr-offboarding-panel")
    expect(panel.textContent).toContain("2 of 3 steps done")
    expect(panel.textContent).toContain("Assets returned")
    expect(panel.textContent).toContain("Access revoked")
    expect(panel.textContent).toContain("Documents collected")
  })

  it("renders SubscriptionLifecycleSummary inside ProcessTree and preserves data-testid", () => {
    render(
      <SubscriptionLifecycleSummary
        subscription={{
          id: 11,
          companyId: 1,
          organizationId: 1,
          state: { tag: "InProgress" },
          recurringNextDate: { microsSinceUnixEpoch: BigInt(Date.parse("2027-02-01T00:00:00Z")) * 1000n },
        }}
        amendments={[]}
        amendmentsState={{ status: "ready" }}
        scope={{ organizationId: 1n, companyId: 1n }}
      />,
    )

    const section = screen.getByTestId("subscription-lifecycle")
    expect(section.textContent).toContain("subscriptions.lifecycle.title")
    expect(section.textContent).toContain("subscriptions.workflow.currentNextInvoice")
  })
})
