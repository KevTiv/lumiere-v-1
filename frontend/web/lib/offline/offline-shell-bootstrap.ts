/**
 * OFF-01 Offline Shell Bootstrap & Warehouse Count Sync Controller.
 *
 * Cold-starts previously synchronized company data (products, locations,
 * categories, active count sessions) using a cryptographically verified
 * build-pinned offline grant, preserves durable warehouse count observations
 * across restarts, enforces fail-closed guards (expired lease, logout,
 * company switch, closed count session), and guarantees exactly-once delivery
 * to the right company via receipt verification on reconnect.
 */

import {
  checkedSignedGrant,
  verifyOfflineGrant,
  type OfflineGrantClaims,
  type OfflineGrantTrust,
  type SignedOfflineGrant,
} from "../../../packages/offline/src/offline-grant";
import type { ProjectionScope } from "../../../packages/offline/src/contracts";
import type { SqliteConnection } from "../../../packages/offline/src/sqlite";
import {
  WAREHOUSE_SHELL_RESOURCE,
  WAREHOUSE_SHELL_SCHEMA_HASH,
  WarehouseShellStore,
  isActiveCountSessionState,
  type OfflineCategoryRef,
  type OfflineCountSessionRef,
  type OfflineLocationRef,
  type OfflineProductRef,
  type QueuedWarehouseObservation,
  type WarehouseCountObservationInput,
  type WarehouseShellSnapshot,
} from "../../../packages/offline/src/warehouse-shell";
import { assertOperationAllowed } from "./offline-capability-manifest";

export const WAREHOUSE_SHELL_GRANT_KEY = "lumiere:offline-warehouse-shell-grant-v1";
export const WAREHOUSE_SHELL_REVOCATION_KEY = "lumiere:offline-revocation";
export const WAREHOUSE_SHELL_ACTIVE_COMPANY_KEY = "lumiere:active-company";

export type OfflineShellBlockReason =
  | "missing_trust"
  | "missing_grant"
  | "invalid_grant"
  | "expired_grant"
  | "clock_rollback"
  | "logged_out"
  | "company_switched"
  | "no_synced_snapshot"
  | "closed_session";

export class OfflineShellAdmissionError extends Error {
  readonly reason: OfflineShellBlockReason;

  constructor(reason: OfflineShellBlockReason, message: string) {
    super(message);
    this.name = "OfflineShellAdmissionError";
    this.reason = reason;
  }
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredWarehouseGrant {
  readonly grant: SignedOfflineGrant;
  readonly lastSeenAt: number;
  readonly revocationMarker: string | null;
  readonly companyId: string;
}

export interface WarehouseReferenceData {
  readonly scope: Readonly<ProjectionScope>;
  readonly categories: readonly OfflineCategoryRef[];
  readonly products: readonly OfflineProductRef[];
  readonly locations: readonly OfflineLocationRef[];
  readonly activeSessions: readonly OfflineCountSessionRef[];
  readonly lastCapturedAt: number;
}

export interface WarehouseServerReceipt {
  readonly intentId: string;
  readonly organizationId: string;
  readonly companyId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly idempotencyKey: string;
  readonly sessionId: string;
  readonly productId: string;
  readonly locationId: string;
  readonly qtyCounted: number;
  readonly status: "applied" | "pending" | "failed";
  readonly lastError?: string | null;
}

export interface WarehouseReconnectTransport {
  /** Authoritative check of live session/company before any read or write. */
  isScopeCurrent(scope: ProjectionScope): boolean;
  /** Returns current server count session state (e.g. "in_progress", "closed", "posted"). */
  getSessionState(companyId: string, sessionId: string): Promise<string | null>;
  /** Scoped receipt lookup by (companyId, actorId, deviceId, idempotencyKey). */
  lookupReceipt(params: {
    readonly organizationId: string;
    readonly companyId: string;
    readonly actorId: string;
    readonly deviceId: string;
    readonly idempotencyKey: string;
  }): Promise<WarehouseServerReceipt | null>;
  /** Submits the observation to the server. May lose the HTTP response after server commit. */
  submitObservation(
    observation: QueuedWarehouseObservation,
  ): Promise<WarehouseServerReceipt>;
}

export interface ObservationSyncSummary {
  readonly synced: readonly QueuedWarehouseObservation[];
  readonly recoveredByReceipt: readonly QueuedWarehouseObservation[];
  readonly blocked: readonly QueuedWarehouseObservation[];
  readonly unchanged: readonly QueuedWarehouseObservation[];
}

function parseStoredGrant(raw: string | null): StoredWarehouseGrant | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !("grant" in parsed) ||
      !("lastSeenAt" in parsed) ||
      !("revocationMarker" in parsed) ||
      !("companyId" in parsed)
    ) {
      return null;
    }
    const candidate = parsed as {
      grant: unknown;
      lastSeenAt: unknown;
      revocationMarker: unknown;
      companyId: unknown;
    };
    if (
      typeof candidate.lastSeenAt !== "number" ||
      !Number.isSafeInteger(candidate.lastSeenAt) ||
      candidate.lastSeenAt < 0 ||
      (candidate.revocationMarker !== null &&
        typeof candidate.revocationMarker !== "string") ||
      typeof candidate.companyId !== "string"
    ) {
      return null;
    }
    return {
      grant: checkedSignedGrant(candidate.grant),
      lastSeenAt: candidate.lastSeenAt,
      revocationMarker: candidate.revocationMarker,
      companyId: candidate.companyId,
    };
  } catch {
    return null;
  }
}

function receiptMatchesObservation(
  receipt: WarehouseServerReceipt,
  observation: QueuedWarehouseObservation,
): boolean {
  return (
    receipt.organizationId === observation.organizationId &&
    receipt.companyId === observation.companyId &&
    receipt.actorId === observation.actorId &&
    receipt.deviceId === observation.deviceId &&
    receipt.idempotencyKey === observation.idempotencyKey &&
    receipt.sessionId === observation.sessionId &&
    receipt.productId === observation.productId &&
    receipt.locationId === observation.locationId &&
    receipt.qtyCounted === observation.qtyCounted
  );
}

/**
 * Active cold-start handle bound to one verified company grant and durable SQLite store.
 * Every read, capture, or sync re-verifies lease freshness, logout, and company scope.
 */
export class ColdStartWarehouseHandle {
  readonly claims: Readonly<OfflineGrantClaims>;
  readonly #store: WarehouseShellStore;
  readonly #verifyActive: () => void;
  readonly #serializedGrant: string;
  #revoked = false;

  constructor(
    claims: Readonly<OfflineGrantClaims>,
    store: WarehouseShellStore,
    serializedGrant: string,
    verifyActive: () => void,
  ) {
    this.claims = claims;
    this.#store = store;
    this.#serializedGrant = serializedGrant;
    this.#verifyActive = verifyActive;
  }

  invalidate(): void {
    this.#revoked = true;
  }

  get grantDigest(): string {
    return this.#serializedGrant;
  }

  #guard(): void {
    if (this.#revoked) {
      throw new OfflineShellAdmissionError(
        "logged_out",
        "Offline warehouse handle was invalidated; reconnect to verify access",
      );
    }
    this.#verifyActive();
  }

  readReferenceData(): WarehouseReferenceData {
    this.#guard();
    assertOperationAllowed(
      "inventory.warehouse_counts",
      "list_products",
      "offline",
    );
    const lastCapturedAt = this.#store.lastCapturedAt();
    if (lastCapturedAt === null) {
      throw new OfflineShellAdmissionError(
        "no_synced_snapshot",
        "No synchronized warehouse reference data exists for this company",
      );
    }
    return {
      scope: this.claims.scope,
      categories: this.#store.listCategories(),
      products: this.#store.listProducts(),
      locations: this.#store.listLocations(),
      activeSessions: this.#store.listActiveSessions(),
      lastCapturedAt,
    };
  }

  recordCountObservation(
    input: WarehouseCountObservationInput,
    nowIso?: string,
  ): QueuedWarehouseObservation {
    this.#guard();
    assertOperationAllowed(
      "inventory.warehouse_counts",
      "record_count_observation",
      "offline",
    );
    const session = this.#store.getSession(input.sessionId);
    if (!session || !isActiveCountSessionState(session.state)) {
      throw new OfflineShellAdmissionError(
        "closed_session",
        `Count session ${input.sessionId} is closed or unavailable; cannot record offline observation`,
      );
    }
    return this.#store.recordObservation(input, nowIso);
  }

  listQueuedObservations(): QueuedWarehouseObservation[] {
    this.#guard();
    assertOperationAllowed(
      "inventory.warehouse_counts",
      "inspect_queued_observations",
      "offline",
    );
    return this.#store.listObservations();
  }

  markSessionClosedLocally(
    sessionId: string,
    closedState: "validated" | "posted" | "cancelled" | "closed" = "closed",
  ): void {
    this.#guard();
    this.#store.markSessionClosed(sessionId, closedState);
  }

  /**
   * Reconnect and synchronize queued observations with receipt-first verification.
   * Reconnecting twice or retrying after a committed/lost-response submit delivers
   * exactly one observation to the authorized company.
   */
  async syncQueuedObservations(
    transport: WarehouseReconnectTransport,
  ): Promise<ObservationSyncSummary> {
    this.#guard();
    if (!transport.isScopeCurrent(this.claims.scope)) {
      throw new OfflineShellAdmissionError(
        "company_switched",
        "Active company or user session no longer matches queued observations",
      );
    }

    const synced: QueuedWarehouseObservation[] = [];
    const recoveredByReceipt: QueuedWarehouseObservation[] = [];
    const blocked: QueuedWarehouseObservation[] = [];
    const unchanged: QueuedWarehouseObservation[] = [];

    const observations = this.#store.listObservations();
    for (const observation of observations) {
      this.#guard();
      if (!transport.isScopeCurrent(this.claims.scope)) {
        throw new OfflineShellAdmissionError(
          "company_switched",
          "Active company or user session changed during sync",
        );
      }
      if (observation.status === "synced") {
        unchanged.push(observation);
        continue;
      }
      if (observation.status === "conflict" || observation.status === "failed") {
        blocked.push(observation);
        continue;
      }

      // 1. Receipt-first lookup: if already committed on server, recover without duplicating.
      const existingReceipt = await transport.lookupReceipt({
        organizationId: observation.organizationId,
        companyId: observation.companyId,
        actorId: observation.actorId,
        deviceId: observation.deviceId,
        idempotencyKey: observation.idempotencyKey,
      });

      if (existingReceipt) {
        if (!receiptMatchesObservation(existingReceipt, observation)) {
          const conflicted = this.#store.updateObservationOutcome(
            observation.idempotencyKey,
            {
              status: "conflict",
              receiptIntentId: existingReceipt.intentId,
              lastError:
                "Server receipt does not match local observation payload or company scope",
            },
          );
          blocked.push(conflicted);
          continue;
        }
        if (existingReceipt.status === "applied") {
          const recovered = this.#store.updateObservationOutcome(
            observation.idempotencyKey,
            {
              status: "synced",
              receiptIntentId: existingReceipt.intentId,
              lastError: null,
            },
          );
          recoveredByReceipt.push(recovered);
          continue;
        }
        if (existingReceipt.status === "failed") {
          const failed = this.#store.updateObservationOutcome(
            observation.idempotencyKey,
            {
              status: "failed",
              receiptIntentId: existingReceipt.intentId,
              lastError: existingReceipt.lastError ?? "Observation failed on server",
            },
          );
          blocked.push(failed);
          continue;
        }
      }

      // 2. Verify live session is still open before submitting a new observation.
      const liveState = await transport.getSessionState(
        observation.companyId,
        observation.sessionId,
      );
      if (!liveState || !isActiveCountSessionState(liveState)) {
        this.#store.markSessionClosed(observation.sessionId, "closed");
        const closedConflict = this.#store.updateObservationOutcome(
          observation.idempotencyKey,
          {
            status: "conflict",
            lastError: `Count session ${observation.sessionId} is closed (${liveState ?? "missing"})`,
          },
        );
        blocked.push(closedConflict);
        continue;
      }

      // 3. Submit once, then confirm via receipt if the HTTP response was lost.
      let receipt: WarehouseServerReceipt | null = null;
      try {
        receipt = await transport.submitObservation(observation);
      } catch {
        receipt = await transport.lookupReceipt({
          organizationId: observation.organizationId,
          companyId: observation.companyId,
          actorId: observation.actorId,
          deviceId: observation.deviceId,
          idempotencyKey: observation.idempotencyKey,
        });
      }

      if (!receipt) {
        // Leave queued with the same deterministic idempotency key for safe retry.
        unchanged.push(observation);
        continue;
      }
      if (!receiptMatchesObservation(receipt, observation)) {
        const conflicted = this.#store.updateObservationOutcome(
          observation.idempotencyKey,
          {
            status: "conflict",
            receiptIntentId: receipt.intentId,
            lastError: "Returned receipt does not match submitted observation",
          },
        );
        blocked.push(conflicted);
        continue;
      }
      const committed = this.#store.updateObservationOutcome(
        observation.idempotencyKey,
        {
          status: receipt.status === "applied" ? "synced" : "failed",
          receiptIntentId: receipt.intentId,
          lastError: receipt.status === "applied" ? null : (receipt.lastError ?? "Server rejected observation"),
        },
      );
      if (committed.status === "synced") {
        synced.push(committed);
      } else {
        blocked.push(committed);
      }
    }

    return { synced, recoveredByReceipt, blocked, unchanged };
  }
}

export interface OfflineShellBootstrapOptions {
  readonly trust: OfflineGrantTrust | null;
  readonly audience: string;
  readonly storage: KeyValueStorage;
  readonly connection: SqliteConnection;
  readonly nowSeconds?: () => number;
}

/**
 * Coordinates online preparation (saving synchronized warehouse snapshot + signed grant)
 * and fail-closed offline cold-start admission across restarts.
 */
export class OfflineShellBootstrap {
  readonly #trust: OfflineGrantTrust | null;
  readonly #audience: string;
  readonly #storage: KeyValueStorage;
  readonly #connection: SqliteConnection;
  readonly #nowSeconds: () => number;
  readonly #activeHandles = new Set<ColdStartWarehouseHandle>();

  constructor(options: OfflineShellBootstrapOptions) {
    this.#trust = options.trust;
    this.#audience = options.audience;
    this.#storage = options.storage;
    this.#connection = options.connection;
    this.#nowSeconds =
      options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  /**
   * Online preparation step: verifies and stores the signed warehouse-shell grant
   * alongside the synchronized company snapshot in durable SQLite storage.
   */
  async prepareOnline(params: {
    readonly signedGrant: unknown;
    readonly snapshot: WarehouseShellSnapshot;
    readonly capturedAtMs?: number;
  }): Promise<Readonly<OfflineGrantClaims>> {
    if (!this.#trust) {
      throw new OfflineShellAdmissionError(
        "missing_trust",
        "Offline grant trust is not configured",
      );
    }
    const now = this.#nowSeconds();
    let claims: Readonly<OfflineGrantClaims>;
    try {
      claims = await verifyOfflineGrant(params.signedGrant, this.#trust, {
        audience: this.#audience,
        now,
        scope: params.snapshot.scope,
        resource: WAREHOUSE_SHELL_RESOURCE,
        schemaHash: WAREHOUSE_SHELL_SCHEMA_HASH,
      });
    } catch {
      throw new OfflineShellAdmissionError(
        "invalid_grant",
        "Signed warehouse offline grant failed verification",
      );
    }
    if (claims.scope.companyId === null) {
      throw new OfflineShellAdmissionError(
        "invalid_grant",
        "Warehouse offline grant must be scoped to a single company",
      );
    }
    const store = new WarehouseShellStore(this.#connection, claims.scope);
    store.saveSnapshot(params.snapshot, params.capturedAtMs ?? now * 1000);

    const record: StoredWarehouseGrant = {
      grant: checkedSignedGrant(params.signedGrant),
      lastSeenAt: now,
      revocationMarker: this.#storage.getItem(WAREHOUSE_SHELL_REVOCATION_KEY),
      companyId: claims.scope.companyId,
    };
    this.#storage.setItem(WAREHOUSE_SHELL_GRANT_KEY, JSON.stringify(record));
    this.#storage.setItem(
      WAREHOUSE_SHELL_ACTIVE_COMPANY_KEY,
      claims.scope.companyId,
    );
    return claims;
  }

  /**
   * Cold-start offline for a previously synchronized company scope.
   * Fails closed on missing/invalid/expired grant, clock rollback, logout,
   * company switch, or missing synchronized snapshot.
   */
  async openOffline(requestedCompanyId: string): Promise<ColdStartWarehouseHandle> {
    if (!this.#trust) {
      throw new OfflineShellAdmissionError(
        "missing_trust",
        "Offline cold-start is disabled because trust pins are absent",
      );
    }
    const stored = parseStoredGrant(
      this.#storage.getItem(WAREHOUSE_SHELL_GRANT_KEY),
    );
    if (!stored) {
      throw new OfflineShellAdmissionError(
        "missing_grant",
        "No valid offline grant found; reconnect to sign in",
      );
    }
    const currentMarker = this.#storage.getItem(WAREHOUSE_SHELL_REVOCATION_KEY);
    if (stored.revocationMarker !== currentMarker) {
      throw new OfflineShellAdmissionError(
        "logged_out",
        "Session was logged out or revoked; reconnect to verify access",
      );
    }
    const activeCompany = this.#storage.getItem(
      WAREHOUSE_SHELL_ACTIVE_COMPANY_KEY,
    );
    if (
      activeCompany !== requestedCompanyId ||
      stored.companyId !== requestedCompanyId
    ) {
      throw new OfflineShellAdmissionError(
        "company_switched",
        `Offline grant is not valid for company ${requestedCompanyId}`,
      );
    }

    const now = this.#nowSeconds();
    if (now < stored.lastSeenAt) {
      throw new OfflineShellAdmissionError(
        "clock_rollback",
        "Device clock rolled back relative to last verified timestamp",
      );
    }

    let claims: Readonly<OfflineGrantClaims>;
    try {
      claims = await verifyOfflineGrant(stored.grant, this.#trust, {
        audience: this.#audience,
        now,
        companyId: requestedCompanyId,
        resource: WAREHOUSE_SHELL_RESOURCE,
        schemaHash: WAREHOUSE_SHELL_SCHEMA_HASH,
      });
    } catch {
      // Distinguish expiry cleanly when the signature was otherwise stored.
      const expired = this.#isGrantPayloadExpired(stored.grant, now);
      throw new OfflineShellAdmissionError(
        expired ? "expired_grant" : "invalid_grant",
        expired
          ? "Offline access grant expired; reconnect to renew"
          : "Offline access grant is invalid for this company or deployment",
      );
    }

    const store = new WarehouseShellStore(this.#connection, claims.scope);
    if (!store.hasSynchronizedSnapshot()) {
      throw new OfflineShellAdmissionError(
        "no_synced_snapshot",
        "Company has no previously synchronized warehouse snapshot",
      );
    }

    const serializedGrant = JSON.stringify(stored.grant);
    this.#storage.setItem(
      WAREHOUSE_SHELL_GRANT_KEY,
      JSON.stringify({ ...stored, lastSeenAt: now } satisfies StoredWarehouseGrant),
    );

    const handle = new ColdStartWarehouseHandle(
      claims,
      store,
      serializedGrant,
      () => this.#requireHandleCurrent(claims, serializedGrant, requestedCompanyId),
    );
    this.#activeHandles.add(handle);
    return handle;
  }

  #isGrantPayloadExpired(grant: SignedOfflineGrant, now: number): boolean {
    try {
      const padded = grant.payload.replace(/-/g, "+").replace(/_/g, "/");
      const jsonText = atob(padded);
      const parsed: unknown = JSON.parse(jsonText);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        "expiresAt" in parsed &&
        typeof (parsed as { expiresAt: unknown }).expiresAt === "number"
      ) {
        return now >= (parsed as { expiresAt: number }).expiresAt;
      }
      return false;
    } catch {
      return false;
    }
  }

  #requireHandleCurrent(
    claims: Readonly<OfflineGrantClaims>,
    serializedGrant: string,
    requestedCompanyId: string,
  ): void {
    const stored = parseStoredGrant(
      this.#storage.getItem(WAREHOUSE_SHELL_GRANT_KEY),
    );
    if (!stored) {
      throw new OfflineShellAdmissionError(
        "logged_out",
        "Offline access was cleared; reconnect to verify access",
      );
    }
    if (
      stored.revocationMarker !==
      this.#storage.getItem(WAREHOUSE_SHELL_REVOCATION_KEY)
    ) {
      throw new OfflineShellAdmissionError(
        "logged_out",
        "Session was revoked; reconnect to verify access",
      );
    }
    if (
      this.#storage.getItem(WAREHOUSE_SHELL_ACTIVE_COMPANY_KEY) !==
        requestedCompanyId ||
      stored.companyId !== requestedCompanyId
    ) {
      throw new OfflineShellAdmissionError(
        "company_switched",
        "Company changed; offline access to previous company is blocked",
      );
    }
    if (JSON.stringify(stored.grant) !== serializedGrant) {
      throw new OfflineShellAdmissionError(
        "invalid_grant",
        "Offline grant was replaced; re-open with current scope",
      );
    }
    const now = this.#nowSeconds();
    if (now < stored.lastSeenAt) {
      throw new OfflineShellAdmissionError(
        "clock_rollback",
        "Observed clock rollback; reconnect to verify access",
      );
    }
    if (now < claims.issuedAt || now >= claims.expiresAt) {
      throw new OfflineShellAdmissionError(
        "expired_grant",
        "Offline access grant expired; reconnect to renew",
      );
    }
    this.#storage.setItem(
      WAREHOUSE_SHELL_GRANT_KEY,
      JSON.stringify({ ...stored, lastSeenAt: now } satisfies StoredWarehouseGrant),
    );
  }

  /**
   * Logout revokes all active offline handles, writes a new revocation marker,
   * and removes the cached offline grant.
   */
  logout(revocationToken = `logout-${Date.now()}-${Math.random().toString(36).slice(2)}`): void {
    this.#storage.removeItem(WAREHOUSE_SHELL_GRANT_KEY);
    this.#storage.setItem(WAREHOUSE_SHELL_REVOCATION_KEY, revocationToken);
    for (const handle of this.#activeHandles) {
      handle.invalidate();
    }
    this.#activeHandles.clear();
  }

  /**
   * Switching companies revokes the previous company's cached grant and active handles
   * immediately so zero cross-company reads or writes can occur.
   */
  switchCompany(
    nextCompanyId: string,
    revocationToken = `switch-${nextCompanyId}-${Date.now()}`,
  ): void {
    this.#storage.removeItem(WAREHOUSE_SHELL_GRANT_KEY);
    this.#storage.setItem(WAREHOUSE_SHELL_ACTIVE_COMPANY_KEY, nextCompanyId);
    this.#storage.setItem(WAREHOUSE_SHELL_REVOCATION_KEY, revocationToken);
    for (const handle of this.#activeHandles) {
      handle.invalidate();
    }
    this.#activeHandles.clear();
  }
}
