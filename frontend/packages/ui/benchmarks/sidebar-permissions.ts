// From frontend/web, supply the parent revision for an exact comparison:
// git show BASE:frontend/packages/ui/src/lib/rbac-defaults.ts > ../packages/ui/src/lib/scan-before.ts
// node [--jitless] --import tsx ../packages/ui/benchmarks/sidebar-permissions.ts ../packages/ui/src/lib/scan-before.ts
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { createPermissionLookup, matchingPermissionRule, permissionStringsToPolicyRules } from "../src/lib/rbac-defaults"

const scanner: typeof matchingPermissionRule = process.argv[2]
  ? (await import(pathToFileURL(resolve(process.argv[2])).href)).matchingPermissionRule
  : matchingPermissionRule

const catalog = readFileSync(new URL("../src/lib/navigation-catalog.ts", import.meta.url), "utf8")
const resources = Array.from(catalog.matchAll(/resource: "([^"]+)"/g), (match) => match[1]!)
assert(resources.length > 0)

// The provider receives parsed policies. Rebuild the index every iteration to include its startup cost.
function compare(count: number, wildcard: boolean) {
  const actions = ["read", "create", "write", "delete", "manage"]
  const permissions = Array.from({ length: count }, (_, i) =>
    (resources[i] ?? "table-" + Math.floor(i / actions.length)) + ":" + actions[i % actions.length],
  )
  if (wildcard) permissions[0] = "*:*"
  const rules = permissionStringsToPolicyRules("viewer", permissions)
  const scan = () => resources.map((resource) => scanner(rules, resource, "read"))
  const indexed = () => {
    const lookup = createPermissionLookup(rules)
    return resources.map((resource) => lookup(resource, "read"))
  }
  const expected = scan()
  const scans: number[] = []
  const lookups: number[] = []
  const cases = [{ run: scan, samples: scans }, { run: indexed, samples: lookups }]
  for (let i = 0; i < 20; i++) {
    for (const { run, samples } of cases) {
      const start = performance.now()
      const result = run()
      const elapsed = performance.now() - start
      assert.deepEqual(result, expected)
      if (i >= 5) samples.push(elapsed)
    }
    cases.reverse()
  }
  const median = (samples: number[]) => samples.sort((a, b) => a - b)[7]!
  const before = median(scans)
  const after = median(lookups)
  console.log({ count, wildcard, checks: resources.length, before, after, speedup: before / after })
}

compare(1, true)
for (const count of [10, 100, 1_000, 5_000]) {
  compare(count, false)
  compare(count, true)
}
