import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"

const HOOK_SOURCE = readFileSync(
  fileURLToPath(new URL("./fleet.ts", import.meta.url)),
  "utf8",
)
const COMMAND_SOURCE = readFileSync(
  fileURLToPath(
    new URL("../../../stdb/src/commands/fleet-http.ts", import.meta.url),
  ),
  "utf8",
)
const RESOURCE_REGISTRY = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../../../crates/stdb-auth/assets/resource_registry.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as Record<
  string,
  { table?: string; mandatory?: string[]; default_restricted?: string[] }
>

function exportedFunction(name: string): string {
  const start = HOOK_SOURCE.indexOf(`export function ${name}(`)
  assert.notEqual(start, -1, `${name} not found in fleet.ts`)
  const next = HOOK_SOURCE.indexOf("\nexport function ", start + 1)
  return HOOK_SOURCE.slice(start, next === -1 ? HOOK_SOURCE.length : next)
}

function localFunction(name: string): string {
  const start = HOOK_SOURCE.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} not found in fleet.ts`)
  const nextExport = HOOK_SOURCE.indexOf("\nexport ", start + 1)
  return HOOK_SOURCE.slice(start, nextExport === -1 ? HOOK_SOURCE.length : nextExport)
}

const LIFECYCLE_RESOURCES = {
  "fleet-service-types": "fleet_vehicle_service_type",
  "fleet-service-records": "fleet_service_record",
  "fleet-inspections": "fleet_inspection",
} as const

describe("Fleet lifecycle query and command contracts", () => {
  it("registers each history resource against its canonical table and tenant scope", () => {
    for (const [resource, table] of Object.entries(LIFECYCLE_RESOURCES)) {
      const entry = RESOURCE_REGISTRY[resource]
      assert.equal(entry?.table, table, `${resource} is not registered`)
      assert.ok(
        entry.mandatory?.includes("organization_id"),
        `${resource} must retain organization_id in every response`,
      )
      assert.ok(
        entry.mandatory?.includes("company_id"),
        `${resource} must retain company_id for company isolation`,
      )
    }
  })

  it("projects stable request identity and original timestamp for exact readback", () => {
    for (const resource of [
      "fleet-service-records",
      "fleet-inspections",
    ] as const) {
      assert.ok(
        RESOURCE_REGISTRY[resource]?.default_restricted?.includes(
          "client_request_id",
        ),
        `${resource} must expose client_request_id for exact idempotent readback`,
      )
      assert.ok(
        RESOURCE_REGISTRY[resource]?.default_restricted?.includes("create_date"),
        `${resource} must expose create_date for omitted-timestamp replay`,
      )
    }
  })

  it("projects monetary service cost and canonical accounting linkage", () => {
    const fields = RESOURCE_REGISTRY["fleet-service-records"]?.default_restricted ?? []
    for (const field of [
      "cost_amount",
      "currency_id",
      "account_move_id",
      "client_request_id",
    ]) {
      assert.ok(fields.includes(field), `fleet-service-records must expose ${field}`)
    }
  })

  it("reads company-scoped lifecycle history through active company scope and org-shared service types", () => {
    const sharedReader = localFunction("useFleetCompanyHistory")
    assert.match(sharedReader, /useActiveCompanyScope\(organizationId\)/)
    assert.match(sharedReader, /companyScopedListQueryOptions\(\s*resource\s*,\s*organizationId/)

    assert.ok(
      HOOK_SOURCE.includes(`export const useFleetServiceTypes`) &&
        HOOK_SOURCE.includes(`fetchQueryList(fleetHistoryPath("fleet-service-types")`),
      "useFleetServiceTypes does not read fleet-service-types",
    )
    for (const [hook, resource] of [
      ["useFleetServiceRecords", "fleet-service-records"],
      ["useFleetInspections", "fleet-inspections"],
    ] as const) {
      assert.ok(
        HOOK_SOURCE.includes(`export const ${hook}`) &&
          HOOK_SOURCE.includes(`useFleetCompanyHistory("${resource}", organizationId)`),
        `${hook} does not read ${resource}`,
      )
    }
  })

  it("routes assignment and history writes through their typed reducer operations", () => {
    for (const [hook, reducer] of [
      ["useUpdateFleetVehicleDriver", "update_fleet_vehicle"],
      ["useRecordFleetService", "record_fleet_service"],
      ["useRecordFleetInspection", "record_fleet_inspection"],
    ] as const) {
      assert.match(
        exportedFunction(hook),
        new RegExp(`stdbBffCommandPost\\(\\s*["']${reducer}["']`),
        `${hook} does not call ${reducer}`,
      )
      assert.match(
        COMMAND_SOURCE,
        new RegExp(`["']${reducer}["']`),
        `${reducer} is absent from the Fleet BFF allowlist`,
      )
    }
  })

  it("refreshes the current vehicle and the affected history after lifecycle writes", () => {
    const invalidation = localFunction("invalidateFleetLifecycleQueries")
    for (const [hook, requiredResources] of [
      ["useUpdateFleetVehicleDriver", ["fleet-vehicles"]],
      ["useRecordFleetService", ["fleet-vehicles", "fleet-service-records"]],
      ["useRecordFleetInspection", ["fleet-vehicles", "fleet-inspections"]],
    ] as const) {
      const source = exportedFunction(hook)
      assert.match(source, /onSuccess:[^\n]*invalidateFleetLifecycleQueries/)
      for (const resource of requiredResources) {
        assert.match(
          invalidation,
          new RegExp(`["']${resource}["']`),
          `${hook} does not refresh ${resource}`,
        )
      }
    }
  })
})
