import { isoToDate, stdbTimestampToDate } from "@lumiere/erp-shared/timestamp-values"
import type { OwnerReportScheduleList } from "@lumiere/erp-shared/report-schemas"
import { models, nextRuns, readDesign, type Model } from "./workflow-design"
import { inCompany, type CompanyScope, type WireInteger, type WorkflowInstanceRow, type WorkflowVersionRow } from "./workflow-read-rows"

type ModuleJob = CompanyScope & {
  source?: string
  scheduledId?: WireInteger
  scheduledAt?: unknown
  truncated?: boolean
}

type ScheduledReport = CompanyScope & {
  id?: WireInteger
  name?: string
  frequency?: string
  isActive?: boolean
  is_active?: boolean
  nextRun?: unknown
  next_run?: unknown
  lastRun?: unknown
  last_run?: unknown
}

export type Schedule = {
  key: string
  name: string
  owner: string
  detail: string
  status: "Active" | "Pending" | "Paused" | "Draft" | "Retired" | "Unavailable"
  next: Date | null
  last: Date | null
  result?: string
} & ({ version: WorkflowVersionRow; href?: never } | { href: string; version?: never })

const nativeJobs = {
  replenishment_run_job: ["Inventory", "Replenishment run", "/inventory?tab=replenishment"],
  sales_sla_escalation_job: ["Sales", "SLA escalation", "/sales?tab=ops"],
  tax_deadline_status_job: ["Accounting", "Tax deadline check", "/accounting?tab=tax-deadlines"],
  document_retention_purge_job: ["Documents", "Document retention purge", "/documents?tab=documents"],
  helpdesk_sla_check_job: ["Helpdesk", "Ticket SLA check", "/helpdesk?tab=tickets"],
} as const

function timestamp(raw: unknown) {
  return typeof raw === "string" ? isoToDate(raw) : stdbTimestampToDate(raw)
}

// SQL preserves the Time variant when SATS is returned as a tagged object.
function scheduledAt(value: unknown) {
  if (value && typeof value === "object" && "Time" in value) return timestamp(value.Time)
  return timestamp(value)
}

interface Inventory {
  organizationId: bigint
  companyId: number
  versions: readonly WorkflowVersionRow[]
  instances: readonly WorkflowInstanceRow[]
  jobs: readonly ModuleJob[]
  reports: readonly ScheduledReport[]
  ownerReports?: OwnerReportScheduleList
  now: Date
}

export function scheduleInventory({
  organizationId, companyId, versions, instances, jobs, reports, ownerReports, now,
}: Inventory): Schedule[] {
  const schedules: Schedule[] = []
  const latest = new Map<string, { started: Date; result: string }>()
  for (const row of instances) {
    if (!inCompany(row, organizationId, companyId)) continue
    const id = String(row.workflowVersionId ?? row.workflow_version_id)
    // Users can also start a scheduled version manually. Its execution
    // history must not be presented as evidence that the worker ran.
    if (!String(row.correlationId ?? row.correlation_id).startsWith(`cron:${id}:`)) continue
    const started = timestamp(row.startedAt ?? row.started_at)
    if (started && started.getTime() > (latest.get(id)?.started.getTime() ?? 0)) {
      latest.set(id, { started, result: String(row.stateTag ?? "") })
    }
  }

  for (const version of versions) {
    if (!inCompany(version, organizationId, companyId)) continue
    const schedule = readDesign(version.metadata)?.schedule
    if (!schedule) continue
    const { statusTag, model } = version
    const timezone = schedule.timezone ?? "UTC"
    const status = statusTag === "Published" ? (version.schedulePaused === true ? "Paused" : "Active")
      : statusTag === "Draft" || statusTag === "Retired" ? statusTag : "Unavailable"
    const subject = schedule.subject_id === 0 && model === "account_move"
      ? "Overdue customer invoices"
      : `${models[model as Model]?.label ?? "Record"} #${schedule.subject_id}`
    const run = latest.get(String(version.id))
    schedules.push({
      key: `workflow-${version.id}`, version, name: String(version.name ?? "Workflow"),
      owner: "Workflows", status, detail: `v${version.version} · ${subject} · ${schedule.cron} · ${timezone}`,
      next: status === "Active" ? nextRuns(schedule.cron, now, timezone)[0] ?? null : null,
      last: run?.started ?? null, result: run?.result,
    })
  }

  for (const job of jobs) {
    if (!Object.hasOwn(nativeJobs, String(job.source)) || !job.scheduledId) continue
    const [owner, label, href] = nativeJobs[job.source as keyof typeof nativeJobs]
    const scoped = job.source === "sales_sla_escalation_job" || job.source === "replenishment_run_job"
    if (scoped ? !inCompany(job, organizationId, companyId)
      : String(job.organizationId) !== String(organizationId) || job.companyId !== null) continue
    schedules.push({
      key: `${job.source}-${job.scheduledId}`, owner, href, name: label,
      detail: `${scoped ? "Company" : "Organization"} · Job #${job.scheduledId}`,
      status: "Pending", next: scheduledAt(job.scheduledAt), last: null,
    })
  }

  // The report list also contains owner schedules. Keep a single record,
  // preferring the owner view and its latest execution status when accessible.
  const ownerIds = new Set<string>()
  const latestRuns = new Map<number, { date: Date; result: string }>()
  for (const run of ownerReports?.runs ?? []) {
    const date = timestamp(run.scheduledPeriod)
    if (date && date.getTime() > (latestRuns.get(run.scheduledReportId)?.date.getTime() ?? 0)) {
      latestRuns.set(run.scheduledReportId, { date, result: run.status })
    }
  }
  for (const report of ownerReports?.schedules ?? []) {
    if (String(report.companyId) !== String(companyId)) continue
    ownerIds.add(String(report.id))
    const run = latestRuns.get(report.id)
    schedules.push({
      key: `report-${report.id}`, owner: "Reports", name: report.name, href: "/reports?tab=owner-reports",
      detail: [report.frequency, report.timezone].filter(Boolean).join(" · "),
      status: report.isActive ? "Active" : "Paused",
      next: report.isActive ? timestamp(report.nextRun) : null,
      last: run?.date ?? timestamp(report.lastRun), result: run?.result,
    })
  }
  for (const report of reports) {
    if (!inCompany(report, organizationId, companyId) || ownerIds.has(String(report.id))) continue
    const active = report.isActive ?? report.is_active
    schedules.push({
      key: `report-${report.id}`, owner: "Reports", name: String(report.name ?? "Scheduled report"),
      href: "/reports?tab=scheduled-reports", detail: String(report.frequency ?? ""),
      status: active === true ? "Active" : active === false ? "Paused" : "Unavailable",
      next: active === true ? timestamp(report.nextRun ?? report.next_run) : null,
      last: timestamp(report.lastRun ?? report.last_run),
    })
  }
  return schedules.sort((a, b) => (a.next?.getTime() ?? Infinity) - (b.next?.getTime() ?? Infinity)
    || a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}
