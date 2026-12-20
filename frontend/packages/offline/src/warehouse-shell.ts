import { objectValue, stringValue, u32, u64 } from "./codecs";
import { checkedScope, type ProjectionScope } from "./contracts";
import type { SqliteConnection } from "./sqlite";

export const WAREHOUSE_SHELL_RESOURCE = "warehouse-shell";
export const WAREHOUSE_SHELL_SCHEMA_HASH =
  "sha256:8f4e2a91c5d7b03e6a1c4f92d8e5b30a7c1f6e49d2a8b5c3e1f7a9d4c2b8e601";

const MAX_SNAPSHOT_ROWS = 1000;
const ACTIVE_SESSION_STATES = new Set(["draft", "in_progress"]);
const SAFE_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/;

export interface OfflineCategoryRef {
  readonly id: string;
  readonly organization_id: string;
  readonly company_id: string | null;
  readonly name: string;
  readonly parent_id: string | null;
  readonly sequence: number;
}

export interface OfflineProductRef {
  readonly id: string;
  readonly organization_id: string;
  readonly name: string;
  readonly default_code: string | null;
  readonly barcode: string | null;
  readonly categ_id: string;
  readonly uom_id: string;
}

export interface OfflineLocationRef {
  readonly id: string;
  readonly organization_id: string;
  readonly company_id: string | null;
  readonly name: string;
  readonly complete_name: string | null;
  readonly usage: string;
  readonly barcode: string | null;
}

export interface OfflineCountSessionRef {
  readonly id: string;
  readonly organization_id: string;
  readonly company_id: string;
  readonly name: string;
  readonly state: string;
  readonly location_id: string;
  readonly updated_at_micros: string;
}

export interface WarehouseShellSnapshot {
  readonly kind: "warehouse_shell_snapshot";
  readonly resource: typeof WAREHOUSE_SHELL_RESOURCE;
  readonly schemaHash: typeof WAREHOUSE_SHELL_SCHEMA_HASH;
  readonly scope: Readonly<ProjectionScope>;
  readonly categories: readonly OfflineCategoryRef[];
  readonly products: readonly OfflineProductRef[];
  readonly locations: readonly OfflineLocationRef[];
  readonly activeSessions: readonly OfflineCountSessionRef[];
}

export type WarehouseObservationStatus =
  | "queued"
  | "synced"
  | "conflict"
  | "failed";

export interface WarehouseCountObservationInput {
  readonly deviceId: string;
  readonly sessionId: string;
  readonly productId: string;
  readonly locationId: string;
  readonly uomId: string;
  readonly qtyCounted: number;
  readonly clientSequence: number;
  readonly notes?: string;
}

export interface QueuedWarehouseObservation {
  readonly idempotencyKey: string;
  readonly organizationId: string;
  readonly companyId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly productId: string;
  readonly locationId: string;
  readonly uomId: string;
  readonly qtyCounted: number;
  readonly baseSessionUpdatedAtMicros: string;
  readonly notes: string | null;
  readonly status: WarehouseObservationStatus;
  readonly receiptIntentId: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export class WarehouseShellError extends Error {
  readonly code:
    | "invalid_scope"
    | "invalid_snapshot"
    | "closed_session"
    | "unknown_reference"
    | "invalid_quantity"
    | "idempotency_conflict"
    | "scope_cleared";

  constructor(
    code: WarehouseShellError["code"],
    message: string,
  ) {
    super(message);
    this.name = "WarehouseShellError";
    this.code = code;
  }
}

export function isActiveCountSessionState(state: string): boolean {
  return ACTIVE_SESSION_STATES.has(state);
}

export function warehouseScopeKey(scope: ProjectionScope): string {
  const checked = checkedScope(scope);
  if (checked.companyId === null) {
    throw new WarehouseShellError(
      "invalid_scope",
      "Warehouse shell requires an explicit company scope",
    );
  }
  return JSON.stringify([
    checked.environmentId,
    checked.actorId,
    checked.organizationId,
    checked.companyId,
    checked.authorizationVersion,
    WAREHOUSE_SHELL_SCHEMA_HASH,
  ]);
}

function observationOwnerKey(scope: ProjectionScope): string {
  const checked = checkedScope(scope);
  if (checked.companyId === null) {
    throw new WarehouseShellError(
      "invalid_scope",
      "Warehouse observations require an explicit company scope",
    );
  }
  return JSON.stringify([
    checked.environmentId,
    checked.actorId,
    checked.organizationId,
    checked.companyId,
  ]);
}

export function buildObservationIdempotencyKey(params: {
  readonly organizationId: string;
  readonly companyId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly productId: string;
  readonly locationId: string;
  readonly clientSequence: number;
}): string {
  const org = u64(params.organizationId);
  const company = u64(params.companyId);
  const session = u64(params.sessionId);
  const product = u64(params.productId);
  const location = u64(params.locationId);
  if (
    !Number.isSafeInteger(params.clientSequence) ||
    params.clientSequence < 1
  ) {
    throw new WarehouseShellError(
      "invalid_quantity",
      "Client observation sequence must be a positive integer",
    );
  }
  const actorTag = params.actorId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16);
  if (!actorTag) {
    throw new WarehouseShellError("invalid_scope", "Invalid actor identifier");
  }
  const key = `whcount:${org}:${company}:${actorTag}:s${session}:p${product}:l${location}:seq${params.clientSequence}`;
  if (!SAFE_KEY_PATTERN.test(key)) {
    throw new WarehouseShellError(
      "invalid_scope",
      "Derived observation idempotency key is invalid",
    );
  }
  return key;
}

function nullableString(value: unknown): string | null {
  return value === null ? null : stringValue(value);
}

function nullableU64(value: unknown): string | null {
  return value === null ? null : u64(value);
}

function decodeCategory(value: unknown, scope: ProjectionScope): OfflineCategoryRef {
  const row = objectValue(value, [
    "id",
    "organization_id",
    "company_id",
    "name",
    "parent_id",
    "sequence",
  ]);
  const organizationId = u64(row.organization_id);
  const companyId = nullableU64(row.company_id);
  if (
    organizationId !== scope.organizationId ||
    (companyId !== null && companyId !== scope.companyId)
  ) {
    throw new WarehouseShellError(
      "invalid_snapshot",
      "Category row lies outside warehouse company scope",
    );
  }
  return {
    id: u64(row.id),
    organization_id: organizationId,
    company_id: companyId,
    name: stringValue(row.name),
    parent_id: nullableU64(row.parent_id),
    sequence: u32(row.sequence),
  };
}

function decodeProduct(value: unknown, scope: ProjectionScope): OfflineProductRef {
  const row = objectValue(value, [
    "id",
    "organization_id",
    "name",
    "default_code",
    "barcode",
    "categ_id",
    "uom_id",
  ]);
  const organizationId = u64(row.organization_id);
  if (organizationId !== scope.organizationId) {
    throw new WarehouseShellError(
      "invalid_snapshot",
      "Product row lies outside organization scope",
    );
  }
  return {
    id: u64(row.id),
    organization_id: organizationId,
    name: stringValue(row.name),
    default_code: nullableString(row.default_code),
    barcode: nullableString(row.barcode),
    categ_id: u64(row.categ_id),
    uom_id: u64(row.uom_id),
  };
}

function decodeLocation(value: unknown, scope: ProjectionScope): OfflineLocationRef {
  const row = objectValue(value, [
    "id",
    "organization_id",
    "company_id",
    "name",
    "complete_name",
    "usage",
    "barcode",
  ]);
  const organizationId = u64(row.organization_id);
  const companyId = nullableU64(row.company_id);
  if (
    organizationId !== scope.organizationId ||
    (companyId !== null && companyId !== scope.companyId)
  ) {
    throw new WarehouseShellError(
      "invalid_snapshot",
      "Location row lies outside warehouse company scope",
    );
  }
  return {
    id: u64(row.id),
    organization_id: organizationId,
    company_id: companyId,
    name: stringValue(row.name),
    complete_name: nullableString(row.complete_name),
    usage: stringValue(row.usage),
    barcode: nullableString(row.barcode),
  };
}

function decodeSession(
  value: unknown,
  scope: ProjectionScope,
): OfflineCountSessionRef {
  const row = objectValue(value, [
    "id",
    "organization_id",
    "company_id",
    "name",
    "state",
    "location_id",
    "updated_at_micros",
  ]);
  const organizationId = u64(row.organization_id);
  const companyId = u64(row.company_id);
  const state = stringValue(row.state);
  if (
    organizationId !== scope.organizationId ||
    companyId !== scope.companyId
  ) {
    throw new WarehouseShellError(
      "invalid_snapshot",
      "Count session row lies outside warehouse company scope",
    );
  }
  if (!isActiveCountSessionState(state)) {
    throw new WarehouseShellError(
      "closed_session",
      `Count session ${u64(row.id)} is not active (${state})`,
    );
  }
  return {
    id: u64(row.id),
    organization_id: organizationId,
    company_id: companyId,
    name: stringValue(row.name),
    state,
    location_id: u64(row.location_id),
    updated_at_micros: u64(row.updated_at_micros),
  };
}

function boundedList<T>(
  input: unknown,
  decode: (value: unknown) => T & { readonly id: string },
): T[] {
  if (!Array.isArray(input) || input.length > MAX_SNAPSHOT_ROWS) {
    throw new WarehouseShellError(
      "invalid_snapshot",
      "Warehouse snapshot collection is missing or exceeds row limit",
    );
  }
  const seen = new Set<string>();
  const rows: T[] = [];
  for (const item of input) {
    const decoded = decode(item);
    if (seen.has(decoded.id)) {
      throw new WarehouseShellError(
        "invalid_snapshot",
        `Duplicate snapshot entity ID ${decoded.id}`,
      );
    }
    seen.add(decoded.id);
    rows.push(decoded);
  }
  return rows;
}

/**
 * Durable SQLite store for OFF-01 warehouse cold-start reference data
 * (categories, products, locations, active count sessions) and durable
 * queued count observations isolated by company, organization, and actor.
 */
export class WarehouseShellStore {
  readonly scope: Readonly<ProjectionScope>;
  readonly #connection: SqliteConnection;
  readonly #scopeKey: string;
  readonly #ownerKey: string;
  readonly #generation: string;
  #invalidated = false;

  constructor(connection: SqliteConnection, scope: ProjectionScope) {
    this.#connection = connection;
    this.scope = checkedScope(scope);
    this.#scopeKey = warehouseScopeKey(this.scope);
    this.#ownerKey = observationOwnerKey(this.scope);
    this.#initialize();
    this.#generation = this.#readGeneration();
  }

  #initialize(): void {
    this.#connection.transaction(() => {
      this.#connection.exec(
        'CREATE TABLE IF NOT EXISTS "_lumiere_warehouse_shell_meta" (scope TEXT PRIMARY KEY, schema_hash TEXT NOT NULL, captured_at INTEGER NOT NULL, generation TEXT NOT NULL);',
      );
      this.#connection.exec(
        'CREATE TABLE IF NOT EXISTS "_lumiere_warehouse_categories" ("_lumiere_scope" TEXT NOT NULL, id TEXT NOT NULL, organization_id TEXT NOT NULL, company_id TEXT, name TEXT NOT NULL, parent_id TEXT, sequence INTEGER NOT NULL, PRIMARY KEY ("_lumiere_scope", id));',
      );
      this.#connection.exec(
        'CREATE TABLE IF NOT EXISTS "_lumiere_warehouse_products" ("_lumiere_scope" TEXT NOT NULL, id TEXT NOT NULL, organization_id TEXT NOT NULL, name TEXT NOT NULL, default_code TEXT, barcode TEXT, categ_id TEXT NOT NULL, uom_id TEXT NOT NULL, PRIMARY KEY ("_lumiere_scope", id));',
      );
      this.#connection.exec(
        'CREATE TABLE IF NOT EXISTS "_lumiere_warehouse_locations" ("_lumiere_scope" TEXT NOT NULL, id TEXT NOT NULL, organization_id TEXT NOT NULL, company_id TEXT, name TEXT NOT NULL, complete_name TEXT, usage TEXT NOT NULL, barcode TEXT, PRIMARY KEY ("_lumiere_scope", id));',
      );
      this.#connection.exec(
        'CREATE TABLE IF NOT EXISTS "_lumiere_warehouse_sessions" ("_lumiere_scope" TEXT NOT NULL, id TEXT NOT NULL, organization_id TEXT NOT NULL, company_id TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL, location_id TEXT NOT NULL, updated_at_micros TEXT NOT NULL, PRIMARY KEY ("_lumiere_scope", id));',
      );
      this.#connection.exec(
        'CREATE TABLE IF NOT EXISTS "_lumiere_warehouse_observations" ("_lumiere_owner" TEXT NOT NULL, idempotency_key TEXT NOT NULL, organization_id TEXT NOT NULL, company_id TEXT NOT NULL, actor_id TEXT NOT NULL, device_id TEXT NOT NULL, session_id TEXT NOT NULL, product_id TEXT NOT NULL, location_id TEXT NOT NULL, uom_id TEXT NOT NULL, qty_counted REAL NOT NULL, base_session_updated_at_micros TEXT NOT NULL, notes TEXT, status TEXT NOT NULL, receipt_intent_id TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY ("_lumiere_owner", idempotency_key));',
      );
      this.#connection.run(
        'INSERT OR IGNORE INTO "_lumiere_warehouse_shell_meta" (scope, schema_hash, captured_at, generation) VALUES (?, ?, ?, ?)',
        [this.#scopeKey, WAREHOUSE_SHELL_SCHEMA_HASH, 0, "0"],
      );
      const meta = this.#connection.all(
        'SELECT schema_hash FROM "_lumiere_warehouse_shell_meta" WHERE scope = ?',
        [this.#scopeKey],
      )[0];
      if (meta && meta.schema_hash !== WAREHOUSE_SHELL_SCHEMA_HASH) {
        throw new WarehouseShellError(
          "invalid_snapshot",
          "Warehouse shell schema mismatch; resnapshot required",
        );
      }
    });
  }

  #readGeneration(): string {
    const row = this.#connection.all(
      'SELECT generation FROM "_lumiere_warehouse_shell_meta" WHERE scope = ?',
      [this.#scopeKey],
    )[0];
    if (!row) {
      throw new WarehouseShellError(
        "scope_cleared",
        "Missing warehouse shell generation",
      );
    }
    return u64(row.generation);
  }

  #assertActive(): void {
    if (this.#invalidated || this.#readGeneration() !== this.#generation) {
      throw new WarehouseShellError(
        "scope_cleared",
        "Warehouse offline scope was cleared; reauthenticate before reopening",
      );
    }
  }

  hasSynchronizedSnapshot(): boolean {
    this.#assertActive();
    const row = this.#connection.all(
      'SELECT captured_at FROM "_lumiere_warehouse_shell_meta" WHERE scope = ?',
      [this.#scopeKey],
    )[0];
    return typeof row?.captured_at === "number" && row.captured_at > 0;
  }

  lastCapturedAt(): number | null {
    this.#assertActive();
    const row = this.#connection.all(
      'SELECT captured_at FROM "_lumiere_warehouse_shell_meta" WHERE scope = ?',
      [this.#scopeKey],
    )[0];
    return typeof row?.captured_at === "number" && row.captured_at > 0
      ? row.captured_at
      : null;
  }

  saveSnapshot(raw: unknown, capturedAt = Date.now()): void {
    this.#assertActive();
    const envelope = objectValue(raw, [
      "kind",
      "resource",
      "schemaHash",
      "scope",
      "categories",
      "products",
      "locations",
      "activeSessions",
    ]);
    if (
      envelope.kind !== "warehouse_shell_snapshot" ||
      envelope.resource !== WAREHOUSE_SHELL_RESOURCE ||
      envelope.schemaHash !== WAREHOUSE_SHELL_SCHEMA_HASH ||
      warehouseScopeKey(checkedScope(envelope.scope)) !== this.#scopeKey
    ) {
      throw new WarehouseShellError(
        "invalid_snapshot",
        "Warehouse snapshot scope or schema mismatch",
      );
    }
    const categories = boundedList(envelope.categories, (row) =>
      decodeCategory(row, this.scope),
    );
    const products = boundedList(envelope.products, (row) =>
      decodeProduct(row, this.scope),
    );
    const locations = boundedList(envelope.locations, (row) =>
      decodeLocation(row, this.scope),
    );
    const sessions = boundedList(envelope.activeSessions, (row) =>
      decodeSession(row, this.scope),
    );

    this.#connection.transaction(() => {
      this.#assertActive();
      this.#connection.run(
        'DELETE FROM "_lumiere_warehouse_categories" WHERE "_lumiere_scope" = ?',
        [this.#scopeKey],
      );
      this.#connection.run(
        'DELETE FROM "_lumiere_warehouse_products" WHERE "_lumiere_scope" = ?',
        [this.#scopeKey],
      );
      this.#connection.run(
        'DELETE FROM "_lumiere_warehouse_locations" WHERE "_lumiere_scope" = ?',
        [this.#scopeKey],
      );
      this.#connection.run(
        'DELETE FROM "_lumiere_warehouse_sessions" WHERE "_lumiere_scope" = ?',
        [this.#scopeKey],
      );
      for (const category of categories) {
        this.#connection.run(
          'INSERT INTO "_lumiere_warehouse_categories" ("_lumiere_scope", id, organization_id, company_id, name, parent_id, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            this.#scopeKey,
            category.id,
            category.organization_id,
            category.company_id,
            category.name,
            category.parent_id,
            category.sequence,
          ],
        );
      }
      for (const product of products) {
        this.#connection.run(
          'INSERT INTO "_lumiere_warehouse_products" ("_lumiere_scope", id, organization_id, name, default_code, barcode, categ_id, uom_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            this.#scopeKey,
            product.id,
            product.organization_id,
            product.name,
            product.default_code,
            product.barcode,
            product.categ_id,
            product.uom_id,
          ],
        );
      }
      for (const location of locations) {
        this.#connection.run(
          'INSERT INTO "_lumiere_warehouse_locations" ("_lumiere_scope", id, organization_id, company_id, name, complete_name, usage, barcode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            this.#scopeKey,
            location.id,
            location.organization_id,
            location.company_id,
            location.name,
            location.complete_name,
            location.usage,
            location.barcode,
          ],
        );
      }
      for (const session of sessions) {
        this.#connection.run(
          'INSERT INTO "_lumiere_warehouse_sessions" ("_lumiere_scope", id, organization_id, company_id, name, state, location_id, updated_at_micros) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            this.#scopeKey,
            session.id,
            session.organization_id,
            session.company_id,
            session.name,
            session.state,
            session.location_id,
            session.updated_at_micros,
          ],
        );
      }
      this.#connection.run(
        'UPDATE "_lumiere_warehouse_shell_meta" SET captured_at = ? WHERE scope = ?',
        [Math.max(1, Math.floor(capturedAt)), this.#scopeKey],
      );
    });
  }

  listCategories(): OfflineCategoryRef[] {
    this.#assertActive();
    return this.#connection
      .all(
        'SELECT id, organization_id, company_id, name, parent_id, sequence FROM "_lumiere_warehouse_categories" WHERE "_lumiere_scope" = ? ORDER BY sequence ASC, name ASC, id ASC',
        [this.#scopeKey],
      )
      .map((row) => decodeCategory(row, this.scope));
  }

  listProducts(): OfflineProductRef[] {
    this.#assertActive();
    return this.#connection
      .all(
        'SELECT id, organization_id, name, default_code, barcode, categ_id, uom_id FROM "_lumiere_warehouse_products" WHERE "_lumiere_scope" = ? ORDER BY name ASC, id ASC',
        [this.#scopeKey],
      )
      .map((row) => decodeProduct(row, this.scope));
  }

  listLocations(): OfflineLocationRef[] {
    this.#assertActive();
    return this.#connection
      .all(
        'SELECT id, organization_id, company_id, name, complete_name, usage, barcode FROM "_lumiere_warehouse_locations" WHERE "_lumiere_scope" = ? ORDER BY name ASC, id ASC',
        [this.#scopeKey],
      )
      .map((row) => decodeLocation(row, this.scope));
  }

  listActiveSessions(): OfflineCountSessionRef[] {
    this.#assertActive();
    const rows = this.#connection.all(
      'SELECT id, organization_id, company_id, name, state, location_id, updated_at_micros FROM "_lumiere_warehouse_sessions" WHERE "_lumiere_scope" = ? ORDER BY id ASC',
      [this.#scopeKey],
    );
    const active: OfflineCountSessionRef[] = [];
    for (const row of rows) {
      if (typeof row.state === "string" && isActiveCountSessionState(row.state)) {
        active.push(decodeSession(row, this.scope));
      }
    }
    return active;
  }

  getSession(sessionId: string): OfflineCountSessionRef | null {
    this.#assertActive();
    const row = this.#connection.all(
      'SELECT id, organization_id, company_id, name, state, location_id, updated_at_micros FROM "_lumiere_warehouse_sessions" WHERE "_lumiere_scope" = ? AND id = ?',
      [this.#scopeKey, u64(sessionId)],
    )[0];
    if (!row) return null;
    if (typeof row.state !== "string") return null;
    return {
      id: u64(row.id),
      organization_id: u64(row.organization_id),
      company_id: u64(row.company_id),
      name: stringValue(row.name),
      state: row.state,
      location_id: u64(row.location_id),
      updated_at_micros: u64(row.updated_at_micros),
    };
  }

  markSessionClosed(sessionId: string, closedState: "validated" | "posted" | "cancelled" | "closed" = "closed"): void {
    this.#assertActive();
    this.#connection.transaction(() => {
      this.#assertActive();
      this.#connection.run(
        'UPDATE "_lumiere_warehouse_sessions" SET state = ? WHERE "_lumiere_scope" = ? AND id = ?',
        [closedState, this.#scopeKey, u64(sessionId)],
      );
    });
  }

  recordObservation(
    input: WarehouseCountObservationInput,
    nowIso = new Date().toISOString(),
  ): QueuedWarehouseObservation {
    this.#assertActive();
    if (this.scope.companyId === null) {
      throw new WarehouseShellError(
        "invalid_scope",
        "Warehouse observation requires an explicit company scope",
      );
    }
    if (!Number.isFinite(input.qtyCounted) || input.qtyCounted < 0) {
      throw new WarehouseShellError(
        "invalid_quantity",
        "Counted quantity must be a finite non-negative number",
      );
    }
    if (!SAFE_KEY_PATTERN.test(input.deviceId) || input.deviceId.length > 128) {
      throw new WarehouseShellError("invalid_scope", "Invalid device identifier");
    }
    const session = this.getSession(input.sessionId);
    if (!session) {
      throw new WarehouseShellError(
        "unknown_reference",
        `Count session ${input.sessionId} is not present in synchronized company data`,
      );
    }
    if (!isActiveCountSessionState(session.state)) {
      throw new WarehouseShellError(
        "closed_session",
        `Count session ${session.id} is closed (${session.state}); offline capture is blocked`,
      );
    }
    const product = this.#connection.all(
      'SELECT id FROM "_lumiere_warehouse_products" WHERE "_lumiere_scope" = ? AND id = ?',
      [this.#scopeKey, u64(input.productId)],
    )[0];
    if (!product) {
      throw new WarehouseShellError(
        "unknown_reference",
        `Product ${input.productId} is not present in synchronized reference data`,
      );
    }
    const location = this.#connection.all(
      'SELECT id FROM "_lumiere_warehouse_locations" WHERE "_lumiere_scope" = ? AND id = ?',
      [this.#scopeKey, u64(input.locationId)],
    )[0];
    if (!location) {
      throw new WarehouseShellError(
        "unknown_reference",
        `Location ${input.locationId} is not present in synchronized company locations`,
      );
    }

    const idempotencyKey = buildObservationIdempotencyKey({
      organizationId: this.scope.organizationId,
      companyId: this.scope.companyId,
      actorId: this.scope.actorId,
      sessionId: session.id,
      productId: u64(input.productId),
      locationId: u64(input.locationId),
      clientSequence: input.clientSequence,
    });
    const uomId = u64(input.uomId);
    const notes = input.notes === undefined ? null : stringValue(input.notes);

    return this.#connection.transaction(() => {
      this.#assertActive();
      const existing = this.#connection.all(
        'SELECT * FROM "_lumiere_warehouse_observations" WHERE "_lumiere_owner" = ? AND idempotency_key = ?',
        [this.#ownerKey, idempotencyKey],
      )[0];
      if (existing) {
        const mapped = mapObservationRow(existing);
        if (
          mapped.sessionId === session.id &&
          mapped.productId === u64(input.productId) &&
          mapped.locationId === u64(input.locationId) &&
          mapped.uomId === uomId &&
          mapped.qtyCounted === input.qtyCounted &&
          mapped.notes === notes
        ) {
          return mapped;
        }
        throw new WarehouseShellError(
          "idempotency_conflict",
          `Observation key ${idempotencyKey} already belongs to a different observation`,
        );
      }
      this.#connection.run(
        'INSERT INTO "_lumiere_warehouse_observations" ("_lumiere_owner", idempotency_key, organization_id, company_id, actor_id, device_id, session_id, product_id, location_id, uom_id, qty_counted, base_session_updated_at_micros, notes, status, receipt_intent_id, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          this.#ownerKey,
          idempotencyKey,
          this.scope.organizationId,
          this.scope.companyId,
          this.scope.actorId,
          input.deviceId,
          session.id,
          u64(input.productId),
          u64(input.locationId),
          uomId,
          input.qtyCounted,
          session.updated_at_micros,
          notes,
          "queued",
          null,
          null,
          nowIso,
          nowIso,
        ],
      );
      return {
        idempotencyKey,
        organizationId: this.scope.organizationId,
        companyId: this.scope.companyId!,
        actorId: this.scope.actorId,
        deviceId: input.deviceId,
        sessionId: session.id,
        productId: u64(input.productId),
        locationId: u64(input.locationId),
        uomId,
        qtyCounted: input.qtyCounted,
        baseSessionUpdatedAtMicros: session.updated_at_micros,
        notes,
        status: "queued",
        receiptIntentId: null,
        lastError: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });
  }

  listObservations(): QueuedWarehouseObservation[] {
    this.#assertActive();
    return this.#connection
      .all(
        'SELECT * FROM "_lumiere_warehouse_observations" WHERE "_lumiere_owner" = ? ORDER BY created_at ASC, idempotency_key ASC',
        [this.#ownerKey],
      )
      .map(mapObservationRow);
  }

  updateObservationOutcome(
    idempotencyKey: string,
    update: {
      readonly status: WarehouseObservationStatus;
      readonly receiptIntentId?: string | null;
      readonly lastError?: string | null;
      readonly updatedAt?: string;
    },
  ): QueuedWarehouseObservation {
    this.#assertActive();
    const updatedAt = update.updatedAt ?? new Date().toISOString();
    return this.#connection.transaction(() => {
      this.#assertActive();
      this.#connection.run(
        'UPDATE "_lumiere_warehouse_observations" SET status = ?, receipt_intent_id = COALESCE(?, receipt_intent_id), last_error = ?, updated_at = ? WHERE "_lumiere_owner" = ? AND idempotency_key = ?',
        [
          update.status,
          update.receiptIntentId ?? null,
          update.lastError ?? null,
          updatedAt,
          this.#ownerKey,
          idempotencyKey,
        ],
      );
      const row = this.#connection.all(
        'SELECT * FROM "_lumiere_warehouse_observations" WHERE "_lumiere_owner" = ? AND idempotency_key = ?',
        [this.#ownerKey, idempotencyKey],
      )[0];
      if (!row) {
        throw new WarehouseShellError(
          "unknown_reference",
          `Observation ${idempotencyKey} not found in current scope`,
        );
      }
      return mapObservationRow(row);
    });
  }

  /**
   * Clears replaceable reference cache and invalidates this handle while preserving
   * unsent observations in the separate owner-scoped durable table.
   */
  clearReferenceCache(): void {
    try {
      this.#connection.transaction(() => {
        const nextGeneration = u64((BigInt(this.#readGeneration()) + 1n).toString());
        this.#connection.run(
          'DELETE FROM "_lumiere_warehouse_categories" WHERE "_lumiere_scope" = ?',
          [this.#scopeKey],
        );
        this.#connection.run(
          'DELETE FROM "_lumiere_warehouse_products" WHERE "_lumiere_scope" = ?',
          [this.#scopeKey],
        );
        this.#connection.run(
          'DELETE FROM "_lumiere_warehouse_locations" WHERE "_lumiere_scope" = ?',
          [this.#scopeKey],
        );
        this.#connection.run(
          'DELETE FROM "_lumiere_warehouse_sessions" WHERE "_lumiere_scope" = ?',
          [this.#scopeKey],
        );
        this.#connection.run(
          'UPDATE "_lumiere_warehouse_shell_meta" SET captured_at = 0, generation = ? WHERE scope = ?',
          [nextGeneration, this.#scopeKey],
        );
      });
    } finally {
      this.#invalidated = true;
    }
  }
}

function mapObservationRow(row: Record<string, string | number | null>): QueuedWarehouseObservation {
  const status = row.status;
  if (
    status !== "queued" &&
    status !== "synced" &&
    status !== "conflict" &&
    status !== "failed"
  ) {
    throw new WarehouseShellError(
      "invalid_snapshot",
      `Corrupted observation status: ${String(status)}`,
    );
  }
  return {
    idempotencyKey: stringValue(row.idempotency_key),
    organizationId: u64(row.organization_id),
    companyId: u64(row.company_id),
    actorId: stringValue(row.actor_id),
    deviceId: stringValue(row.device_id),
    sessionId: u64(row.session_id),
    productId: u64(row.product_id),
    locationId: u64(row.location_id),
    uomId: u64(row.uom_id),
    qtyCounted: Number(row.qty_counted),
    baseSessionUpdatedAtMicros: u64(row.base_session_updated_at_micros),
    notes: row.notes === null ? null : stringValue(row.notes),
    status,
    receiptIntentId:
      row.receipt_intent_id === null ? null : u64(row.receipt_intent_id),
    lastError: row.last_error === null ? null : stringValue(row.last_error),
    createdAt: stringValue(row.created_at),
    updatedAt: stringValue(row.updated_at),
  };
}
