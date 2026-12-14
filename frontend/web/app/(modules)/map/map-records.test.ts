import assert from "node:assert/strict"
import test from "node:test"
import { mapRecords } from "./map-records"

test("scope map records and warehouse positions to authorized records in the active company", () => {
  const company = { organizationId: "4", companyId: "7" }
  const exactId = "9007199254740993"
  const records = mapRecords({
    organizationId: 4n,
    companyId: 7n,
    vehicles: [
      { ...company, id: exactId, name: "Mapped truck", latitude: 0, longitude: 30.1 },
      { ...company, companyId: 8, id: "2", name: "Other company", latitude: 0, longitude: 30.1 },
      { ...company, organizationId: 6, id: "3", name: "Other tenant", latitude: 0, longitude: 30.1 },
    ],
    terminals: [
      { ...company, id: "15", name: "Counter", latitude: null, longitude: 30.1 },
      { ...company, companyId: null, id: "16", name: "Terminal without company", latitude: 0, longitude: 30.1 },
    ],
    warehouses: [
      { ...company, id: "25", name: "North warehouse" },
      { ...company, id: "26", name: "Unmapped warehouse" },
    ],
    warehouseGeo: [
      { organization_id: "4", warehouse_id: "25", latitude: -1.9, longitude: 30.1, city: "Kigali" },
      { organization_id: "4", company_id: "8", warehouse_id: "26", latitude: -1, longitude: 30.1 },
      { organization_id: "6", warehouse_id: "26", latitude: -1, longitude: 30.1 },
      { organization_id: "4", warehouse_id: "99", latitude: -1, longitude: 30.1 },
    ],
  })

  assert.deepEqual(records.map(({ href, pin }) => [href, !!pin]), [
    [`/fleet/vehicles/${exactId}`, true],
    ["/pos?tab=admin&terminal=15", false],
    ["/warehouse?tab=warehouses&filter=id%3A25", true],
    ["/warehouse?tab=warehouses&filter=id%3A26", false],
  ])
  assert.equal(records[0]?.pin?.lat, 0)
  assert.equal(records[2]?.pin?.label, "North warehouse")
  assert.equal(records[2]?.pin?.data.city, "Kigali")
  assert.equal(records[2]?.pin?.data.stock_value, undefined)
})

test("map records with invalid coordinates remain in the list without a pin", () => {
  const [record] = mapRecords({
    organizationId: 4n,
    companyId: 7n,
    vehicles: [{ organizationId: 4, companyId: 7, id: "1", latitude: 91, longitude: 180 }],
    terminals: [],
    warehouses: [],
    warehouseGeo: [],
  })
  assert.equal(record?.href, "/fleet/vehicles/1")
  assert.equal(record?.pin, undefined)
})
