import assert from "node:assert/strict"
import test from "node:test"
import { buildNavGroups } from "@lumiere/ui/lib/navigation-catalog"
import { aiWorkspaceScopesForProfile } from "./ai-workspace-scope"
import { farmOperationsAccess } from "./farm-operations-access"

const access = { companyReady: true, companyId: 42, permissionsReady: true, canRead: true }

test("batch access depends on company readiness and read permission without add-on setup", () => {
  assert.equal(farmOperationsAccess(access), "enabled")
  assert.equal(farmOperationsAccess({ ...access, companyReady: false }), "loading")
  assert.equal(farmOperationsAccess({ ...access, permissionsReady: false }), "loading")
  assert.equal(farmOperationsAccess({ ...access, companyId: null }), "no-company")
  assert.equal(farmOperationsAccess({ ...access, canRead: false }), "denied")
})

test("eligible readers discover batches in navigation and the assistant", () => {
  for (const canRead of [true, false]) {
    const farmOperationsEnabled = farmOperationsAccess({ ...access, canRead }) === "enabled"
    const nav = buildNavGroups((key) => key, {
      workspaceProfile: "finance-alpha", firstOrgProfile: true, farmOperationsEnabled,
    }).flatMap((group) => group.items)
    assert.equal(nav.some((item) => item.href === "/farm-batches" && item.resource === "farm_batch"), canRead)
    assert.equal(aiWorkspaceScopesForProfile("finance-alpha", farmOperationsEnabled)
      .some((option) => option.value === "module:farm-batches"), canRead)
  }
})
