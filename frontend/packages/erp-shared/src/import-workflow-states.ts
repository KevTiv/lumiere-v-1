/** Exact wire values for the import task, its accounting proposals and native receipts. */
export const IMPORT_PREPARATION_STATUSES = [
  "awaiting_decision",
  "saved",
  "needs_review",
  "inspection_ready",
  "failed",
] as const
export const IMPORT_PROPOSAL_STATUSES = [
  "prepared",
  "approved",
  "executing",
  "verified",
  "blocked",
] as const
export const IMPORT_EXECUTION_PHASES = [
  "not_started",
  "headers",
  "lines",
  "verification",
  "complete",
] as const
export const IMPORT_RUN_STATUSES = [
  "queued",
  "running",
  "verified",
  "partial",
  "failed",
  "blocked",
] as const
export const IMPORT_RECEIPT_STATES = ["awaiting_receipt", "receipt_available"] as const
export const IMPORT_JOB_STATUSES = [
  "pending",
  "success",
  "partial",
  "failed",
  "rolled_back",
] as const

export type ImportPreparationStatus = (typeof IMPORT_PREPARATION_STATUSES)[number]
export type ImportProposalStatus = (typeof IMPORT_PROPOSAL_STATUSES)[number]
export type ImportExecutionPhase = (typeof IMPORT_EXECUTION_PHASES)[number]
export type ImportReceiptState = (typeof IMPORT_RECEIPT_STATES)[number]
export type ImportJobStatus = (typeof IMPORT_JOB_STATUSES)[number]

/** A queued execution may still be at not_started. A blocked one can resume at any unfinished phase. */
export function isImportPhaseConsistent(
  status: ImportProposalStatus,
  phase: ImportExecutionPhase,
  hasReadback: boolean,
): boolean {
  if (status === "verified") return phase === "complete" && hasReadback
  if (hasReadback || phase === "complete") return false
  switch (status) {
    case "prepared":
    case "approved":
      return phase === "not_started"
    case "executing":
    case "blocked":
      return IMPORT_EXECUTION_PHASES.includes(phase)
    default:
      return false
  }
}

/** A partially populated native receipt can never establish ERP verification. */
export function isImportReceiptConsistent({
  state,
  receipt,
}: {
  state: ImportReceiptState
  receipt: { totalRows: number; rowsImported: number; errorRows: number } | null
}): boolean {
  if (!receipt) return state === "awaiting_receipt"
  return (
    state === "receipt_available" &&
    receipt.rowsImported <= receipt.totalRows &&
    receipt.errorRows <= receipt.totalRows
  )
}
