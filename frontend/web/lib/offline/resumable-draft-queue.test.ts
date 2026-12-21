import assert from "node:assert/strict";
import test from "node:test";
import { OnlineOnlyOperationError } from "./offline-capability-manifest";
import {
  ResumableDraftQueue,
  SharedDraftStorage,
  type DraftScope,
  type ExpenseDraftPayload,
  type ResumableDraftRecord,
  type ResumableDraftTransport,
  type SaleOrderDraftPayload,
  type ServerDraftReceipt,
  type TimesheetDraftPayload,
} from "./resumable-draft-queue";

const scope: DraftScope = {
  organizationId: "7",
  companyId: "9",
  actorId: "ab".repeat(32),
  deviceId: "laptop-1",
};

const expensePayload: ExpenseDraftPayload = {
  kind: "expense",
  employeeId: "12",
  description: "Client site taxi",
  amount: 48.5,
  currencyId: "1",
  expenseDate: "2026-12-20",
  categoryCode: "TRAVEL",
  receiptRef: "local-img-01",
};

const timesheetPayload: TimesheetDraftPayload = {
  kind: "timesheet",
  projectId: "44",
  taskId: "91",
  employeeId: "12",
  workDate: "2026-12-20",
  hours: 3.5,
  description: "Offline warehouse onboarding",
  billable: true,
};

const saleOrderPayload: SaleOrderDraftPayload = {
  kind: "sale_order",
  customerId: "305",
  warehouseId: "3",
  currencyId: "1",
  notes: "Deliver before Friday",
  lines: [
    { productId: "101", quantity: 10, unitPrice: 24, uomId: "5" },
  ],
};

test("OFF-02 Acceptance 1: two-tab expense, timesheet, and sales drafts -> online source edit surfaces conflict & preserves draft -> lost HTTP response recovers by receipt with zero duplicates", async () => {
  const sharedStorage = new SharedDraftStorage();
  let now = 1_700_000_000_000;

  // Two independent browser tabs sharing the same durable draft store.
  const tabA = new ResumableDraftQueue({
    scope,
    tabId: "tab-A",
    storage: sharedStorage,
    nowMs: () => now,
  });
  const tabB = new ResumableDraftQueue({
    scope,
    tabId: "tab-B",
    storage: sharedStorage,
    nowMs: () => now,
  });

  // Tab A queues an expense draft (new) and edits an existing timesheet (rev 10).
  const expenseDraft = tabA.saveDraft({
    draftId: "exp-1",
    payload: expensePayload,
    connectivity: "offline",
  });
  now += 1000;
  const timesheetDraft = tabA.saveDraft({
    draftId: "ts-1",
    sourceRecordId: "7001",
    baseRevision: "10",
    payload: timesheetPayload,
    connectivity: "offline",
  });

  // Tab B immediately sees Tab A's drafts and queues a sales order draft (new).
  now += 1000;
  assert.equal(tabB.listDrafts().length, 2);
  const saleDraft = tabB.saveDraft({
    draftId: "so-1",
    payload: saleOrderPayload,
    connectivity: "offline",
  });
  assert.equal(tabA.listDrafts().length, 3);
  assert.equal(saleDraft.updatedByTabId, "tab-B");

  // Simulate online state before reconnect:
  // - Timesheet #7001 was edited online to revision "11" (conflict!).
  // - Expense draft ("exp-1") will be ACCEPTED by the server, then its HTTP response is LOST!
  // - Sales order draft ("so-1") will succeed normally.
  const acceptedReceipts = new Map<string, ServerDraftReceipt>();
  const submitCounts = new Map<string, number>();
  let dropExpenseResponseOnce = true;

  const onlineTimesheetSnapshot: TimesheetDraftPayload = {
    ...timesheetPayload,
    hours: 5.0,
    description: "Edited online by manager",
  };

  const transport: ResumableDraftTransport = {
    isScopeCurrent: () => true,
    lookupReceipt: async ({ receiptKey }) =>
      acceptedReceipts.get(receiptKey) ?? null,
    fetchSourceVersion: async ({ kind, sourceRecordId }) => {
      if (kind === "timesheet" && sourceRecordId === "7001") {
        return {
          recordId: "7001",
          serverRevision: "11",
          snapshot: onlineTimesheetSnapshot,
        };
      }
      return null;
    },
    submitDraft: async (draft: ResumableDraftRecord) => {
      const count = (submitCounts.get(draft.draftId) ?? 0) + 1;
      submitCounts.set(draft.draftId, count);

      const recordId =
        draft.draftId === "exp-1"
          ? "5001"
          : draft.draftId === "so-1"
            ? "8001"
            : "7001";
      const receipt: ServerDraftReceipt = {
        organizationId: draft.scope.organizationId,
        companyId: draft.scope.companyId,
        actorId: draft.scope.actorId,
        receiptKey: draft.receiptKey,
        payloadHash: draft.payloadHash,
        recordId,
        serverRevision: "1",
        acceptedAt: new Date(now).toISOString(),
      };
      acceptedReceipts.set(draft.receiptKey, receipt);

      if (draft.draftId === "exp-1" && dropExpenseResponseOnce) {
        dropExpenseResponseOnce = false;
        throw new Error("Simulated lost HTTP response after server accept");
      }

      return {
        status: "accepted",
        recordId: receipt.recordId,
        serverRevision: receipt.serverRevision,
        receiptKey: receipt.receiptKey,
        acceptedAt: receipt.acceptedAt,
      };
    },
  };

  // Reconnect pass 1 (driven by Tab B):
  now += 5000;
  const pass1 = await tabB.syncAll(transport);

  // Sales order synced cleanly.
  assert.equal(pass1.synced.length, 1);
  assert.equal(pass1.synced[0].draftId, "so-1");
  assert.equal(pass1.synced[0].receipt?.recordId, "8001");

  // Timesheet surfaced an explicit conflict and PRESERVED the local draft (never overwritten!).
  assert.equal(pass1.conflicts.length, 1);
  assert.equal(pass1.conflicts[0].draftId, "ts-1");
  assert.equal(pass1.conflicts[0].conflict?.serverRevision, "11");
  assert.deepEqual(pass1.conflicts[0].payload, timesheetPayload);
  assert.equal(submitCounts.get("ts-1") ?? 0, 0);

  // Expense hit the lost HTTP response -> stays in `unknown_receipt` with exact same receiptKey.
  assert.equal(pass1.unknownReceipts.length, 1);
  assert.equal(pass1.unknownReceipts[0].draftId, "exp-1");
  assert.equal(pass1.unknownReceipts[0].receiptKey, expenseDraft.receiptKey);
  assert.deepEqual(pass1.unknownReceipts[0].payload, expensePayload);
  assert.equal(submitCounts.get("exp-1"), 1);

  // Reconnect pass 2 (driven by Tab A!):
  // Expense recovers by receipt with ZERO duplicate submission!
  now += 5000;
  const pass2 = await tabA.syncAll(transport);
  assert.equal(pass2.recoveredByReceipt.length, 1);
  assert.equal(pass2.recoveredByReceipt[0].draftId, "exp-1");
  assert.equal(pass2.recoveredByReceipt[0].receipt?.recordId, "5001");
  assert.equal(
    pass2.recoveredByReceipt[0].receipt?.recoveredFromLostResponse,
    true,
  );
  // Zero duplicate writes to server for exp-1 and so-1!
  assert.equal(submitCounts.get("exp-1"), 1);
  assert.equal(submitCounts.get("so-1"), 1);
  // Conflict remains explicitly surfaced until operator decides.
  assert.equal(pass2.conflicts.length, 1);
  assert.equal(pass2.conflicts[0].draftId, "ts-1");

  // Operator explicitly rebases timesheet conflict to server revision 11 and resyncs.
  const rebased = tabA.resolveConflict("ts-1", {
    action: "rebase_to_server_revision",
  });
  assert.ok(rebased);
  assert.equal(rebased.baseRevision, "11");
  assert.notEqual(rebased.receiptKey, timesheetDraft.receiptKey);
  assert.deepEqual(rebased.payload, timesheetPayload);

  const pass3 = await tabA.syncDraft("ts-1", transport);
  assert.equal(pass3.status, "synced");
  assert.equal(submitCounts.get("ts-1"), 1);
});

test("OFF-02 Acceptance 1b: concurrent two-tab sync claim prevents double submission", async () => {
  const sharedStorage = new SharedDraftStorage();
  const tabA = new ResumableDraftQueue({
    scope,
    tabId: "tab-A",
    storage: sharedStorage,
  });
  const tabB = new ResumableDraftQueue({
    scope,
    tabId: "tab-B",
    storage: sharedStorage,
  });
  tabA.saveDraft({
    draftId: "exp-race",
    payload: expensePayload,
    connectivity: "offline",
  });

  let releaseSubmit!: () => void;
  let submissions = 0;
  const transport: ResumableDraftTransport = {
    isScopeCurrent: () => true,
    lookupReceipt: async () => null,
    fetchSourceVersion: async () => null,
    submitDraft: async (draft) => {
      submissions += 1;
      await new Promise<void>((resolve) => {
        releaseSubmit = resolve;
      });
      return {
        status: "accepted",
        recordId: "999",
        serverRevision: "1",
        receiptKey: draft.receiptKey,
        acceptedAt: new Date().toISOString(),
      };
    },
  };

  const pendingA = tabA.syncDraft("exp-race", transport);
  // While Tab A holds the active claim lease, Tab B skips without calling submitDraft.
  const resultB = await tabB.syncDraft("exp-race", transport);
  assert.equal(resultB.status, "submitting");
  assert.equal(resultB.claim?.tabId, "tab-A");
  assert.equal(submissions, 1);

  releaseSubmit();
  const resultA = await pendingA;
  assert.equal(resultA.status, "synced");
  assert.equal(submissions, 1);
});

test("OFF-02 Acceptance 2: posting, approvals, and stock transfers are blocked offline with clear operator guidance", () => {
  const queue = new ResumableDraftQueue({
    scope,
    tabId: "tab-A",
    storage: new SharedDraftStorage(),
  });

  for (const [screenId, op] of [
    ["accounting.journals", "post_journal_entry"],
    ["expenses.drafts", "post_expense"],
    ["expenses.drafts", "approve_expense"],
    ["projects.timesheets", "approve_timesheet"],
    ["sales.orders", "confirm_sale_order"],
    ["inventory.stock_transfers", "validate_stock_transfer"],
    ["approvals.inbox", "approve_workflow_step"],
  ] as const) {
    assert.throws(
      () => queue.assertScreenOperationAllowed(screenId, op, "offline"),
      (err: unknown) =>
        err instanceof OnlineOnlyOperationError &&
        err.operation === op &&
        err.guidance.length > 10,
      `expected ${screenId}:${op} to be blocked offline`,
    );
  }
});
