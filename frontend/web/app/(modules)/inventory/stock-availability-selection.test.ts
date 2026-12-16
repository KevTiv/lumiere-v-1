import assert from "node:assert/strict"
import test from "node:test"
import { StoredDashboardSourceQueryError } from "../../../hooks/stored-dashboard-source-state"
import { availabilitySourceState } from "./use-availability-source"
import {
  floorPlanTarget,
  planningLocations,
  planningProducts,
  planningVariants,
  resolveStockFocus,
} from "./stock-availability-selection"

const scope = { organizationId: 7n, companyId: 4097n }
const product = {
  id: 12,
  organizationId: 7,
  name: "Feed",
  defaultCode: "FD-50",
  uomId: 8,
  type: "product",
  tracking: "none",
  active: true,
}
const quant = {
  ...scope,
  id: "9007199254740993",
  productId: 12,
  locationId: 15,
  ownerId: null,
  productVariantId: null,
}
const unit = { id: 8, name: "Bag", organizationId: 7, isActive: true }

test("only eligible products with a verifiable stock unit can be selected", () => {
  const rows = [
    product,
    { ...product, id: 1, active: false },
    { ...product, id: 2, type: "service" },
    { ...product, id: 3, tracking: "serial" },
    { ...product, id: 4, organizationId: 8 },
    { ...product, id: 5, tracking: undefined },
    { ...product, id: 6, type: undefined },
  ]
  assert.deepEqual(planningProducts(rows, [unit], scope), [
    { value: "12", label: "Feed · FD-50", tracking: "none", uomId: "8", unit: "Bag" },
  ])
  assert.deepEqual(planningProducts([product], [{ ...unit, organizationId: 8 }], scope), [])
  assert.deepEqual(planningProducts([product], [{ ...unit, isActive: false }], scope), [])
  assert.deepEqual(planningProducts([product], [{ ...unit, isActive: undefined }], scope), [])
})

test("stock sheets resolve the exact live quant and reject stale, duplicate or wrong-company references", () => {
  const focus = { kind: "stock", id: quant.id } as const
  assert.deepEqual(resolveStockFocus(focus, [quant], scope), {
    productId: "12",
    locationId: "15",
    variantId: undefined,
  })
  assert.equal(resolveStockFocus(focus, [quant, quant], scope), null)
  assert.equal(resolveStockFocus(focus, [{ ...quant, companyId: 4098n }], scope), null)
  assert.equal(resolveStockFocus(focus, [], scope), null)
  assert.equal(resolveStockFocus(focus, [{ ...quant, ownerId: "999" }], scope), null)
  assert.equal(resolveStockFocus(focus, [{ ...quant, productVariantId: undefined }], scope), null)
  assert.equal(resolveStockFocus({ kind: "product", id: Number(quant.id) }, [], scope), null)
})

test("a variant-only stock position cannot be interpreted as a template-wide balance", () => {
  const tracked = { ...quant, productVariantId: 109 }
  const scoped = planningVariants(
    "12",
    [tracked, { ...tracked, companyId: 4098n, productVariantId: 111 }],
    [
      { ...tracked, productVariantId: 112, ownerId: 1 },
      { ...tracked, productVariantId: 115 },
    ],
    scope,
  )
  assert.deepEqual(scoped, ["109", "115"])
  assert.equal(resolveStockFocus({ kind: "stock", id: tracked.id }, [tracked], scope)?.variantId, "109")
  assert.deepEqual(planningVariants("12", [quant, tracked], [], scope), ["109", "base"])
})

test("the location picker excludes quarantined, scrap, inactive and cross-company stock", () => {
  const location = {
    ...scope,
    id: 15,
    name: "Main",
    completeName: "Store / Main",
    active: true,
    usage: "internal",
    scrapLocation: false,
  }
  const warehouses = [{ ...scope, id: 30, whQcStockLocId: 16 }]
  assert.deepEqual(
    planningLocations(
      [
        location,
        { ...location, id: 16 },
        { ...location, id: 17, scrapLocation: true },
        { ...location, id: 18, active: false },
        { ...location, id: 19, companyId: 4098n },
      ],
      warehouses,
      scope,
    ),
    [{ value: "15", label: "Store / Main" }],
  )
})

test("incomplete or denied joins cannot use cached quantities, even while another source loads", () => {
  let retries = 0
  const source = {
    isFetching: false,
    isPending: false,
    isPaused: false,
    isError: false,
    error: null,
    data: { rows: [{ id: "123" }], complete: true },
    refetch: () => ++retries,
  }
  assert.equal(availabilitySourceState([source]).status, "ready")
  assert.equal(availabilitySourceState([{ ...source, isFetching: true }]).status, "loading")
  assert.equal(availabilitySourceState([{ ...source, isPaused: true }]).status, "error")
  assert.equal(
    availabilitySourceState([{ ...source, isError: true, error: new Error("Unavailable") }]).status,
    "error",
  )
  const partial = availabilitySourceState([source, { ...source, data: { ...source.data, complete: false } }])
  assert.equal(partial.status, "partial")
  if ("onRetry" in partial) partial.onRetry?.()
  assert.equal(retries, 2)
  const denied = {
    ...source,
    isError: true,
    error: new StoredDashboardSourceQueryError("stock-quants", 403, "Denied"),
  }
  assert.deepEqual(availabilitySourceState([denied, { ...source, isPending: true }]), { status: "denied" })
})

test("floor plans open only for a unique active zone in the current company", () => {
  const root = { ...scope, id: 15, active: true }
  const bin = { ...scope, id: quant.id, locationId: root.id, active: true }
  const warehouse = { ...scope, id: 45, active: true }
  const zone = {
    id: 2,
    warehouseId: 45,
    locationId: root.id,
    organizationId: scope.organizationId,
    isActive: true,
  }
  const resolve = (zones: (typeof zone)[], locations = [root, bin], warehouses = [warehouse]) =>
    floorPlanTarget(bin.id, locations, warehouses, zones, scope)
  assert.deepEqual(resolve([zone]), { warehouseId: "45", locationId: bin.id })
  assert.deepEqual(floorPlanTarget(root.id, [root], [warehouse], [zone], scope), {
    warehouseId: "45",
    locationId: "15",
  })
  assert.equal(resolve([]), null)
  assert.equal(resolve([zone, { ...zone, id: 3 }]), null)
  assert.equal(resolve([{ ...zone, isActive: false }]), null)
  assert.equal(resolve([{ ...zone, organizationId: 8n }]), null)
  assert.equal(resolve([zone], [root, { ...bin, companyId: 4098n }]), null)
  assert.equal(resolve([zone], [root, { ...bin, active: false }]), null)
  assert.equal(resolve([zone], [root, bin], [{ ...warehouse, companyId: 4098n }]), null)
  assert.equal(resolve([zone], [bin]), null)
  assert.equal(floorPlanTarget(Number(bin.id), [root, bin], [warehouse], [zone], scope), null)
})
