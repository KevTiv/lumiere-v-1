import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ProjectionScope } from "./contracts.ts";
import { openNodeSqlite } from "./node-sqlite.ts";
import {
  WAREHOUSE_SHELL_RESOURCE,
  WAREHOUSE_SHELL_SCHEMA_HASH,
  WarehouseShellError,
  WarehouseShellStore,
  buildObservationIdempotencyKey,
  type WarehouseShellSnapshot,
} from "./warehouse-shell.ts";

const company9Scope: ProjectionScope = {
  environmentId: "test-stdb",
  actorId: "ab".repeat(32),
  organizationId: "7",
  companyId: "9",
  authorizationVersion: "wh-auth-1",
};

function makeSnapshot(
  scope: ProjectionScope = company9Scope,
): WarehouseShellSnapshot {
  const companyId = scope.companyId ?? "9";
  return {
    kind: "warehouse_shell_snapshot",
    resource: WAREHOUSE_SHELL_RESOURCE,
    schemaHash: WAREHOUSE_SHELL_SCHEMA_HASH,
    scope,
    categories: [
      {
        id: "1",
        organization_id: scope.organizationId,
        company_id: companyId,
        name: "Coffee",
        parent_id: null,
        sequence: 1,
      },
      {
        id: "2",
        organization_id: scope.organizationId,
        company_id: null,
        name: "Shared Packaging",
        parent_id: null,
        sequence: 2,
      },
    ],
    products: [
      {
        id: "101",
        organization_id: scope.organizationId,
        name: "Arabica Beans 1kg",
        default_code: "SKU-101",
        barcode: "5901234123457",
        categ_id: "1",
        uom_id: "5",
      },
    ],
    locations: [
      {
        id: "201",
        organization_id: scope.organizationId,
        company_id: companyId,
        name: "Aisle A1",
        complete_name: "WH/Aisle A1",
        usage: "internal",
        barcode: "LOC-A1",
      },
    ],
    activeSessions: [
      {
        id: "301",
        organization_id: scope.organizationId,
        company_id: companyId,
        name: "Morning Cycle Count",
        state: "in_progress",
        location_id: "201",
        updated_at_micros: "1700000000000000",
      },
    ],
  };
}

test("warehouse shell persists reference data and queued observations durably across SQLite restarts", (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "lumiere-wh-shell-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "warehouse.sqlite");

  const conn1 = openNodeSqlite(dbPath);
  const store1 = new WarehouseShellStore(conn1, company9Scope);
  assert.equal(store1.hasSynchronizedSnapshot(), false);
  store1.saveSnapshot(makeSnapshot(), 1_700_000_000_000);
  assert.equal(store1.hasSynchronizedSnapshot(), true);

  const recorded = store1.recordObservation(
    {
      deviceId: "scanner-01",
      sessionId: "301",
      productId: "101",
      locationId: "201",
      uomId: "5",
      qtyCounted: 42.5,
      clientSequence: 1,
      notes: "Top shelf verified",
    },
    "2026-12-20T10:00:00.000Z",
  );
  assert.equal(recorded.status, "queued");
  assert.equal(recorded.companyId, "9");
  assert.equal(
    recorded.idempotencyKey,
    buildObservationIdempotencyKey({
      organizationId: "7",
      companyId: "9",
      actorId: company9Scope.actorId,
      sessionId: "301",
      productId: "101",
      locationId: "201",
      clientSequence: 1,
    }),
  );
  // Repeating identical capture with same key is idempotent.
  const duplicate = store1.recordObservation(
    {
      deviceId: "scanner-01",
      sessionId: "301",
      productId: "101",
      locationId: "201",
      uomId: "5",
      qtyCounted: 42.5,
      clientSequence: 1,
      notes: "Top shelf verified",
    },
    "2026-12-20T10:01:00.000Z",
  );
  assert.equal(duplicate.idempotencyKey, recorded.idempotencyKey);
  assert.equal(store1.listObservations().length, 1);
  conn1.close();

  // Reopen after restart: both reference data and queued observation survive intact.
  const conn2 = openNodeSqlite(dbPath);
  t.after(() => conn2.close());
  const store2 = new WarehouseShellStore(conn2, company9Scope);
  assert.equal(store2.hasSynchronizedSnapshot(), true);
  assert.equal(store2.listCategories().length, 2);
  assert.equal(store2.listProducts().length, 1);
  assert.equal(store2.listLocations().length, 1);
  assert.equal(store2.listActiveSessions().length, 1);
  const reloaded = store2.listObservations();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].qtyCounted, 42.5);
  assert.equal(reloaded[0].idempotencyKey, recorded.idempotencyKey);
});

test("warehouse shell enforces strict company isolation, closed-session blocking, and foreign reference denial", (t: TestContext) => {
  const conn = openNodeSqlite(":memory:");
  t.after(() => conn.close());
  const store9 = new WarehouseShellStore(conn, company9Scope);
  store9.saveSnapshot(makeSnapshot(), 1_700_000_000_000);
  store9.recordObservation({
    deviceId: "scanner-01",
    sessionId: "301",
    productId: "101",
    locationId: "201",
    uomId: "5",
    qtyCounted: 12,
    clientSequence: 1,
  });

  // Company 8 cannot see company 9's reference data or queued observations.
  const company8Scope: ProjectionScope = { ...company9Scope, companyId: "8" };
  const store8 = new WarehouseShellStore(conn, company8Scope);
  assert.equal(store8.hasSynchronizedSnapshot(), false);
  assert.deepEqual(store8.listProducts(), []);
  assert.deepEqual(store8.listActiveSessions(), []);
  assert.deepEqual(store8.listObservations(), []);

  // Unknown product or location fails closed.
  assert.throws(
    () =>
      store9.recordObservation({
        deviceId: "scanner-01",
        sessionId: "301",
        productId: "999",
        locationId: "201",
        uomId: "5",
        qtyCounted: 5,
        clientSequence: 2,
      }),
    (err: unknown) =>
      err instanceof WarehouseShellError && err.code === "unknown_reference",
  );

  // Conflicting payload under the same idempotency sequence fails closed.
  assert.throws(
    () =>
      store9.recordObservation({
        deviceId: "scanner-01",
        sessionId: "301",
        productId: "101",
        locationId: "201",
        uomId: "5",
        qtyCounted: 99,
        clientSequence: 1,
      }),
    (err: unknown) =>
      err instanceof WarehouseShellError && err.code === "idempotency_conflict",
  );

  // Closed session blocks capture cleanly.
  store9.markSessionClosed("301", "posted");
  assert.deepEqual(store9.listActiveSessions(), []);
  assert.throws(
    () =>
      store9.recordObservation({
        deviceId: "scanner-01",
        sessionId: "301",
        productId: "101",
        locationId: "201",
        uomId: "5",
        qtyCounted: 5,
        clientSequence: 3,
      }),
    (err: unknown) =>
      err instanceof WarehouseShellError && err.code === "closed_session",
  );
});

test("clearing reference cache invalidates open handle while preserving durable observations", (t: TestContext) => {
  const conn = openNodeSqlite(":memory:");
  t.after(() => conn.close());
  const store = new WarehouseShellStore(conn, company9Scope);
  store.saveSnapshot(makeSnapshot(), 1_700_000_000_000);
  store.recordObservation({
    deviceId: "scanner-01",
    sessionId: "301",
    productId: "101",
    locationId: "201",
    uomId: "5",
    qtyCounted: 7,
    clientSequence: 1,
  });

  store.clearReferenceCache();
  assert.throws(
    () => store.listProducts(),
    (err: unknown) =>
      err instanceof WarehouseShellError && err.code === "scope_cleared",
  );

  const reopened = new WarehouseShellStore(conn, company9Scope);
  assert.equal(reopened.hasSynchronizedSnapshot(), false);
  assert.deepEqual(reopened.listProducts(), []);
  assert.equal(reopened.listObservations().length, 1);
});
