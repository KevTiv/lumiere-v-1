// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { pushRecentCommand, readRecentCommands, recentCommandsStorageKey } from "../lib/recent-commands"

afterEach(() => {
  window.localStorage.clear()
})

describe("ErpCommandPalette organization-scoped recents", () => {
  it("isolates recent commands per organization and caps history at 8 items", () => {
    expect(recentCommandsStorageKey(101)).toBe("lumiere-recent-commands:org:101")
    expect(recentCommandsStorageKey(202)).toBe("lumiere-recent-commands:org:202")

    for (let i = 1; i <= 10; i++) {
      pushRecentCommand({ label: `Invoice ${i}`, href: `/accounting/invoices/${i}` }, 101)
    }
    pushRecentCommand({ label: "Org 202 Order", href: "/sales/orders/9" }, 202)

    const org101 = readRecentCommands(101)
    const org202 = readRecentCommands(202)

    expect(org101).toHaveLength(8)
    expect(org101[0]).toEqual({ label: "Invoice 10", href: "/accounting/invoices/10" })
    expect(org202).toEqual([{ label: "Org 202 Order", href: "/sales/orders/9" }])
  })
})
