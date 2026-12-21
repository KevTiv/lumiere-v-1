/**
 * OFF-02 Resumable Multi-Tab Offline Draft Queue.
 *
 * Supports durable resumable drafts for:
 *  - Expenses (`expense`)
 *  - Timesheets (`timesheet`)
 *  - Sales orders (`sale_order`)
 *
 * Guarantees:
 *  - Multi-tab shared durable persistence with atomic claim leases (preventing double-submit).
 *  - Optimistic revision tracking (`baseRevision`) detecting online source edits without
 *    silently overwriting local drafts (surfaces explicit conflict with preserved local draft).
 *  - Deterministic receipt keys + payload digest verification so lost HTTP responses after
 *    server accept recover cleanly by receipt with zero duplicates.
 *  - Per-screen capability enforcement blocking online-only actions (financial posting,
 *    approvals, stock transfers) while offline.
 */

import {
  assertOperationAllowed,
  type ConnectivityState,
} from "./offline-capability-manifest";

export type ResumableDraftKind = "expense" | "timesheet" | "sale_order";

export interface DraftScope {
  readonly organizationId: string;
  readonly companyId: string;
  readonly actorId: string;
  readonly deviceId: string;
}

export interface ExpenseDraftPayload {
  readonly kind: "expense";
  readonly employeeId: string;
  readonly description: string;
  readonly amount: number;
  readonly currencyId: string;
  readonly expenseDate: string;
  readonly categoryCode: string;
  readonly receiptRef?: string;
}

export interface TimesheetDraftPayload {
  readonly kind: "timesheet";
  readonly projectId: string;
  readonly taskId: string;
  readonly employeeId: string;
  readonly workDate: string;
  readonly hours: number;
  readonly description: string;
  readonly billable: boolean;
}

export interface SaleOrderDraftLine {
  readonly productId: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly uomId: string;
}

export interface SaleOrderDraftPayload {
  readonly kind: "sale_order";
  readonly customerId: string;
  readonly warehouseId: string;
  readonly currencyId: string;
  readonly notes?: string;
  readonly lines: readonly SaleOrderDraftLine[];
}

export type ResumableDraftPayload =
  | ExpenseDraftPayload
  | TimesheetDraftPayload
  | SaleOrderDraftPayload;

export type ResumableDraftStatus =
  | "draft"
  | "submitting"
  | "synced"
  | "conflict"
  | "unknown_receipt"
  | "failed";

export interface DraftTabClaim {
  readonly tabId: string;
  readonly claimToken: string;
  readonly expiresAtMs: number;
}

export interface DraftConflictInfo {
  readonly serverRevision: string;
  readonly serverSnapshot?: ResumableDraftPayload;
  readonly reason: string;
  readonly detectedAt: string;
}

export interface DraftReceiptInfo {
  readonly recordId: string;
  readonly serverRevision: string;
  readonly receiptKey: string;
  readonly acceptedAt: string;
  readonly recoveredFromLostResponse: boolean;
}

export interface ResumableDraftRecord {
  readonly draftId: string;
  readonly kind: ResumableDraftKind;
  readonly screenId: string;
  readonly scope: DraftScope;
  readonly sourceRecordId: string | null;
  readonly baseRevision: string;
  readonly localRevision: number;
  readonly receiptKey: string;
  readonly payloadHash: string;
  readonly payload: ResumableDraftPayload;
  readonly status: ResumableDraftStatus;
  readonly claim: DraftTabClaim | null;
  readonly conflict: DraftConflictInfo | null;
  readonly receipt: DraftReceiptInfo | null;
  readonly lastError: string | null;
  readonly updatedByTabId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ServerDraftReceipt {
  readonly organizationId: string;
  readonly companyId: string;
  readonly actorId: string;
  readonly receiptKey: string;
  readonly payloadHash: string;
  readonly recordId: string;
  readonly serverRevision: string;
  readonly acceptedAt: string;
}

export interface ServerSourceVersion {
  readonly recordId: string;
  readonly serverRevision: string;
  readonly snapshot?: ResumableDraftPayload;
}

export type DraftSubmitResponse =
  | {
      readonly status: "accepted";
      readonly recordId: string;
      readonly serverRevision: string;
      readonly receiptKey: string;
      readonly acceptedAt: string;
    }
  | {
      readonly status: "conflict";
      readonly serverRevision: string;
      readonly serverSnapshot?: ResumableDraftPayload;
      readonly reason: string;
    }
  | {
      readonly status: "failed";
      readonly reason: string;
    };

export interface ResumableDraftTransport {
  isScopeCurrent(scope: DraftScope): boolean;
  lookupReceipt(params: {
    readonly scope: DraftScope;
    readonly receiptKey: string;
  }): Promise<ServerDraftReceipt | null>;
  fetchSourceVersion(params: {
    readonly scope: DraftScope;
    readonly kind: ResumableDraftKind;
    readonly sourceRecordId: string;
  }): Promise<ServerSourceVersion | null>;
  submitDraft(draft: ResumableDraftRecord): Promise<DraftSubmitResponse>;
}

/**
 * Shared durable storage contract usable across multiple tabs (IndexedDB / OPFS /
 * localStorage / in-memory test harness) with synchronous atomic transactions.
 */
export interface DraftStorageAdapter {
  transaction<T>(
    work: (records: Map<string, ResumableDraftRecord>) => T,
  ): T;
}

/**
 * Shared durable storage implementation backed by serialized JSON state so two
 * independent tab instances see each other's commits and atomic claim leases.
 */
export class SharedDraftStorage implements DraftStorageAdapter {
  #serialized: string;

  constructor(initialJson = "[]") {
    this.#serialized = initialJson;
  }

  exportSnapshot(): string {
    return this.#serialized;
  }

  transaction<T>(
    work: (records: Map<string, ResumableDraftRecord>) => T,
  ): T {
    const entries: readonly [string, ResumableDraftRecord][] = JSON.parse(
      this.#serialized,
    ) as [string, ResumableDraftRecord][];
    const map = new Map<string, ResumableDraftRecord>(entries);
    const result = work(map);
    this.#serialized = JSON.stringify([...map.entries()]);
    return result;
  }
}

export function screenIdForDraftKind(kind: ResumableDraftKind): string {
  switch (kind) {
    case "expense":
      return "expenses.drafts";
    case "timesheet":
      return "projects.timesheets";
    case "sale_order":
      return "sales.orders";
  }
}

function captureOperationForDraftKind(
  kind: ResumableDraftKind,
  isUpdate: boolean,
): string {
  switch (kind) {
    case "expense":
      return isUpdate ? "update_expense_draft" : "create_expense_draft";
    case "timesheet":
      return isUpdate ? "update_timesheet_draft" : "create_timesheet_draft";
    case "sale_order":
      return isUpdate ? "update_sale_order_draft" : "create_sale_order_draft";
  }
}

function storageKey(scope: DraftScope, draftId: string): string {
  return JSON.stringify([
    scope.organizationId,
    scope.companyId,
    scope.actorId,
    draftId,
  ]);
}

function sameScope(a: DraftScope, b: DraftScope): boolean {
  return (
    a.organizationId === b.organizationId &&
    a.companyId === b.companyId &&
    a.actorId === b.actorId
  );
}

/**
 * Deterministic canonical receipt key bound to scope, draft identity, and local revision.
 * Retrying a lost HTTP response reuses the exact same receipt key.
 */
export function buildDraftReceiptKey(params: {
  readonly kind: ResumableDraftKind;
  readonly scope: DraftScope;
  readonly draftId: string;
  readonly localRevision: number;
}): string {
  const actorTag = params.scope.actorId
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 16);
  const safeDraftId = params.draftId.replace(/[^A-Za-z0-9._-]/g, "");
  if (!actorTag || !safeDraftId) {
    throw new Error("Invalid actor or draft identifier");
  }
  return `draft:${params.kind}:${params.scope.organizationId}:${params.scope.companyId}:${actorTag}:${safeDraftId}:r${params.localRevision}`;
}

/**
 * Deterministic FNV-1a 64-bit canonical payload fingerprint (sync, zero external deps)
 * so receipt verification detects payload drift under the same receipt key.
 */
export function computeDraftPayloadHash(payload: ResumableDraftPayload): string {
  const canonical = canonicalJson(payload);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(canonical);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as { [key: string]: unknown };
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

function validateDraftPayload(payload: ResumableDraftPayload): void {
  switch (payload.kind) {
    case "expense":
      if (
        !payload.description.trim() ||
        !Number.isFinite(payload.amount) ||
        payload.amount <= 0
      ) {
        throw new Error("Expense draft requires a description and positive amount");
      }
      return;
    case "timesheet":
      if (
        !payload.description.trim() ||
        !Number.isFinite(payload.hours) ||
        payload.hours <= 0 ||
        payload.hours > 24
      ) {
        throw new Error(
          "Timesheet draft requires a description and hours between 0 and 24",
        );
      }
      return;
    case "sale_order":
      if (!payload.customerId || payload.lines.length === 0) {
        throw new Error(
          "Sales order draft requires a customer and at least one order line",
        );
      }
      for (const line of payload.lines) {
        if (
          !Number.isFinite(line.quantity) ||
          line.quantity <= 0 ||
          !Number.isFinite(line.unitPrice) ||
          line.unitPrice < 0
        ) {
          throw new Error(
            "Sales order line requires positive quantity and non-negative unit price",
          );
        }
      }
      return;
  }
}

export interface SaveDraftInput {
  readonly draftId: string;
  readonly sourceRecordId?: string | null;
  readonly baseRevision?: string;
  readonly payload: ResumableDraftPayload;
  readonly connectivity: ConnectivityState;
}

export interface SyncDraftBatchResult {
  readonly synced: readonly ResumableDraftRecord[];
  readonly recoveredByReceipt: readonly ResumableDraftRecord[];
  readonly conflicts: readonly ResumableDraftRecord[];
  readonly unknownReceipts: readonly ResumableDraftRecord[];
  readonly skippedClaimedByOtherTab: readonly ResumableDraftRecord[];
  readonly failed: readonly ResumableDraftRecord[];
}

export interface ResumableDraftQueueOptions {
  readonly scope: DraftScope;
  readonly tabId: string;
  readonly storage: DraftStorageAdapter;
  readonly nowMs?: () => number;
  readonly claimTtlMs?: number;
}

/**
 * Multi-tab durable queue for resumable expense, timesheet, and sales drafts.
 * Each browser tab creates an instance with its own `tabId` sharing the same
 * `DraftStorageAdapter`.
 */
export class ResumableDraftQueue {
  readonly scope: DraftScope;
  readonly tabId: string;
  readonly #storage: DraftStorageAdapter;
  readonly #nowMs: () => number;
  readonly #claimTtlMs: number;

  constructor(options: ResumableDraftQueueOptions) {
    this.scope = options.scope;
    this.tabId = options.tabId;
    this.#storage = options.storage;
    this.#nowMs = options.nowMs ?? (() => Date.now());
    this.#claimTtlMs = options.claimTtlMs ?? 60_000;
  }

  /**
   * Enforces per-screen capability policy for protected actions such as
   * financial posting, approvals, and stock transfers.
   */
  assertScreenOperationAllowed(
    screenId: string,
    operation: string,
    connectivity: ConnectivityState,
  ): void {
    assertOperationAllowed(screenId, operation, connectivity);
  }

  /**
   * Creates or updates a durable offline draft in shared cross-tab storage.
   */
  saveDraft(input: SaveDraftInput): ResumableDraftRecord {
    validateDraftPayload(input.payload);
    const screenId = screenIdForDraftKind(input.payload.kind);
    const key = storageKey(this.scope, input.draftId);
    const nowIso = new Date(this.#nowMs()).toISOString();

    return this.#storage.transaction((records) => {
      const existing = records.get(key);
      const isUpdate = existing !== undefined;
      assertOperationAllowed(
        screenId,
        captureOperationForDraftKind(input.payload.kind, isUpdate),
        input.connectivity,
      );
      if (existing && existing.kind !== input.payload.kind) {
        throw new Error(
          `Draft ${input.draftId} already exists with kind ${existing.kind}`,
        );
      }
      if (existing && existing.status === "submitting" && existing.claim && existing.claim.expiresAtMs > this.#nowMs()) {
        throw new Error(
          `Draft ${input.draftId} is currently being synchronized by tab ${existing.claim.tabId}`,
        );
      }
      const localRevision = existing ? existing.localRevision + 1 : 1;
      const sourceRecordId =
        input.sourceRecordId !== undefined
          ? input.sourceRecordId
          : (existing?.sourceRecordId ?? null);
      const baseRevision =
        input.baseRevision ?? existing?.baseRevision ?? "0";
      const receiptKey = buildDraftReceiptKey({
        kind: input.payload.kind,
        scope: this.scope,
        draftId: input.draftId,
        localRevision,
      });
      const record: ResumableDraftRecord = {
        draftId: input.draftId,
        kind: input.payload.kind,
        screenId,
        scope: this.scope,
        sourceRecordId,
        baseRevision,
        localRevision,
        receiptKey,
        payloadHash: computeDraftPayloadHash(input.payload),
        payload: input.payload,
        status: "draft",
        claim: null,
        conflict: null,
        receipt: existing?.receipt ?? null,
        lastError: null,
        updatedByTabId: this.tabId,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      records.set(key, record);
      return record;
    });
  }

  getDraft(draftId: string): ResumableDraftRecord | null {
    const key = storageKey(this.scope, draftId);
    return this.#storage.transaction((records) => records.get(key) ?? null);
  }

  listDrafts(kind?: ResumableDraftKind): ResumableDraftRecord[] {
    return this.#storage.transaction((records) => {
      const result: ResumableDraftRecord[] = [];
      for (const record of records.values()) {
        if (!sameScope(record.scope, this.scope)) continue;
        if (kind && record.kind !== kind) continue;
        result.push(record);
      }
      return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
  }

  /**
   * Explicitly resolve a surfaced conflict:
   * - `rebase_to_server_revision`: keeps local edits, updates `baseRevision`,
   *   and prepares a fresh deterministic receipt key for intentional re-submission.
   * - `discard_local`: explicitly removes the local draft.
   */
  resolveConflict(
    draftId: string,
    resolution:
      | { readonly action: "rebase_to_server_revision" }
      | { readonly action: "discard_local" },
  ): ResumableDraftRecord | null {
    const key = storageKey(this.scope, draftId);
    const nowIso = new Date(this.#nowMs()).toISOString();
    return this.#storage.transaction((records) => {
      const existing = records.get(key);
      if (!existing || existing.status !== "conflict" || !existing.conflict) {
        throw new Error(`Draft ${draftId} is not in conflict state`);
      }
      if (resolution.action === "discard_local") {
        records.delete(key);
        return null;
      }
      const nextLocalRevision = existing.localRevision + 1;
      const rebased: ResumableDraftRecord = {
        ...existing,
        baseRevision: existing.conflict.serverRevision,
        localRevision: nextLocalRevision,
        receiptKey: buildDraftReceiptKey({
          kind: existing.kind,
          scope: existing.scope,
          draftId: existing.draftId,
          localRevision: nextLocalRevision,
        }),
        status: "draft",
        conflict: null,
        lastError: null,
        updatedByTabId: this.tabId,
        updatedAt: nowIso,
      };
      records.set(key, rebased);
      return rebased;
    });
  }

  /**
   * Synchronize a single draft with receipt-first recovery and optimistic revision check.
   */
  async syncDraft(
    draftId: string,
    transport: ResumableDraftTransport,
  ): Promise<ResumableDraftRecord> {
    if (!transport.isScopeCurrent(this.scope)) {
      throw new Error("Draft sync scope is no longer current");
    }
    const key = storageKey(this.scope, draftId);
    const now = this.#nowMs();
    const claimToken = `${this.tabId}:${now}:${Math.random().toString(36).slice(2)}`;

    const claimed = this.#storage.transaction((records) => {
      const current = records.get(key);
      if (!current) {
        throw new Error(`Draft ${draftId} not found`);
      }
      if (current.status === "synced" || current.status === "conflict") {
        return current;
      }
      if (
        current.claim &&
        current.claim.expiresAtMs > now &&
        current.claim.tabId !== this.tabId
      ) {
        return current;
      }
      const next: ResumableDraftRecord = {
        ...current,
        status: "submitting",
        claim: {
          tabId: this.tabId,
          claimToken,
          expiresAtMs: now + this.#claimTtlMs,
        },
        lastError: null,
        updatedAt: new Date(now).toISOString(),
      };
      records.set(key, next);
      return next;
    });

    if (claimed.claim?.claimToken !== claimToken) {
      return claimed;
    }

    const finalize = (
      updater: (current: ResumableDraftRecord) => ResumableDraftRecord,
    ): ResumableDraftRecord =>
      this.#storage.transaction((records) => {
        const current = records.get(key);
        if (!current || current.claim?.claimToken !== claimToken) {
          return current ?? claimed;
        }
        const updated = updater(current);
        records.set(key, updated);
        return updated;
      });

    // Step 1: Receipt-first lookup (recovers lost HTTP responses with zero duplicates).
    try {
      const existingReceipt = await transport.lookupReceipt({
        scope: this.scope,
        receiptKey: claimed.receiptKey,
      });
      if (existingReceipt) {
        const validReceipt =
          existingReceipt.organizationId === this.scope.organizationId &&
          existingReceipt.companyId === this.scope.companyId &&
          existingReceipt.actorId === this.scope.actorId &&
          existingReceipt.receiptKey === claimed.receiptKey &&
          existingReceipt.payloadHash === claimed.payloadHash;
        if (validReceipt) {
          return finalize((current) => ({
            ...current,
            status: "synced",
            claim: null,
            conflict: null,
            lastError: null,
            receipt: {
              recordId: existingReceipt.recordId,
              serverRevision: existingReceipt.serverRevision,
              receiptKey: existingReceipt.receiptKey,
              acceptedAt: existingReceipt.acceptedAt,
              recoveredFromLostResponse: current.status === "submitting" || claimed.status === "unknown_receipt",
            },
            updatedAt: new Date(this.#nowMs()).toISOString(),
          }));
        }
        return finalize((current) => ({
          ...current,
          status: "conflict",
          claim: null,
          conflict: {
            serverRevision: existingReceipt.serverRevision,
            reason:
              "Existing server receipt does not match local draft payload or company scope",
            detectedAt: new Date(this.#nowMs()).toISOString(),
          },
          lastError:
            "Existing server receipt does not match local draft payload or company scope",
          updatedAt: new Date(this.#nowMs()).toISOString(),
        }));
      }

      // Step 2: Check online source revision so online edits are NEVER silently overwritten.
      if (claimed.sourceRecordId !== null) {
        const live = await transport.fetchSourceVersion({
          scope: this.scope,
          kind: claimed.kind,
          sourceRecordId: claimed.sourceRecordId,
        });
        if (!live) {
          const reason = `Online source ${claimed.kind} #${claimed.sourceRecordId} no longer exists`;
          return finalize((current) => ({
            ...current,
            status: "conflict",
            claim: null,
            conflict: {
              serverRevision: "deleted",
              reason,
              detectedAt: new Date(this.#nowMs()).toISOString(),
            },
            lastError: reason,
            updatedAt: new Date(this.#nowMs()).toISOString(),
          }));
        }
        if (live.serverRevision !== claimed.baseRevision) {
          const reason = `Online source ${claimed.kind} #${claimed.sourceRecordId} changed from revision ${claimed.baseRevision} to ${live.serverRevision}`;
          return finalize((current) => ({
            ...current,
            status: "conflict",
            claim: null,
            conflict: {
              serverRevision: live.serverRevision,
              serverSnapshot: live.snapshot,
              reason,
              detectedAt: new Date(this.#nowMs()).toISOString(),
            },
            lastError: reason,
            updatedAt: new Date(this.#nowMs()).toISOString(),
          }));
        }
      }

      // Step 3: Submit draft to server.
      if (!transport.isScopeCurrent(this.scope)) {
        throw new Error("Draft sync scope changed before submission");
      }
      const response = await transport.submitDraft(claimed);
      if (response.status === "accepted") {
        if (response.receiptKey !== claimed.receiptKey) {
          const reason = "Server returned mismatched receipt key";
          return finalize((current) => ({
            ...current,
            status: "conflict",
            claim: null,
            conflict: {
              serverRevision: response.serverRevision,
              reason,
              detectedAt: new Date(this.#nowMs()).toISOString(),
            },
            lastError: reason,
            updatedAt: new Date(this.#nowMs()).toISOString(),
          }));
        }
        return finalize((current) => ({
          ...current,
          status: "synced",
          claim: null,
          conflict: null,
          lastError: null,
          receipt: {
            recordId: response.recordId,
            serverRevision: response.serverRevision,
            receiptKey: response.receiptKey,
            acceptedAt: response.acceptedAt,
            recoveredFromLostResponse: false,
          },
          updatedAt: new Date(this.#nowMs()).toISOString(),
        }));
      }
      if (response.status === "conflict") {
        return finalize((current) => ({
          ...current,
          status: "conflict",
          claim: null,
          conflict: {
            serverRevision: response.serverRevision,
            serverSnapshot: response.serverSnapshot,
            reason: response.reason,
            detectedAt: new Date(this.#nowMs()).toISOString(),
          },
          lastError: response.reason,
          updatedAt: new Date(this.#nowMs()).toISOString(),
        }));
      }
      return finalize((current) => ({
        ...current,
        status: "failed",
        claim: null,
        lastError: response.reason,
        updatedAt: new Date(this.#nowMs()).toISOString(),
      }));
    } catch (error) {
      // Lost HTTP response or transient outage: keep local draft and exact same receiptKey!
      const message =
        error instanceof Error
          ? error.message
          : "Network response lost; retry to verify server receipt";
      return finalize((current) => ({
        ...current,
        status: "unknown_receipt",
        claim: null,
        lastError: message,
        updatedAt: new Date(this.#nowMs()).toISOString(),
      }));
    }
  }

  /**
   * Synchronize all eligible drafts in this company scope.
   */
  async syncAll(
    transport: ResumableDraftTransport,
  ): Promise<SyncDraftBatchResult> {
    const synced: ResumableDraftRecord[] = [];
    const recoveredByReceipt: ResumableDraftRecord[] = [];
    const conflicts: ResumableDraftRecord[] = [];
    const unknownReceipts: ResumableDraftRecord[] = [];
    const skippedClaimedByOtherTab: ResumableDraftRecord[] = [];
    const failed: ResumableDraftRecord[] = [];

    const candidates = this.listDrafts();
    for (const candidate of candidates) {
      if (candidate.status === "synced") continue;
      if (candidate.status === "conflict") {
        conflicts.push(candidate);
        continue;
      }
      const wasUnknown = candidate.status === "unknown_receipt";
      const updated = await this.syncDraft(candidate.draftId, transport);
      if (
        updated.status === "submitting" &&
        updated.claim &&
        updated.claim.tabId !== this.tabId
      ) {
        skippedClaimedByOtherTab.push(updated);
      } else if (updated.status === "synced") {
        if (wasUnknown || updated.receipt?.recoveredFromLostResponse) {
          recoveredByReceipt.push(updated);
        } else {
          synced.push(updated);
        }
      } else if (updated.status === "conflict") {
        conflicts.push(updated);
      } else if (updated.status === "unknown_receipt") {
        unknownReceipts.push(updated);
      } else if (updated.status === "failed") {
        failed.push(updated);
      }
    }

    return {
      synced,
      recoveredByReceipt,
      conflicts,
      unknownReceipts,
      skippedClaimedByOtherTab,
      failed,
    };
  }
}
