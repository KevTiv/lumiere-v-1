import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { grantFixture } from "../../../packages/offline/tests/grant-fixture";
import { openNodeSqlite } from "../../../packages/offline/src/node-sqlite";
import {
  WAREHOUSE_SHELL_RESOURCE,
  WAREHOUSE_SHELL_SCHEMA_HASH,
  type WarehouseShellSnapshot,
} from "../../../packages/offline/src/warehouse-shell";
import {
  OfflineShellAdmissionError,
  OfflineShellBootstrap,
  type KeyValueStorage,
  type WarehouseReconnectTransport,
  type WarehouseServerReceipt,
} from "./offline-shell-bootstrap";

function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeWarehouseSnapshot(
  scope: Awaited<ReturnType<typeof grantFixture>>["claims"]["scope"],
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
        name: "Beverages",
        parent_id: null,
        sequence: 1,
      },
    ],
    products: [
      {
        id: "101",
        organization_id: scope.organizationId,
        name: "Espresso Roast 1kg",
        default_code: "ESP-1KG",
        barcode: "590000101",
        categ_id: "1",
        uom_id: "5",
      },
    ],
    locations: [
      {
        id: "201",
        organization_id: scope.organizationId,
        company_id: companyId,
        name: "Rack B2",
        complete_name: "WH/Rack B2",
        usage: "internal",
        barcode: "LOC-B2",
      },
    ],
    activeSessions: [
      {
        id: "301",
        organization_id: scope.organizationId,
        company_id: companyId,
        name: "Daily Spot Count",
        state: "in_progress",
        location_id: "201",
        updated_at_micros: "1700000000000000",
      },
    ],
  };
}

async function setupPreparedOfflineEnv(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "lumiere-off01-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "offline-shell.sqlite");
  const storage = memoryStorage();
  const fixture = await grantFixture();
  let now = fixture.claims.issuedAt;

  const warehouseClaims = {
    ...fixture.claims,
    resource: WAREHOUSE_SHELL_RESOURCE,
    schemaHash: WAREHOUSE_SHELL_SCHEMA_HASH,
  };
  const signedGrant = await fixture.sign(warehouseClaims);
  const snapshot = makeWarehouseSnapshot(warehouseClaims.scope);

  const onlineConn = openNodeSqlite(dbPath);
  const onlineBootstrap = new OfflineShellBootstrap({
    trust: fixture.trust,
    audience: fixture.claims.audience,
    storage,
    connection: onlineConn,
    nowSeconds: () => now,
  });
  await onlineBootstrap.prepareOnline({ signedGrant, snapshot });
  onlineConn.close();

  return {
    dbPath,
    storage,
    fixture,
    warehouseClaims,
    signedGrant,
    snapshot,
    getNow: () => now,
    setNow: (next: number) => {
      now = next;
    },
  };
}

test("OFF-01 Acceptance 1: cold-start offline -> record count -> survive restart -> reconnect & sync twice delivers exactly one observation to the right company", async (t) => {
  const env = await setupPreparedOfflineEnv(t);

  // 1. Cold-start offline (app boot #1 with no network).
  const offlineConn1 = openNodeSqlite(env.dbPath);
  const bootstrap1 = new OfflineShellBootstrap({
    trust: env.fixture.trust,
    audience: env.fixture.claims.audience,
    storage: env.storage,
    connection: offlineConn1,
    nowSeconds: env.getNow,
  });
  const handle1 = await bootstrap1.openOffline("9");
  const refs = handle1.readReferenceData();
  assert.equal(refs.scope.companyId, "9");
  assert.equal(refs.categories.length, 1);
  assert.equal(refs.products[0].name, "Espresso Roast 1kg");
  assert.equal(refs.locations[0].name, "Rack B2");
  assert.equal(refs.activeSessions[0].id, "301");

  const captured = handle1.recordCountObservation({
    deviceId: "handheld-7",
    sessionId: "301",
    productId: "101",
    locationId: "201",
    uomId: "5",
    qtyCounted: 18,
    clientSequence: 1,
    notes: "Sealed carton",
  });
  assert.equal(captured.status, "queued");
  assert.equal(captured.companyId, "9");
  offlineConn1.close();

  // 2. Full app restart (boot #2): reopen SQLite + storage offline and verify observation survived.
  env.setNow(env.getNow() + 60);
  const offlineConn2 = openNodeSqlite(env.dbPath);
  t.after(() => offlineConn2.close());
  const bootstrap2 = new OfflineShellBootstrap({
    trust: env.fixture.trust,
    audience: env.fixture.claims.audience,
    storage: env.storage,
    connection: offlineConn2,
    nowSeconds: env.getNow,
  });
  const handle2 = await bootstrap2.openOffline("9");
  const queuedAfterRestart = handle2.listQueuedObservations();
  assert.equal(queuedAfterRestart.length, 1);
  assert.equal(queuedAfterRestart[0].idempotencyKey, captured.idempotencyKey);
  assert.equal(queuedAfterRestart[0].qtyCounted, 18);

  // 3. Reconnect and sync TWICE (including simulating a lost response on first submit,
  //    then a second reconnect sync): server must receive EXACTLY ONE committed observation
  //    for company 9.
  const serverCommitted: WarehouseServerReceipt[] = [];
  let submitCalls = 0;
  let dropFirstResponse = true;

  const transport: WarehouseReconnectTransport = {
    isScopeCurrent: (scope) => scope.companyId === "9",
    getSessionState: async (_companyId, sessionId) =>
      sessionId === "301" ? "in_progress" : null,
    lookupReceipt: async ({ companyId, actorId, deviceId, idempotencyKey }) =>
      serverCommitted.find(
        (r) =>
          r.companyId === companyId &&
          r.actorId === actorId &&
          r.deviceId === deviceId &&
          r.idempotencyKey === idempotencyKey,
      ) ?? null,
    submitObservation: async (obs) => {
      submitCalls += 1;
      const receipt: WarehouseServerReceipt = {
        intentId: String(9000 + submitCalls),
        organizationId: obs.organizationId,
        companyId: obs.companyId,
        actorId: obs.actorId,
        deviceId: obs.deviceId,
        idempotencyKey: obs.idempotencyKey,
        sessionId: obs.sessionId,
        productId: obs.productId,
        locationId: obs.locationId,
        qtyCounted: obs.qtyCounted,
        status: "applied",
      };
      serverCommitted.push(receipt);
      if (dropFirstResponse) {
        dropFirstResponse = false;
        throw new Error("Simulated HTTP connection drop after server commit");
      }
      return receipt;
    },
  };

  // Reconnect #1: submit commits on server, response drops, receipt lookup immediately recovers it!
  const firstSync = await handle2.syncQueuedObservations(transport);
  assert.equal(firstSync.synced.length, 1);
  assert.equal(firstSync.synced[0].receiptIntentId, "9001");
  assert.equal(submitCalls, 1);
  assert.equal(serverCommitted.length, 1);
  assert.equal(serverCommitted[0].companyId, "9");

  // Reconnect #2: syncing again makes ZERO additional submissions and leaves exactly one record.
  const secondSync = await handle2.syncQueuedObservations(transport);
  assert.equal(secondSync.synced.length, 0);
  assert.equal(secondSync.unchanged.length, 1);
  assert.equal(submitCalls, 1);
  assert.equal(serverCommitted.length, 1);
  assert.equal(serverCommitted[0].companyId, "9");
});

test("OFF-01 Acceptance 2: expired grant, clock rollback, logout, company switch, and closed session each fail closed", async (t) => {
  // (a) Expired access grant blocks cold-start and active handle reads/captures.
  {
    const env = await setupPreparedOfflineEnv(t);
    const conn = openNodeSqlite(env.dbPath);
    t.after(() => conn.close());
    const bootstrap = new OfflineShellBootstrap({
      trust: env.fixture.trust,
      audience: env.fixture.claims.audience,
      storage: env.storage,
      connection: conn,
      nowSeconds: env.getNow,
    });
    const handle = await bootstrap.openOffline("9");
    assert.equal(handle.readReferenceData().products.length, 1);

    // Advance past grant expiry: active handle is blocked immediately.
    env.setNow(env.warehouseClaims.expiresAt);
    assert.throws(
      () => handle.readReferenceData(),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "expired_grant",
    );
    assert.throws(
      () =>
        handle.recordCountObservation({
          deviceId: "handheld-7",
          sessionId: "301",
          productId: "101",
          locationId: "201",
          uomId: "5",
          qtyCounted: 5,
          clientSequence: 1,
        }),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "expired_grant",
    );
    // Fresh cold-start while expired is also blocked.
    await assert.rejects(
      bootstrap.openOffline("9"),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "expired_grant",
    );
  }

  // (b) Observed clock rollback blocks admission.
  {
    const env = await setupPreparedOfflineEnv(t);
    const conn = openNodeSqlite(env.dbPath);
    t.after(() => conn.close());
    const bootstrap = new OfflineShellBootstrap({
      trust: env.fixture.trust,
      audience: env.fixture.claims.audience,
      storage: env.storage,
      connection: conn,
      nowSeconds: env.getNow,
    });
    env.setNow(env.getNow() + 120);
    await bootstrap.openOffline("9");
    env.setNow(env.getNow() - 10);
    await assert.rejects(
      bootstrap.openOffline("9"),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "clock_rollback",
    );
  }

  // (c) Logout blocks active handle and blocks fresh cold-start.
  {
    const env = await setupPreparedOfflineEnv(t);
    const conn = openNodeSqlite(env.dbPath);
    t.after(() => conn.close());
    const bootstrap = new OfflineShellBootstrap({
      trust: env.fixture.trust,
      audience: env.fixture.claims.audience,
      storage: env.storage,
      connection: conn,
      nowSeconds: env.getNow,
    });
    const handle = await bootstrap.openOffline("9");
    bootstrap.logout("user-signed-out");
    assert.throws(
      () => handle.readReferenceData(),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError && err.reason === "logged_out",
    );
    await assert.rejects(
      bootstrap.openOffline("9"),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "missing_grant",
    );
  }

  // (d) Company switch blocks previous company and refuses cross-company cold-start.
  {
    const env = await setupPreparedOfflineEnv(t);
    const conn = openNodeSqlite(env.dbPath);
    t.after(() => conn.close());
    const bootstrap = new OfflineShellBootstrap({
      trust: env.fixture.trust,
      audience: env.fixture.claims.audience,
      storage: env.storage,
      connection: conn,
      nowSeconds: env.getNow,
    });
    // Attempting to open company 8 with company 9's cached grant fails closed immediately.
    await assert.rejects(
      bootstrap.openOffline("8"),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "company_switched",
    );
    const handle9 = await bootstrap.openOffline("9");
    bootstrap.switchCompany("8");
    assert.throws(
      () => handle9.readReferenceData(),
      OfflineShellAdmissionError,
    );
    await assert.rejects(
      bootstrap.openOffline("9"),
      OfflineShellAdmissionError,
    );
  }

  // (e) Closed count session blocks both local capture and remote sync cleanly.
  {
    const env = await setupPreparedOfflineEnv(t);
    const conn = openNodeSqlite(env.dbPath);
    t.after(() => conn.close());
    const bootstrap = new OfflineShellBootstrap({
      trust: env.fixture.trust,
      audience: env.fixture.claims.audience,
      storage: env.storage,
      connection: conn,
      nowSeconds: env.getNow,
    });
    const handle = await bootstrap.openOffline("9");
    // Record while open, then simulate session closing remotely before sync.
    handle.recordCountObservation({
      deviceId: "handheld-7",
      sessionId: "301",
      productId: "101",
      locationId: "201",
      uomId: "5",
      qtyCounted: 14,
      clientSequence: 1,
    });

    let submitted = 0;
    const closedSessionTransport: WarehouseReconnectTransport = {
      isScopeCurrent: () => true,
      getSessionState: async () => "posted",
      lookupReceipt: async () => null,
      submitObservation: async () => {
        submitted += 1;
        throw new Error("Must never submit to a closed session");
      },
    };
    const syncResult = await handle.syncQueuedObservations(
      closedSessionTransport,
    );
    assert.equal(submitted, 0);
    assert.equal(syncResult.blocked.length, 1);
    assert.equal(syncResult.blocked[0].status, "conflict");
    assert.match(syncResult.blocked[0].lastError ?? "", /closed/i);

    // Subsequent local capture on the now-closed session is also blocked.
    assert.throws(
      () =>
        handle.recordCountObservation({
          deviceId: "handheld-7",
          sessionId: "301",
          productId: "101",
          locationId: "201",
          uomId: "5",
          qtyCounted: 15,
          clientSequence: 2,
        }),
      (err: unknown) =>
        err instanceof OfflineShellAdmissionError &&
        err.reason === "closed_session",
    );
  }
});
