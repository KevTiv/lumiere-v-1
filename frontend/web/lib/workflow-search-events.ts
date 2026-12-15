// Only these catalog keys may leave the browser. Never derive a metric from a label or URL.
const searchKeys = new Set([
  "proposalReview", "timesheetReview", "leaveReview", "deliveryExceptions", "manufacturingOrders",
  "posSessions", "workflowVersions", "approvals", "failedRuns", "cycleCount", "reviewCount",
  "lowStock", "lateDeliveries", "payslips", "users", "roles", "imports", "forms", "farmImport",
  "farmBatch", "documentHolds", "vehicles", "newEvent", "reports", "overdueInvoices", "draftBills",
  "service", "inspect", "timeEntries", "quality", "closeSession", "reschedule", "versions",
  "reviewApproval", "importJob", "reviewProposal", "weighIn", "flockCosts", "creditHold", "delivery",
  "distributorSearch",
])

export function isWorkflowSearchKey(key: unknown): key is string {
  return typeof key === "string" && searchKeys.has(key)
}

// Keep destination details local, including any query which identifies a specific record.
export function reachedWorkflowDestination(href: string, pathname: string, params: URLSearchParams) {
  const expected = new URL(href, "https://workspace.invalid")
  if (expected.pathname !== pathname) return false
  for (const [key, value] of expected.searchParams) {
    if (params.get(key) !== value) return false
  }
  return true
}
