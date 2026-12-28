import { describe, expect, it } from "vitest"
import { createPermissionLookup, matchingPermissionRule, permissionStringsToPolicyRules } from "./rbac-defaults"

describe("permission lookup for one effective policy snapshot", () => {
  it("uses the same winning rule as the scanner for aliases, denials, wildcards and ties", () => {
    const rules = permissionStringsToPolicyRules("actor", [
      "*:read", "admin:users:*", "user-organization:write", "user_organization:update",
      "admin:roles:manage", "role:admin", "project-task:view", "*:*", "admin:organization:all",
    ])
    const deny = permissionStringsToPolicyRules("actor", ["*:update", "admin:users:*", "role:admin"])
      .map((rule) => ({ ...rule, effect: "deny" as const }))
    for (const snapshot of [[], rules, [...rules, ...deny], [...deny, ...rules].reverse(), [...rules].reverse()]) {
      const lookup = createPermissionLookup(snapshot)
      for (const resource of ["admin:users", "user_organization", "user-organization", "admin:roles", "role",
        "project_task", "organization", "unrelated", "*"]) {
        for (const action of ["read", "update", "write", "admin", "manage", "create"] as const) {
          expect(lookup(resource, action)).toBe(matchingPermissionRule(snapshot, resource, action))
        }
      }
    }
  })

  it("grants execute only through an exact, manage or wildcard rule, as the server does", () => {
    const allows = (permission: string) =>
      createPermissionLookup(permissionStringsToPolicyRules("actor", [permission]))("replenishment_rule", "execute") !== undefined
    expect(["replenishment_rule:execute", "replenishment_rule:manage", "replenishment_rule:*", "*:*"].every(allows)).toBe(true)
    expect(["replenishment_rule:write", "replenishment_rule:create", "stock_quant:execute"].some(allows)).toBe(false)
  })

  it("treats object prototype names as literal resource names", () => {
    const rules = permissionStringsToPolicyRules("actor", ["constructor:read", "__proto__:create", "toString:admin"])
    const lookup = createPermissionLookup(rules)
    expect(lookup("constructor", "read")).toBe(rules[0])
    expect(lookup("__proto__", "create")).toBe(rules[1])
    expect(lookup("toString", "admin")).toBe(rules[2])
    expect(lookup("unrelated", "admin")).toBeUndefined()
  })

  it("scopes grants to the current snapshot even when the actor stays the same", () => {
    const grants = permissionStringsToPolicyRules("actor", ["admin:users:read"])
    const granted = createPermissionLookup(grants)
    const revoked = createPermissionLookup([])
    const otherActor = createPermissionLookup(permissionStringsToPolicyRules("other", ["admin:roles:read"]))
    expect(granted("user_organization", "read")).toBe(grants[0])
    expect(revoked("user_organization", "read")).toBeUndefined()
    expect(otherActor("user_organization", "read")).toBeUndefined()
    expect(otherActor("role", "read")?.subject).toBe("other")
  })
})
