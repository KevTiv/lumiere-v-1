import assert from "node:assert/strict";
import test from "node:test";
import {
  MANDATORY_ONLINE_ONLY_OPERATIONS,
  OFFLINE_CAPABILITY_MANIFEST,
  OnlineOnlyOperationError,
  assertOperationAllowed,
  getScreenCapability,
  listScreensByCapability,
  resolveOperationCapability,
  validateCapabilityManifest,
} from "./offline-capability-manifest";

test("OFF-02 capability manifest passes all structural and safety invariants", () => {
  const violations = validateCapabilityManifest(OFFLINE_CAPABILITY_MANIFEST);
  assert.deepEqual(violations, []);

  // Every approved screen explicitly declares all three tiers.
  assert.ok(OFFLINE_CAPABILITY_MANIFEST.length >= 15);
  for (const screen of OFFLINE_CAPABILITY_MANIFEST) {
    assert.ok(Array.isArray(screen.offline_read));
    assert.ok(Array.isArray(screen.offline_capture));
    assert.ok(Array.isArray(screen.online_only));
    assert.ok(screen.onlineOnlyGuidance.length > 0);
  }

  // Required OFF-01 & OFF-02 capture screens are declared.
  for (const screenId of [
    "inventory.categories",
    "inventory.warehouse_counts",
    "inventory.stock_transfers",
    "expenses.drafts",
    "projects.timesheets",
    "sales.orders",
    "accounting.journals",
    "accounting.invoices",
    "approvals.inbox",
  ]) {
    assert.ok(
      getScreenCapability(screenId),
      `expected capability declaration for ${screenId}`,
    );
  }
});

test("financial posting, approvals, and stock transfers are strictly blocked offline", () => {
  const blockedCases: readonly [string, string][] = [
    ["accounting.journals", "post_journal_entry"],
    ["accounting.invoices", "post_invoice"],
    ["accounting.invoices", "post_payment"],
    ["expenses.drafts", "post_expense"],
    ["expenses.drafts", "approve_expense"],
    ["expenses.approvals", "approve_expense"],
    ["projects.timesheets", "approve_timesheet"],
    ["sales.orders", "confirm_sale_order"],
    ["inventory.stock_transfers", "validate_stock_transfer"],
    ["inventory.stock_adjustments", "post_stock_adjustment"],
    ["inventory.warehouse_counts", "close_count_session"],
    ["approvals.inbox", "approve_workflow_step"],
    ["purchasing.orders", "approve_purchase_order"],
  ];

  for (const [screenId, operation] of blockedCases) {
    const resolved = resolveOperationCapability(screenId, operation);
    assert.equal(resolved.tier, "online_only");
    assert.equal(resolved.allowedOffline, false);

    assert.throws(
      () => assertOperationAllowed(screenId, operation, "offline"),
      (err: unknown) =>
        err instanceof OnlineOnlyOperationError &&
        err.screenId === screenId &&
        err.operation === operation &&
        err.guidance.length > 0,
      `expected ${screenId}:${operation} to fail closed offline`,
    );

    // Allowed when online.
    const online = assertOperationAllowed(screenId, operation, "online");
    assert.equal(online.tier, "online_only");
  }
});

test("approved offline_read and offline_capture operations succeed offline while unknown ops fail closed", () => {
  assert.equal(
    assertOperationAllowed(
      "inventory.warehouse_counts",
      "record_count_observation",
      "offline",
    ).tier,
    "offline_capture",
  );
  assert.equal(
    assertOperationAllowed("expenses.drafts", "create_expense_draft", "offline")
      .tier,
    "offline_capture",
  );
  assert.equal(
    assertOperationAllowed(
      "projects.timesheets",
      "create_timesheet_draft",
      "offline",
    ).tier,
    "offline_capture",
  );
  assert.equal(
    assertOperationAllowed(
      "sales.orders",
      "create_sale_order_draft",
      "offline",
    ).tier,
    "offline_capture",
  );
  assert.equal(
    assertOperationAllowed("inventory.categories", "list_categories", "offline")
      .tier,
    "offline_read",
  );

  // Unknown screen or undeclared operation fails closed offline.
  assert.throws(
    () => assertOperationAllowed("unknown.screen", "anything", "offline"),
    OnlineOnlyOperationError,
  );
  assert.throws(
    () =>
      assertOperationAllowed(
        "expenses.drafts",
        "undeclared_magic_mutation",
        "offline",
      ),
    OnlineOnlyOperationError,
  );

  // Validator rejects a manifest trying to put a mandatory online-only op in offline_capture.
  const badManifest = [
    {
      screenId: "bad.screen",
      module: "accounting",
      route: "/bad",
      label: "Bad",
      offline_read: [],
      offline_capture: [MANDATORY_ONLINE_ONLY_OPERATIONS[0]],
      online_only: [],
      onlineOnlyGuidance: "Reconnect",
    },
  ];
  assert.ok(validateCapabilityManifest(badManifest).length > 0);
  assert.ok(listScreensByCapability("offline_capture").length >= 4);
});
