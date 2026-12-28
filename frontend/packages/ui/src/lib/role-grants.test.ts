import { describe, expect, it } from "vitest"
import { mapOrgPermissionRowsToPolicyRules } from "./rbac-defaults"
import { pageAccessImpact, inheritedGrant, roleGrantDiff, roleSelection } from "./role-grants"
import { financeDuties, missingRequirements, previewRoleGrants, settleStatement } from "./workspace-access"

const expand = (values: Map<string, Set<string>>) =>
  [...values].flatMap(([resource, actions]) =>
    [...actions].flatMap((action) =>
      resource === "admin:roles" && action === "update"
        ? ["admin:roles:update", "role:write"]
        : [`${resource}:${action}`],
    ),
  )

describe("role editing", () => {
  const raw = [
    "module:reports:read",
    "custom:approve_2",
    "unknown",
    "payment:*",
    "admin:roles:update",
    "custom:approve_2",
  ]
  it("can preview every host and shared parent without widening module read access", () => {
    const hosts = pageAccessImpact(["*:*"]).readable
    expect(hosts).toHaveLength(29)
    expect(pageAccessImpact(["farm_batch:read"]).readable).toEqual(["farm-batches"])
    const offered = roleSelection([
      ...new Set(["module:inventory:read", "module:fleet:read", "dashboard:analytics:read"]),
    ])
    const impact = pageAccessImpact(expand(offered))
    expect(impact.readable).toEqual(
      expect.arrayContaining(["warehouse", "products", "distributor", "fleet", "trackers"]),
    )
    expect(impact.canSave).toBe(false)
    expect(pageAccessImpact(["personal_page:write"])).toEqual({ readable: [], canSave: true })
  })
  it("preserves order, opaque grants, aliases and duplicates on a no-op", () => {
    const selection = roleSelection(raw)
    expect(selection.has("unknown")).toBe(false)
    expect(roleGrantDiff(raw, selection, expand)).toMatchObject({ permissions: raw, added: [], removed: [] })
    expect(inheritedGrant(raw, "payment", "post")).toBe("payment:*")
    expect(inheritedGrant(["*:*"], "financial_report", "write")).toBe("*:*")
  })
  it("writes only reviewed additions and removals", () => {
    const selection = roleSelection(raw)
    selection.delete("module:reports")
    selection.set("personal_page", new Set(["write"]))
    const change = roleGrantDiff(raw, selection, expand)
    expect(change.added).toEqual(["personal_page:write"])
    expect(change.removed).toEqual(["module:reports:read"])
    expect(change.permissions).toEqual([...raw.slice(1), "personal_page:write"])
  })
  it("can grant running a restocking rule without the other restocking actions", () => {
    const change = roleGrantDiff([], new Map([["replenishment_rule", new Set(["execute" as const])]]), expand)
    expect(change.permissions).toEqual(["replenishment_rule:execute"])
    expect(roleSelection(change.permissions).get("replenishment_rule")).toEqual(new Set(["execute"]))
  })
  it("exposes each duty's requirements in the editable catalog", () => {
    for (const duty of Object.values(financeDuties).flat()) {
      for (const [resource, action] of duty.requires) {
        expect(
          roleSelection([`${resource}:${action}`])
            .get(resource)
            ?.has(action),
        ).toBe(true)
      }
    }
  })
})

describe("responsibilities", () => {
  const roles = [
    {
      id: "a",
      rawPermissions: [
        "payment:create",
        "payment:reconcile",
        "account_move:write",
        "account_bank_statement_line:write",
      ],
    },
    { id: "b", rawPermissions: ["payment:post"] },
    { id: "admin", isActive: false, rawPermissions: ["*:*"] },
  ]
  it("combines active assignments and keeps posting independent from reconciliation", () => {
    const rolesOnly = previewRoleGrants(roles, ["a", "admin"], true)
    expect(missingRequirements(settleStatement.requires, rolesOnly)).toEqual([
      { grant: "payment:post", denied: false },
    ])
    expect(missingRequirements(settleStatement.requires, previewRoleGrants(roles, ["a", "b"], true))).toEqual(
      [],
    )
    expect(previewRoleGrants(roles, ["a", "b"], false)("payment", "post").allowed).toBe(false)
  })
  it("limits member and role overrides to the selected active assignments and lets denials win", () => {
    const overrides = mapOrgPermissionRowsToPolicyRules([
      { subject: { tag: "User", value: "0xAB" }, resource: "payment", action: "All", effect: "Deny" },
      { subject: { Role: 2 }, resource: "personal_page", action: { Write: [] }, effect: { Allow: [] } },
      { subject: { Role: 2 }, resource: "other", action: "future", effect: "unknown" },
    ])
    const approved = [...roles, { id: "2", rawPermissions: [] }]
    const preview = previewRoleGrants(approved, ["2", "b"], true, overrides, "ab")
    expect(preview("payment", "post").rule?.effect).toBe("deny")
    expect(preview("personal_page", "write").allowed).toBe(true)
    const other = previewRoleGrants(approved, ["b"], true, overrides, "cd")
    expect(other("payment", "post").allowed).toBe(true)
    expect(other("personal_page", "write").allowed).toBe(false)
    expect(overrides).toHaveLength(2)
  })
  it("distinguishes an explicit deny from a missing grant", () => {
    expect(
      missingRequirements([["personal_page", "write"]], () => ({
        allowed: false,
        rule: { id: "1", subject: "2", action: "write", resource: "personal_page", effect: "deny" },
      })),
    ).toEqual([{ grant: "personal_page:write", denied: true }])
  })
})
