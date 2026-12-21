/**
 * Per-screen Offline Capability Manifest (OFF-02).
 *
 * Explicitly declares `offline_read`, `offline_capture`, and `online_only`
 * operations for every approved Lumière module screen. Unknown screens or
 * undeclared operations fail closed as `online_only`.
 */

export type OfflineCapabilityTier =
  | "offline_read"
  | "offline_capture"
  | "online_only";

export type ConnectivityState = "online" | "offline";

export interface ScreenCapabilityDeclaration {
  readonly screenId: string;
  readonly module: string;
  readonly route: string;
  readonly label: string;
  readonly offline_read: readonly string[];
  readonly offline_capture: readonly string[];
  readonly online_only: readonly string[];
  readonly onlineOnlyGuidance: string;
}

export interface ResolvedOperationCapability {
  readonly screenId: string;
  readonly operation: string;
  readonly tier: OfflineCapabilityTier;
  readonly allowedOffline: boolean;
  readonly guidance: string;
}

export class OnlineOnlyOperationError extends Error {
  readonly screenId: string;
  readonly operation: string;
  readonly guidance: string;

  constructor(screenId: string, operation: string, guidance: string) {
    super(
      `Operation '${operation}' on screen '${screenId}' is online-only: ${guidance}`,
    );
    this.name = "OnlineOnlyOperationError";
    this.screenId = screenId;
    this.operation = operation;
    this.guidance = guidance;
  }
}

/**
 * Operations that MUST NEVER appear in `offline_capture` on any screen because
 * they post financial entries, exercise approval authority, or move stock.
 */
export const MANDATORY_ONLINE_ONLY_OPERATIONS: readonly string[] = Object.freeze([
  "post_journal_entry",
  "post_invoice",
  "post_credit_note",
  "post_payment",
  "post_expense",
  "approve_expense",
  "reject_expense",
  "approve_timesheet",
  "reject_timesheet",
  "confirm_sale_order",
  "cancel_sale_order",
  "approve_purchase_order",
  "validate_stock_transfer",
  "post_stock_adjustment",
  "close_count_session",
  "approve_workflow_step",
]);

export const OFFLINE_CAPABILITY_MANIFEST: readonly ScreenCapabilityDeclaration[] =
  Object.freeze([
    {
      screenId: "inventory.categories",
      module: "inventory",
      route: "/inventory/categories",
      label: "Product Categories",
      offline_read: ["list_categories", "search_categories", "inspect_category"],
      offline_capture: [],
      online_only: ["create_category", "edit_category", "delete_category"],
      onlineOnlyGuidance:
        "Reconnect to create, modify, or delete product categories.",
    },
    {
      screenId: "inventory.warehouse_counts",
      module: "inventory",
      route: "/inventory/cycle-counts",
      label: "Warehouse Cycle Counts",
      offline_read: [
        "list_products",
        "list_locations",
        "list_categories",
        "list_active_count_sessions",
        "inspect_queued_observations",
      ],
      offline_capture: [
        "record_count_observation",
        "record_barcode_scan",
        "discard_queued_observation",
      ],
      online_only: [
        "close_count_session",
        "post_stock_adjustment",
        "approve_count_review",
      ],
      onlineOnlyGuidance:
        "Reconnect to close a count session, approve count reviews, or post stock adjustments.",
    },
    {
      screenId: "inventory.stock_transfers",
      module: "inventory",
      route: "/inventory/transfers",
      label: "Stock Transfers",
      offline_read: ["list_locations", "list_products"],
      offline_capture: [],
      online_only: [
        "create_stock_transfer",
        "validate_stock_transfer",
        "cancel_stock_transfer",
      ],
      onlineOnlyGuidance:
        "Stock transfers affect live on-hand balances and require an online connection to validate.",
    },
    {
      screenId: "inventory.stock_adjustments",
      module: "inventory",
      route: "/inventory/adjustments",
      label: "Stock Adjustments",
      offline_read: ["list_products", "list_locations"],
      offline_capture: [],
      online_only: ["post_stock_adjustment", "approve_stock_adjustment"],
      onlineOnlyGuidance:
        "Stock adjustments alter accounting valuation and must be posted online.",
    },
    {
      screenId: "expenses.drafts",
      module: "expenses",
      route: "/expenses",
      label: "Expense Drafts",
      offline_read: [
        "list_local_expense_drafts",
        "inspect_expense_draft",
        "inspect_sync_conflicts",
      ],
      offline_capture: [
        "create_expense_draft",
        "update_expense_draft",
        "discard_expense_draft",
      ],
      online_only: ["submit_expense_sheet", "post_expense", "approve_expense"],
      onlineOnlyGuidance:
        "Your expense draft is saved locally. Reconnect to submit, approve, or post expenses.",
    },
    {
      screenId: "expenses.approvals",
      module: "expenses",
      route: "/expenses/approvals",
      label: "Expense Approvals",
      offline_read: [],
      offline_capture: [],
      online_only: ["approve_expense", "reject_expense", "post_expense"],
      onlineOnlyGuidance:
        "Expense approvals require live authorization checks and cannot run offline.",
    },
    {
      screenId: "projects.timesheets",
      module: "projects",
      route: "/projects/timesheets",
      label: "Project Timesheets",
      offline_read: [
        "list_local_timesheet_drafts",
        "inspect_timesheet_draft",
        "inspect_sync_conflicts",
      ],
      offline_capture: [
        "create_timesheet_draft",
        "update_timesheet_draft",
        "discard_timesheet_draft",
      ],
      online_only: [
        "submit_timesheet",
        "approve_timesheet",
        "reject_timesheet",
        "bill_timesheet",
      ],
      onlineOnlyGuidance:
        "Timesheet drafts stay safely queued offline. Reconnect to approve or bill hours.",
    },
    {
      screenId: "sales.orders",
      module: "sales",
      route: "/sales/orders",
      label: "Sales Orders",
      offline_read: [
        "list_local_sale_order_drafts",
        "inspect_sale_order_draft",
        "inspect_sync_conflicts",
      ],
      offline_capture: [
        "create_sale_order_draft",
        "update_sale_order_draft",
        "discard_sale_order_draft",
      ],
      online_only: [
        "confirm_sale_order",
        "cancel_sale_order",
        "create_invoice_from_order",
      ],
      onlineOnlyGuidance:
        "Sales order drafts are preserved offline. Reconnect to confirm orders or create invoices.",
    },
    {
      screenId: "sales.quotations",
      module: "sales",
      route: "/sales/quotations",
      label: "Sales Quotations",
      offline_read: ["list_local_sale_order_drafts", "inspect_sale_order_draft"],
      offline_capture: ["create_sale_order_draft", "update_sale_order_draft"],
      online_only: ["send_quotation", "confirm_sale_order"],
      onlineOnlyGuidance:
        "Reconnect to send quotations externally or confirm a sales order.",
    },
    {
      screenId: "accounting.journals",
      module: "accounting",
      route: "/accounting/journals",
      label: "Accounting Journals",
      offline_read: [],
      offline_capture: [],
      online_only: [
        "post_journal_entry",
        "reverse_journal_entry",
        "lock_fiscal_period",
      ],
      onlineOnlyGuidance:
        "Financial posting and period close are strictly online-only.",
    },
    {
      screenId: "accounting.invoices",
      module: "accounting",
      route: "/accounting/invoices",
      label: "Invoices & Bills",
      offline_read: [],
      offline_capture: [],
      online_only: ["post_invoice", "post_credit_note", "post_payment"],
      onlineOnlyGuidance:
        "Posting invoices, credit notes, and payments requires an online session.",
    },
    {
      screenId: "purchasing.orders",
      module: "purchasing",
      route: "/purchasing/orders",
      label: "Purchase Orders",
      offline_read: [],
      offline_capture: [],
      online_only: [
        "approve_purchase_order",
        "confirm_purchase_order",
        "receive_purchase_order",
      ],
      onlineOnlyGuidance:
        "Purchase order approvals and receipts require an active online connection.",
    },
    {
      screenId: "approvals.inbox",
      module: "approvals",
      route: "/approvals",
      label: "Approvals Inbox",
      offline_read: [],
      offline_capture: [],
      online_only: [
        "approve_workflow_step",
        "approve_expense",
        "approve_timesheet",
        "approve_purchase_order",
      ],
      onlineOnlyGuidance:
        "Approval authority is verified live on the server and is blocked offline.",
    },
    {
      screenId: "crm.leads",
      module: "crm",
      route: "/crm/leads",
      label: "CRM Leads & Opportunities",
      offline_read: [],
      offline_capture: [],
      online_only: ["create_lead", "convert_opportunity", "send_message"],
      onlineOnlyGuidance:
        "CRM pipeline updates and outbound messaging require an online connection.",
    },
    {
      screenId: "documents.library",
      module: "documents",
      route: "/documents",
      label: "Documents Library",
      offline_read: [],
      offline_capture: [],
      online_only: ["upload_document", "share_document", "delete_document"],
      onlineOnlyGuidance:
        "Document uploads and access changes require an online connection.",
    },
    {
      screenId: "hr.employees",
      module: "hr",
      route: "/hr/employees",
      label: "HR & Payroll",
      offline_read: [],
      offline_capture: [],
      online_only: ["run_payroll", "approve_leave", "update_employee_pii"],
      onlineOnlyGuidance:
        "HR, leave approval, and payroll operations are strictly online-only.",
    },
    {
      screenId: "manufacturing.orders",
      module: "manufacturing",
      route: "/manufacturing/orders",
      label: "Manufacturing Orders",
      offline_read: [],
      offline_capture: [],
      online_only: ["confirm_manufacturing_order", "post_production_output"],
      onlineOnlyGuidance:
        "Manufacturing order confirmation and output posting require an online session.",
    },
    {
      screenId: "workflows.definitions",
      module: "workflows",
      route: "/workflows",
      label: "Workflows",
      offline_read: [],
      offline_capture: [],
      online_only: ["publish_workflow", "approve_workflow_step"],
      onlineOnlyGuidance:
        "Workflow publication and step approvals are strictly online-only.",
    },
  ]);

const manifestByScreen = new Map<string, ScreenCapabilityDeclaration>(
  OFFLINE_CAPABILITY_MANIFEST.map((entry) => [entry.screenId, entry]),
);

export function getScreenCapability(
  screenId: string,
): ScreenCapabilityDeclaration | undefined {
  return manifestByScreen.get(screenId);
}

export function listScreensByCapability(
  tier: OfflineCapabilityTier,
): readonly ScreenCapabilityDeclaration[] {
  return OFFLINE_CAPABILITY_MANIFEST.filter((entry) => entry[tier].length > 0);
}

/**
 * Resolves the capability tier for `(screenId, operation)`.
 * Fails closed: unknown screens or undeclared operations resolve to `online_only`.
 */
export function resolveOperationCapability(
  screenId: string,
  operation: string,
): ResolvedOperationCapability {
  const screen = manifestByScreen.get(screenId);
  if (!screen) {
    return {
      screenId,
      operation,
      tier: "online_only",
      allowedOffline: false,
      guidance:
        "This screen is not approved for offline execution. Reconnect before continuing.",
    };
  }
  if (screen.online_only.includes(operation)) {
    return {
      screenId,
      operation,
      tier: "online_only",
      allowedOffline: false,
      guidance: screen.onlineOnlyGuidance,
    };
  }
  if (screen.offline_capture.includes(operation)) {
    return {
      screenId,
      operation,
      tier: "offline_capture",
      allowedOffline: true,
      guidance:
        "Captured locally in durable storage; reconnect to synchronize with server verification.",
    };
  }
  if (screen.offline_read.includes(operation)) {
    return {
      screenId,
      operation,
      tier: "offline_read",
      allowedOffline: true,
      guidance: "Available offline from previously synchronized company data.",
    };
  }
  return {
    screenId,
    operation,
    tier: "online_only",
    allowedOffline: false,
    guidance: screen.onlineOnlyGuidance,
  };
}

/**
 * Enforces the per-screen capability policy. Throws `OnlineOnlyOperationError`
 * when attempting an `online_only` or undeclared operation while offline.
 */
export function assertOperationAllowed(
  screenId: string,
  operation: string,
  connectivity: ConnectivityState,
): ResolvedOperationCapability {
  const resolved = resolveOperationCapability(screenId, operation);
  if (connectivity === "offline" && !resolved.allowedOffline) {
    throw new OnlineOnlyOperationError(screenId, operation, resolved.guidance);
  }
  return resolved;
}

/**
 * Validates manifest invariants:
 * - No duplicate screenIds
 * - Every screen explicitly defines all three capability arrays
 * - No operation is assigned to more than one tier on the same screen
 * - No mandatory online-only operation (posting, approvals, stock transfers)
 *   ever appears in `offline_capture`
 */
export function validateCapabilityManifest(
  manifest: readonly ScreenCapabilityDeclaration[] = OFFLINE_CAPABILITY_MANIFEST,
): readonly string[] {
  const violations: string[] = [];
  const seenScreens = new Set<string>();
  const mandatoryOnlineOnly = new Set(MANDATORY_ONLINE_ONLY_OPERATIONS);

  for (const screen of manifest) {
    if (seenScreens.has(screen.screenId)) {
      violations.push(`Duplicate screenId '${screen.screenId}'`);
    }
    seenScreens.add(screen.screenId);

    const seenOps = new Map<string, OfflineCapabilityTier>();
    for (const tier of [
      "offline_read",
      "offline_capture",
      "online_only",
    ] as const) {
      for (const op of screen[tier]) {
        const previous = seenOps.get(op);
        if (previous) {
          violations.push(
            `Operation '${op}' on '${screen.screenId}' declared in both '${previous}' and '${tier}'`,
          );
        }
        seenOps.set(op, tier);
        if (tier === "offline_capture" && mandatoryOnlineOnly.has(op)) {
          violations.push(
            `Mandatory online-only operation '${op}' cannot be declared in offline_capture on '${screen.screenId}'`,
          );
        }
      }
    }
    if (!screen.onlineOnlyGuidance.trim()) {
      violations.push(
        `Screen '${screen.screenId}' must provide operator guidance for online-only actions`,
      );
    }
  }
  return violations;
}
