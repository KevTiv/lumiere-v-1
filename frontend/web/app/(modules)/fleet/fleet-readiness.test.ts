import assert from "node:assert/strict"
import test from "node:test"
import { fleetReadiness } from "./fleet-readiness"
import { fleetCompanyRows, fleetHistoryRows } from "./fleet-workspace"

const first = { id: 8, vehicle_id: 1, serviced_at: "2026-01-02", odometer_km: 1000 }
const last = {
  id: 9,
  vehicle_id: 1,
  serviced_at: "2026-02-02",
  odometer_km: 1200,
  cost_amount: 50000,
  currency_name: "RWF",
}

test("compares the two latest dated observations for one vehicle and links current inspection failures", () => {
  const rows = fleetReadiness(
    [{ id: 2 }, { id: 1 }],
    [last, first, { ...last, vehicle_id: 2 }],
    [
      { id: 44, vehicle_id: 1, inspected_at: "2026-02-01", outcome: "failed" },
      { id: 43, vehicle_id: 1, inspected_at: "2026-01-25", outcome: "passed" },
    ],
  )
  assert.equal(rows[0]?.id, "1")
  assert.equal(rows[0]?.inspection?.id, "44")
  assert.equal(rows[0]?.previous?.id, "8")
  assert.deepEqual(rows[0]?.rate, { km: 200, charge: 50000, currency: "RWF", perKm: 250 })
  assert.equal(rows[1]?.rate, null)
})

test("missing readings, reversed mileage, unverified currency or ambiguous dates cannot produce a rate", () => {
  for (const change of [
    { odometer_km: null },
    { odometer_km: 990 },
    { currency_name: "#2" },
    { cost_amount: null },
    { serviced_at: first.serviced_at },
    { serviced_at: null },
  ]) {
    assert.equal(fleetReadiness([{ id: 1 }], [first, { ...last, ...change }], [])[0]?.rate, null)
  }
})

test("uses scoped wire records with optional costs and preserves currency identity", () => {
  const vehicles = [{ id: 1, organizationId: 7n, companyId: 9n }]
  const service = { organizationId: 7n, companyId: 9n, vehicleId: 1, currencyId: 15 }
  const observations = fleetCompanyRows(
    [
      {
        ...service,
        id: 11,
        servicedAt: { __timestamp_micros_since_unix_epoch__: "1770000000000000" },
        odometerKm: { some: 800 },
      },
      {
        ...service,
        id: 12,
        servicedAt: { microsSinceUnixEpoch: 1770300000000000n },
        odometerKm: { some: 900 },
        costAmount: { some: 200 },
      },
      { ...service, id: 13, companyId: 10n, servicedAt: "2026-03-05", odometerKm: 1000, costAmount: 600 },
    ],
    7n,
    9n,
  )
  const rows = fleetHistoryRows(observations, {
    vehicles,
    employees: [],
    serviceTypes: [],
    currencies: [{ id: 15, code: "EUR" }],
  })
  assert.deepEqual(fleetReadiness(vehicles, rows, [])[0]?.rate, {
    km: 100,
    charge: 200,
    currency: "EUR",
    perKm: 2,
  })
})

test("inspection priority uses the same canonical outcome for raw and normalized records", () => {
  const read = (outcome: unknown) =>
    fleetReadiness([{ id: 1 }], [], [{ id: 6, vehicle_id: 1, inspected_at: "2026-02-01", outcome }])[0]
  for (const value of ["attention_required", "AttentionRequired", { attentionRequired: [] }]) {
    assert.equal(read(value)?.attention, true)
    assert.equal(read(value)?.outcome, "attention_required")
  }
  for (const value of ["Failed!", "Échec", { tag: "Failed", Passed: [] }, { Failed: [1] }]) {
    assert.equal(read(value)?.outcome, undefined)
  }
})
