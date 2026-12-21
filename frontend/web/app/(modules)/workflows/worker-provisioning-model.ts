export type WorkerKind =
  | "owner_reports"
  | "expense_integration"
  | "hr_payroll_handoff"
  | "project_integration"

export type WorkerProvisioningStatus =
  | "enabled"
  | "disabled"
  | "revoked"
  | "denied"

export type ExecutionTrigger =
  | "scheduled"
  | "downtime_recovery"
  | "provider_callback"

export interface WorkerSetupPrerequisite {
  readonly key: string
  readonly label: string
  readonly satisfied: boolean
  readonly required: boolean
}

export interface WorkerReceiptSummary {
  readonly receiptId: string
  readonly jobKey: string
  readonly trigger: ExecutionTrigger
  readonly reference: string
  readonly recordedAtMicros: number
  readonly recoveredFromDowntime: boolean
}

export interface WorkerDenialSummary {
  readonly reason: string
  readonly detail: string
  readonly trigger: ExecutionTrigger
  readonly recordedAtMicros: number
}

export interface WorkerRecoverySummary {
  readonly lastCompletedSlotEndMicros: number | null
  readonly pendingCatchupSlots: number
  readonly recoveredReceiptCount: number
}

export interface CompanyWorkerProvisioningRow {
  readonly worker: WorkerKind
  readonly label: string
  readonly serviceName: string
  readonly binaryName: string
  readonly organizationId: number
  readonly companyId: number
  readonly status: WorkerProvisioningStatus
  readonly enabled: boolean
  readonly serviceIdentityActive: boolean
  readonly actorRolePermitted: boolean
  readonly requiredPermission: string
  readonly scopeNote: string
  readonly nonStatutoryOnly: boolean
  readonly scheduleIntervalSecs: number | null
  readonly lastReceipt: WorkerReceiptSummary | null
  readonly lastDenial: WorkerDenialSummary | null
  readonly recovery: WorkerRecoverySummary
  readonly prerequisites: readonly WorkerSetupPrerequisite[]
}

export interface WorkerProvisioningOverview {
  readonly total: number
  readonly enabledCount: number
  readonly disabledCount: number
  readonly blockedCount: number
  readonly pendingCatchupSlots: number
  readonly recoveredReceiptCount: number
}

interface WorkerTemplate {
  readonly worker: WorkerKind
  readonly label: string
  readonly serviceName: string
  readonly binaryName: string
  readonly requiredPermission: string
  readonly scopeNote: string
  readonly nonStatutoryOnly: boolean
  readonly domainPrerequisiteKey: string
  readonly domainPrerequisiteLabel: string
}

export const WORKER_ORDER: readonly WorkerKind[] = [
  "owner_reports",
  "expense_integration",
  "hr_payroll_handoff",
  "project_integration",
]

const WORKER_TEMPLATES: readonly WorkerTemplate[] = [
  {
    worker: "owner_reports",
    label: "Owner reports worker",
    serviceName: "owner_report_worker",
    binaryName: "owner-report-worker",
    requiredPermission: "report:generate",
    scopeNote:
      "Generates scheduled company owner reports with immutable artifact receipts.",
    nonStatutoryOnly: false,
    domainPrerequisiteKey: "artifact_store",
    domainPrerequisiteLabel:
      "Configure owner report artifact store and active company schedule",
  },
  {
    worker: "expense_integration",
    label: "Expense integration worker",
    serviceName: "expense_integration_worker",
    binaryName: "expense-integration-worker",
    requiredPermission: "hr_expense:create",
    scopeNote:
      "Flushes verified company expense capture intents (OCR, inbox, card feed) idempotently.",
    nonStatutoryOnly: false,
    domainPrerequisiteKey: "expense_intent_queue",
    domainPrerequisiteLabel:
      "Configure company expense capture source and receipt storage",
  },
  {
    worker: "hr_payroll_handoff",
    label: "HR payroll journal handoff worker",
    serviceName: "hr_integration_worker",
    binaryName: "hr-integration-worker",
    requiredPermission: "hr_payroll:journal_handoff",
    scopeNote:
      "Strictly non-statutory internal payroll journal handoffs only. Statutory payroll filings, tax rules, and RRA/VSDC submissions are rejected.",
    nonStatutoryOnly: true,
    domainPrerequisiteKey: "non_statutory_handoff_policy",
    domainPrerequisiteLabel:
      "Enforce non-statutory internal payroll journal handoff scope (statutory filings blocked)",
  },
  {
    worker: "project_integration",
    label: "Project integration worker",
    serviceName: "project_integration_worker",
    binaryName: "project-integration-worker",
    requiredPermission: "project_integration:deliver",
    scopeNote:
      "Dispatches provisioned company project deliveries with single-receipt recovery.",
    nonStatutoryOnly: false,
    domainPrerequisiteKey: "project_delivery_binding",
    domainPrerequisiteLabel:
      "Bind company project delivery destination and callback verification",
  },
]

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readProp(target: object, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(target, key)) return undefined
  return Reflect.get(target, key)
}

function readString(target: object, key: string, fallback = ""): string {
  const value = readProp(target, key)
  return typeof value === "string" ? value : fallback
}

function readBoolean(target: object, key: string, fallback = false): boolean {
  const value = readProp(target, key)
  return typeof value === "boolean" ? value : fallback
}

function readPositiveInt(target: object, key: string): number | null {
  const value = readProp(target, key)
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function readNonNegativeInt(target: object, key: string): number | null {
  const value = readProp(target, key)
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function parseWorkerKind(value: unknown): WorkerKind | null {
  if (
    value === "owner_reports" ||
    value === "expense_integration" ||
    value === "hr_payroll_handoff" ||
    value === "project_integration"
  ) {
    return value
  }
  return null
}

function parseStatus(value: unknown): WorkerProvisioningStatus {
  if (
    value === "enabled" ||
    value === "disabled" ||
    value === "revoked" ||
    value === "denied"
  ) {
    return value
  }
  return "disabled"
}

function parseTrigger(value: unknown): ExecutionTrigger {
  if (
    value === "scheduled" ||
    value === "downtime_recovery" ||
    value === "provider_callback"
  ) {
    return value
  }
  return "scheduled"
}

function parseReceipt(raw: unknown): WorkerReceiptSummary | null {
  if (!isObject(raw)) return null
  const receiptId = readString(raw, "receiptId")
  const jobKey = readString(raw, "jobKey")
  const reference = readString(raw, "reference")
  const recordedAtMicros = readNonNegativeInt(raw, "recordedAtMicros")
  if (!receiptId || !jobKey || recordedAtMicros === null) return null
  return {
    receiptId,
    jobKey,
    trigger: parseTrigger(readProp(raw, "trigger")),
    reference,
    recordedAtMicros,
    recoveredFromDowntime: readBoolean(raw, "recoveredFromDowntime"),
  }
}

function parseDenial(raw: unknown): WorkerDenialSummary | null {
  if (!isObject(raw)) return null
  const reason = readString(raw, "reason")
  const detail = readString(raw, "detail")
  const recordedAtMicros = readNonNegativeInt(raw, "recordedAtMicros")
  if (!reason || recordedAtMicros === null) return null
  return {
    reason,
    detail,
    trigger: parseTrigger(readProp(raw, "trigger")),
    recordedAtMicros,
  }
}

function parseRecovery(raw: unknown): WorkerRecoverySummary {
  if (!isObject(raw)) {
    return {
      lastCompletedSlotEndMicros: null,
      pendingCatchupSlots: 0,
      recoveredReceiptCount: 0,
    }
  }
  return {
    lastCompletedSlotEndMicros: readNonNegativeInt(raw, "lastCompletedSlotEndMicros"),
    pendingCatchupSlots: readNonNegativeInt(raw, "pendingCatchupSlots") ?? 0,
    recoveredReceiptCount: readNonNegativeInt(raw, "recoveredReceiptCount") ?? 0,
  }
}

function parsePrerequisites(
  raw: unknown,
  fallback: readonly WorkerSetupPrerequisite[],
): readonly WorkerSetupPrerequisite[] {
  if (!Array.isArray(raw)) return fallback
  const parsed: WorkerSetupPrerequisite[] = []
  for (const item of raw) {
    if (!isObject(item)) continue
    const key = readString(item, "key")
    const label = readString(item, "label")
    if (!key || !label) continue
    parsed.push({
      key,
      label,
      satisfied: readBoolean(item, "satisfied"),
      required: readBoolean(item, "required", true),
    })
  }
  return parsed.length > 0 ? parsed : fallback
}

export function defaultDisabledWorkerRow(
  template: WorkerTemplate,
  organizationId: number,
  companyId: number,
): CompanyWorkerProvisioningRow {
  return {
    worker: template.worker,
    label: template.label,
    serviceName: template.serviceName,
    binaryName: template.binaryName,
    organizationId,
    companyId,
    status: "disabled",
    enabled: false,
    serviceIdentityActive: false,
    actorRolePermitted: false,
    requiredPermission: template.requiredPermission,
    scopeNote: template.scopeNote,
    nonStatutoryOnly: template.nonStatutoryOnly,
    scheduleIntervalSecs: null,
    lastReceipt: null,
    lastDenial: null,
    recovery: {
      lastCompletedSlotEndMicros: null,
      pendingCatchupSlots: 0,
      recoveredReceiptCount: 0,
    },
    prerequisites: [
      {
        key: "service_identity",
        label: `Register active organization service identity '${template.serviceName}'`,
        satisfied: false,
        required: true,
      },
      {
        key: "company_provisioning",
        label: `Provision '${template.worker}' explicitly for company #${companyId}`,
        satisfied: false,
        required: true,
      },
      {
        key: "actor_permission",
        label: `Grant operator/service role permission '${template.requiredPermission}'`,
        satisfied: false,
        required: true,
      },
      {
        key: template.domainPrerequisiteKey,
        label: template.domainPrerequisiteLabel,
        satisfied: template.nonStatutoryOnly,
        required: true,
      },
    ],
  }
}

/**
 * Normalize raw API worker provisioning rows into a deterministic 4-worker list
 * strictly scoped to `(organizationId, companyId)`. Missing or cross-company
 * rows fail closed to explicit disabled setup states so disabled workers always
 * present an actionable checklist rather than crashing or rendering blank.
 */
export function normalizeWorkerProvisioningRows(
  raw: readonly unknown[],
  organizationId: number | bigint,
  companyId: number,
): CompanyWorkerProvisioningRow[] {
  const orgNum = Number(organizationId)
  const byKind = new Map<WorkerKind, CompanyWorkerProvisioningRow>()
  const templateByKind = new Map<WorkerKind, WorkerTemplate>(
    WORKER_TEMPLATES.map((template) => [template.worker, template]),
  )

  for (const item of raw) {
    if (!isObject(item)) continue
    const worker = parseWorkerKind(readProp(item, "worker"))
    if (!worker) continue
    const rowOrg = readPositiveInt(item, "organizationId")
    const rowCompany = readPositiveInt(item, "companyId")
    if (rowOrg !== orgNum || rowCompany !== companyId) continue

    const template = templateByKind.get(worker)
    if (!template) continue
    const fallback = defaultDisabledWorkerRow(template, orgNum, companyId)
    const status = parseStatus(readProp(item, "status"))

    byKind.set(worker, {
      worker,
      label: readString(item, "label", fallback.label),
      serviceName: readString(item, "serviceName", fallback.serviceName),
      binaryName: readString(item, "binaryName", fallback.binaryName),
      organizationId: orgNum,
      companyId,
      status,
      enabled: status === "enabled" && readBoolean(item, "enabled", true),
      serviceIdentityActive: readBoolean(item, "serviceIdentityActive"),
      actorRolePermitted: readBoolean(item, "actorRolePermitted"),
      requiredPermission: readString(
        item,
        "requiredPermission",
        fallback.requiredPermission,
      ),
      scopeNote: readString(item, "scopeNote", fallback.scopeNote),
      nonStatutoryOnly:
        template.nonStatutoryOnly || readBoolean(item, "nonStatutoryOnly"),
      scheduleIntervalSecs: readPositiveInt(item, "scheduleIntervalSecs"),
      lastReceipt: parseReceipt(readProp(item, "lastReceipt")),
      lastDenial: parseDenial(readProp(item, "lastDenial")),
      recovery: parseRecovery(readProp(item, "recovery")),
      prerequisites: parsePrerequisites(
        readProp(item, "prerequisites"),
        fallback.prerequisites,
      ),
    })
  }

  return WORKER_TEMPLATES.map(
    (template) =>
      byKind.get(template.worker) ??
      defaultDisabledWorkerRow(template, orgNum, companyId),
  )
}

export function summarizeWorkerProvisioning(
  rows: readonly CompanyWorkerProvisioningRow[],
): WorkerProvisioningOverview {
  let enabledCount = 0
  let disabledCount = 0
  let blockedCount = 0
  let pendingCatchupSlots = 0
  let recoveredReceiptCount = 0

  for (const row of rows) {
    if (row.status === "enabled") enabledCount += 1
    else if (row.status === "disabled") disabledCount += 1
    else blockedCount += 1
    pendingCatchupSlots += row.recovery.pendingCatchupSlots
    recoveredReceiptCount += row.recovery.recoveredReceiptCount
  }

  return {
    total: rows.length,
    enabledCount,
    disabledCount,
    blockedCount,
    pendingCatchupSlots,
    recoveredReceiptCount,
  }
}

export function statusLabel(status: WorkerProvisioningStatus): string {
  switch (status) {
    case "enabled":
      return "Enabled"
    case "disabled":
      return "Disabled · Setup required"
    case "revoked":
      return "Revoked · Execution blocked"
    case "denied":
      return "Access denied · Setup required"
  }
}

export function denialReasonLabel(reason: string): string {
  switch (reason) {
    case "not_provisioned":
      return "Company not provisioned"
    case "provisioning_revoked":
      return "Company provisioning revoked"
    case "service_identity_revoked":
      return "Service identity inactive"
    case "actor_permission_revoked":
      return "Operator or service role permission removed"
    case "statutory_operation_forbidden":
      return "Statutory filing blocked (non-statutory journal handoffs only)"
    case "invalid_provider_callback":
      return "Provider callback validation failed"
    case "company_scope_mismatch":
      return "Company scope mismatch"
    default:
      return reason
  }
}

const utcFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
})

export function formatMicrosUtc(micros: number | null): string {
  if (micros === null || !Number.isFinite(micros) || micros <= 0) return "—"
  const date = new Date(Math.floor(micros / 1000))
  if (Number.isNaN(date.getTime())) return "—"
  return `${utcFormatter.format(date)} UTC`
}
