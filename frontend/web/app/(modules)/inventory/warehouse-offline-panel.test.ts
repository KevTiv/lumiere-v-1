import assert from "node:assert/strict";
import test from "node:test";
import {
  canSyncObservation,
  prepareObservation,
  sessionChoices,
  warehouseChoices,
  type WarehouseSources,
} from "./warehouse-offline-model";

const scope = { organizationId: 7n, companyId: 4097n };
const warehouse = {
  ...scope,
  id: "9007199254740993",
  active: true,
  name: "Farm",
  lotStockId: 10,
};
const location = {
  ...scope,
  id: 10,
  active: true,
  usage: "internal",
  name: "Stores",
};
const product = {
  organizationId: 7,
  id: 44,
  type: "product",
  tracking: "none",
  active: true,
  name: "Maize",
  uomId: 5,
  categId: 33,
};
const unit = { organizationId: 7, id: 5, isActive: true, name: "Bag" };
const session = {
  ...scope,
  id: "18446744073709551615",
  locationId: 11,
  updatedAt: { microsSinceUnixEpoch: "1797512345000123" },
  state: "in_progress",
  productIds: [44],
  productCategoryIds: [],
};
const quant = {
  ...scope,
  id: 47,
  productId: 44,
  locationId: 11,
  lotId: null,
  ownerId: null,
  packageId: null,
  productVariantId: null,
  quantity: 75.5,
  availableQuantity: 50,
};
const source: WarehouseSources = {
  ...scope,
  warehouses: [warehouse],
  cycleCounts: [session],
  products: [product],
  uoms: [unit],
  locations: [location, { ...location, id: 11, locationId: 10 }],
  stockQuants: [quant],
};
const line = {
  warehouseId: warehouse.id,
  opType: "cycle_count_line" as const,
  productId: "44",
  sessionId: session.id,
  value: "0",
};

test("barcode observations preserve leading zeroes, enforce bytes, and never invent identifiers", () => {
  const scan = { ...line, opType: "barcode_scan" as const, value: " 00112 " };
  assert.deepEqual(prepareObservation(source, scan), {
    warehouseId: warehouse.id,
    opType: scan.opType,
    payload: { barcode: "00112", barcode_type: "unknown" },
  });
  for (const value of ["", "  ", "🔎".repeat(65)]) {
    assert.equal(prepareObservation(source, { ...scan, value }), null);
  }
  for (const row of [
    { ...warehouse, companyId: 4098n },
    { ...warehouse, active: false },
    { ...warehouse, id: Number(warehouse.id) },
  ]) {
    const wrong = { ...source, warehouses: [row] };
    assert.deepEqual(warehouseChoices(wrong), []);
    assert.equal(prepareObservation(wrong, scan), null);
  }
});

test("cycle capture preserves exact references, observed zero, stock unit, revision and on-hand baseline", () => {
  const captured = prepareObservation(source, line);
  assert.deepEqual(captured, {
    warehouseId: warehouse.id,
    opType: line.opType,
    payload: {
      cycle_count_id: session.id,
      product_id: "44",
      location_id: "11",
      uom_id: "5",
      qty_counted: 0,
      base_cycle_updated_at_micros: session.updatedAt.microsSinceUnixEpoch,
      base_expected_qty: 75.5,
    },
  });
  const empty = prepareObservation({ ...source, stockQuants: [] }, line);
  assert.ok(empty && empty.opType === "cycle_count_line");
  assert.equal(empty.payload.base_expected_qty, 0);
  for (const value of ["-1", "", "1e999", "2 items"])
    assert.equal(prepareObservation(source, { ...line, value }), null);
});

test("do not capture a stale, unscoped, incomplete or ineligible count", () => {
  const invalidSources: WarehouseSources[] = [
    { ...source, stockQuants: undefined },
    { ...source, stockQuants: [quant, quant] },
    { ...source, stockQuants: [{ ...quant, lotId: 9 }] },
    { ...source, stockQuants: [{ ...quant, quantity: undefined }] },
    { ...source, products: [{ ...product, tracking: "serial" }] },
    { ...source, products: [{ ...product, companyId: 9n }] },
    { ...source, uoms: [{ ...unit, isActive: false }] },
    {
      ...source,
      locations: [location, { ...location, id: 11, locationId: 11 }],
    },
    {
      ...source,
      locations: [
        location,
        { ...location, id: 11, locationId: 10, companyId: 9n },
      ],
    },
    ...[
      { ...session, state: "done" },
      { ...session, productIds: [99] },
      { ...session, updatedAt: undefined },
      { ...session, companyId: 4098n },
      { ...session, organizationId: 8n },
    ].map((row) => ({ ...source, cycleCounts: [row] })),
  ];
  for (const invalid of invalidSources) {
    assert.equal(prepareObservation(invalid, line), null);
  }
  assert.deepEqual(sessionChoices(source, "12"), []);
});

test("confirmed, conflicted and rejected rows cannot be dispatched again", () => {
  for (const syncState of [
    "queued",
    "pending",
    "submitting",
    "unknown",
  ] as const) {
    assert.equal(canSyncObservation({ syncState }), true);
  }
  for (const syncState of ["synced", "conflict", "failed"] as const) {
    assert.equal(canSyncObservation({ syncState }), false);
  }
});

test("typed creation, apply and exact receipt lookup carry the same actor and organization", async (t) => {
  const { createElement } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { QueryClient, QueryClientProvider } =
    await import("@tanstack/react-query");
  const {
    createLumiereApiClient,
    getLumiereApiClient,
    registerLumiereApiClient,
  } = await import("@lumiere/api-client");
  const { useWarehouseSyncTransport } =
    await import("@lumiere/query-hooks/hooks/inventory");
  const previous = getLumiereApiClient();
  const client = new QueryClient();
  t.after(() => {
    registerLumiereApiClient(previous);
    client.clear();
  });

  const actor = "ab".repeat(32);
  let transport!: ReturnType<typeof useWarehouseSyncTransport>;
  function Probe() {
    transport = useWarehouseSyncTransport(
      scope.organizationId,
      scope.companyId,
      actor,
    );
    return null;
  }
  renderToString(
    createElement(QueryClientProvider, { client }, createElement(Probe)),
  );
  const calls: { path: string; init: RequestInit }[] = [];
  let response: unknown = [];
  registerLumiereApiClient({
    ...createLumiereApiClient({ baseUrl: "" }),
    apiFetch: async (path, init = {}) => {
      calls.push({ path: String(path), init });
      return Response.json(response);
    },
  });
  const payload = JSON.stringify({
    barcode: "00002",
    barcode_type: "unknown",
    device_id: "phone",
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await transport.lookup("phone", "capture:4", signal), []);
  await transport.create(
    {
      warehouseId: 55n,
      opType: "barcode_scan",
      idempotencyKey: "capture:4",
      deviceId: "phone",
      payload,
      metadata: undefined,
    },
    signal,
  );
  await transport.apply(322n, signal);

  assert.deepEqual(
    calls.map((call) => call.path),
    [
      "/api/offline/warehouse/receipts?companyId=4097&deviceId=phone&idempotencyKey=capture%3A4",
      "/api/operations/erp.create_warehouse_sync_intent",
      "/api/operations/erp.apply_warehouse_sync_intent",
    ],
  );
  for (const { init } of calls) {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-lumiere-expected-actor"), actor);
    assert.equal(headers.get("x-lumiere-organization-id"), "7");
    assert.equal(init.redirect, "error");
    assert.equal(init.signal, signal);
  }
  assert.equal(calls[0].init.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
    companyId: 4097,
    params: {
      warehouse_id: 55,
      op_type: "barcode_scan",
      idempotency_key: "capture:4",
      device_id: { some: "phone" },
      payload,
      metadata: { none: [] },
    },
  });
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), {
    companyId: 4097,
    intentId: 322,
  });
  for (const invalid of [{}, null, [{}, {}]]) {
    response = invalid;
    await assert.rejects(
      transport.lookup("phone", "capture:4"),
      /Invalid warehouse receipt/,
    );
  }
});
