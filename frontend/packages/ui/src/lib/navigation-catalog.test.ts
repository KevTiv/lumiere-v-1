import { describe, expect, it } from "vitest"
import { buildNavGroups } from "./navigation-catalog"

describe("navigation-catalog icons", () => {
  it("assigns a unique Lucide icon to every navigation entry", () => {
    const groups = buildNavGroups((key) => key, {
      workspaceProfile: "full",
      isAdmin: true,
      farmOperationsEnabled: true,
    })
    const items = groups.flatMap((group) => group.items)
    expect(items.length).toBeGreaterThan(0)

    const seen = new Map<unknown, string>()
    const duplicates: string[] = []
    for (const item of items) {
      const existing = seen.get(item.icon)
      if (existing) {
        duplicates.push(`${item.surfaceId} duplicates ${existing}`)
      } else {
        seen.set(item.icon, item.surfaceId)
      }
    }
    expect(duplicates).toEqual([])
  })
})
