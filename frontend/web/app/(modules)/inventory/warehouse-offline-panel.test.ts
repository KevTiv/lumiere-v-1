import assert from "node:assert/strict";
import test from "node:test";
import { warehouseCountReviews } from "../../../lib/warehouse-sync-outbox";
import { checkCountReviews, reviewTarget } from "./warehouse-count-reviews";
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
    "awaiting_approval",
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
  assert.deepEqual(await transport.reviews(undefined, signal), []);
  await transport.fail(323n, "Rejected by manager", signal);
  assert.deepEqual(await transport.reviews(assignment.id, signal), []);

  assert.deepEqual(
    calls.map((call) => call.path),
    [
      "/api/offline/warehouse/receipts?companyId=4097&deviceId=phone&idempotencyKey=capture%3A4",
      "/api/operations/erp.create_warehouse_sync_intent",
      "/api/operations/erp.apply_warehouse_sync_intent",
      "/api/offline/warehouse/reviews?companyId=4097",
      "/api/operations/erp.fail_warehouse_sync_intent",
      "/api/offline/warehouse/reviews?companyId=4097&intentId=9007199254740997",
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
  assert.equal(calls[3].init.cache, "no-store");
  await assert.rejects(
    transport.apply(BigInt(assignment.id), signal),
    /MAX_SAFE_INTEGER/,
  );
  assert.equal(calls.length, 6);
  assert.deepEqual(JSON.parse(String(calls[4].init.body)), {
    companyId: 4097,
    intentId: 323,
    params: { last_error: "Rejected by manager", metadata: { none: [] } },
  });
  response = {};
  await assert.rejects(
    transport.reviews(undefined, signal),
    /Invalid warehouse review/,
  );
  response = [{}, {}];
  await assert.rejects(
    transport.reviews(assignment.id, signal),
    /Invalid warehouse review/,
  );
  for (const invalid of [{}, null, [{}, {}]]) {
    response = invalid;
    await assert.rejects(
      transport.lookup("phone", "capture:4"),
      /Invalid warehouse receipt/,
    );
  }
});

const reviewer = { ...scope, actorIdentity: "b".repeat(64) };
const assignment = {
  id: "9007199254740997",
  organizationId: "7",
  companyId: "4097",
  warehouseId: warehouse.id,
  createUid: "c".repeat(64),
  status: "awaiting_approval",
  payload: JSON.stringify(prepareObservation(source, line)!.payload),
};

test("a review link selects only the exact company and canonical count ID", () => {
  const target = (query: string) =>
    reviewTarget(new URLSearchParams(query), scope.companyId);
  assert.equal(target("tab=cycle-counts"), undefined);
  assert.equal(
    target(`reviewCompany=4097&reviewIntent=${assignment.id}`),
    assignment.id,
  );
  for (const invalid of [
    "reviewCompany=4097",
    "reviewIntent=3",
    "reviewIntent=3&reviewCompany=4098",
    "reviewIntent=03&reviewCompany=4097",
    "reviewIntent=3&reviewIntent=4&reviewCompany=4097",
    "reviewIntent=3&reviewCompany=4097&reviewCompany=4097",
  ]) {
    assert.equal(target(invalid), null);
  }
  const rows = [assignment];
  const selected = warehouseCountReviews(rows, reviewer, assignment.id);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].count.qty_counted, 0);
  assert.equal(selected[0].count.base_expected_qty, 75.5);
  assert.equal(
    selected[0].count.base_cycle_updated_at_micros,
    session.updatedAt.microsSinceUnixEpoch,
  );
  assert.throws(() => warehouseCountReviews(rows, reviewer, "45"));
});

test("review rejects self-approval, ambiguous or stale rows and missing count details", () => {
  for (const invalid of [
    { createUid: reviewer.actorIdentity },
    { companyId: "4098" },
    { organizationId: "8" },
    { status: "approved" },
    { id: Number(assignment.id) },
    { payload: "{" },
    {
      payload: JSON.stringify({
        ...JSON.parse(assignment.payload),
        base_expected_qty: undefined,
      }),
    },
  ]) {
    assert.throws(() =>
      warehouseCountReviews([{ ...assignment, ...invalid }], reviewer),
    );
  }
  assert.throws(() =>
    warehouseCountReviews([assignment, assignment], reviewer),
  );
});

test("manager decisions recheck the exact request and re-read after a lost response", async () => {
  const [row] = warehouseCountReviews([assignment], reviewer);
  const { signal } = new AbortController();
  for (const action of ["approve", "reject"] as const) {
    const calls: string[] = [];
    const decide = async (id: unknown, detail: string) => {
      calls.push(`${detail}:${id}`);
      throw new Error("lost response");
    };
    const expected = action === "approve" ? "approved" : "failed";
    const after = await checkCountReviews(
      reviewer,
      {
        reviews: async (id) => {
          assert.equal(id, assignment.id);
          calls.push("read");
          return calls.length === 1
            ? [assignment]
            : [{ ...assignment, status: expected }];
        },
        apply: (id) => decide(id, "approve"),
        fail: (id, reason) => decide(id, reason),
      },
      signal,
      { row, action },
    );
    assert.deepEqual(calls, [
      "read",
      `${action === "approve" ? "approve" : "Rejected by manager"}:${assignment.id}`,
      "read",
    ]);
    assert.equal(after[0].status, expected);
  }
  for (const changed of [
    [],
    [{ ...assignment, warehouseId: "4" }],
    [
      {
        ...assignment,
        payload: JSON.stringify({ ...row.count, qty_counted: 4 }),
      },
    ],
  ]) {
    let writes = 0;
    const unexpected = async () => {
      writes++;
    };
    await assert.rejects(
      checkCountReviews(
        reviewer,
        {
          reviews: async () => changed,
          apply: unexpected,
          fail: unexpected,
        },
        signal,
        { row, action: "approve" },
      ),
      /count changed/,
    );
    assert.equal(writes, 0);
  }
});

test("revoked and already decided reviews never execute, and missing receipts never confirm", async () => {
  const [row] = warehouseCountReviews([assignment], reviewer);
  const decision = { row, action: "approve" as const };
  const controller = new AbortController();
  let writes = 0;
  const write = async () => {
    writes++;
  };
  const commands = { apply: write, fail: write };
  const final = await checkCountReviews(
    reviewer,
    {
      ...commands,
      reviews: async () => [{ ...assignment, status: "approved" }],
    },
    controller.signal,
    decision,
  );
  assert.equal(final[0].status, "approved");
  assert.equal(writes, 0);
  await assert.rejects(
    checkCountReviews(
      reviewer,
      {
        ...commands,
        reviews: async () => {
          controller.abort();
          return [assignment];
        },
      },
      controller.signal,
      decision,
    ),
    { name: "AbortError" },
  );
  assert.equal(writes, 0);
  await assert.rejects(
    checkCountReviews(
      reviewer,
      { ...commands, reviews: async () => (writes ? [] : [assignment]) },
      new AbortController().signal,
      decision,
    ),
    /count changed/,
  );
  assert.equal(writes, 1);
});
