"use client"

import { useMemo } from "react"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { hrLeaveLabels } from "@lumiere/i18n/state-labels"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import { optionalProjection } from "@lumiere/query-hooks/hooks/optional-projection"
import { Badge } from "@lumiere/ui/components/badge"
import type { QueryRows } from "@lumiere/query-hooks/http"
import { hrLeaveStateTag } from "@lumiere/query-hooks/hooks/hr-leave-approval"
import { StatCard, StatCardGrid } from "@lumiere/ui/components/stat-card"
import { CalendarClock, CalendarRange, Coins, FileOutput, Globe2, Plug, TrendingUp } from "lucide-react"
import { hrDateMs } from "./hr-history"

type DeptNode = {
  id: string
  name: string
  managerName: string | null
  employees: Array<{ id: string; name: string; jobTitle: string }>
  children: DeptNode[]
}

function buildOrgTree(
  departments: QueryRows,
  employees: QueryRows,
): DeptNode[] {
  const empById = new Map<string, Record<string, unknown>>()
  for (const e of employees) {
    empById.set(String(e.id), e as Record<string, unknown>)
  }

  const byParent = new Map<string | null, Record<string, unknown>[]>()
  for (const d of departments) {
    const row = d as Record<string, unknown>
    const parentKey =
      row.parentId != null && String(row.parentId).trim() !== ""
        ? String(row.parentId)
        : null
    const bucket = byParent.get(parentKey) ?? []
    bucket.push(row)
    byParent.set(parentKey, bucket)
  }

  const empsByDept = new Map<string, Array<{ id: string; name: string; jobTitle: string }>>()
  for (const e of employees) {
    const row = e as Record<string, unknown>
    if (!row.isActive) continue
    const deptId = row.departmentId != null ? String(row.departmentId) : ""
    if (!deptId) continue
    const bucket = empsByDept.get(deptId) ?? []
    bucket.push({
      id: String(row.id),
      name: String(row.name ?? ""),
      jobTitle: String(row.jobTitle ?? ""),
    })
    empsByDept.set(deptId, bucket)
  }

  function build(parentId: string | null): DeptNode[] {
    const rows = byParent.get(parentId) ?? []
    return rows
      .filter((d) => d.isActive !== false)
      .map((d) => {
        const id = String(d.id)
        const manager =
          d.managerId != null ? empById.get(String(d.managerId)) : undefined
        return {
          id,
          name: String(d.name ?? d.completeName ?? id),
          managerName: manager ? String(manager.name ?? "") : null,
          employees: empsByDept.get(id) ?? [],
          children: build(id),
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  return build(null)
}

function OrgChartRow({ node, depth }: { node: DeptNode; depth: number }) {
  const { t } = useTranslation()
  return (
    <li className="list-none">
      <div
        className="rounded-(--panel-radius) border border-border px-3 py-2 mb-2"
        style={{ marginLeft: depth * 20 }}
      >
        <div className="font-medium">{node.name}</div>
        {node.managerName ? (
          <div className="text-xs text-muted-foreground">
            {t("hr.orgChart.manager")}: {node.managerName}
          </div>
        ) : null}
        {node.employees.length > 0 ? (
          <div className="text-xs text-muted-foreground mt-1">
            {t("hr.orgChart.employeeCount", { count: node.employees.length })}
            <ul className="mt-1 space-y-0.5 pl-3">
              {node.employees.slice(0, 8).map((e) => (
                <li key={e.id}>
                  {e.name}
                  {e.jobTitle ? ` · ${e.jobTitle}` : ""}
                </li>
              ))}
              {node.employees.length > 8 ? (
                <li>+{node.employees.length - 8} more</li>
              ) : null}
            </ul>
          </div>
        ) : null}
      </div>
      {node.children.length > 0 ? (
        <ul>
          {node.children.map((child) => (
            <OrgChartRow key={child.id} node={child} depth={depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

export function OrgChartPanel({
  departments,
  employees,
}: {
  departments: QueryRows
  employees: QueryRows
}) {
  const { t } = useTranslation()
  const tree = useMemo(
    () => buildOrgTree(departments, employees),
    [departments, employees],
  )

  return (
    <div className="space-y-4 p-1">
      <div>
        <h2 className="text-lg font-semibold">{t("hr.orgChart.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("hr.orgChart.description")}</p>
      </div>
      {tree.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("hr.orgChart.emptyMessage")}</p>
      ) : (
        <ul className="rounded-(--panel-radius) border border-border p-(--panel-padding)">
          {tree.map((node) => (
            <OrgChartRow key={node.id} node={node} depth={0} />
          ))}
        </ul>
      )}
    </div>
  )
}

function formatCompEventDate(raw: unknown): string {
  if (raw == null) return "—"
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return String(raw)
  const ms = n > 1e15 ? n / 1000 : n
  return new Date(ms).toLocaleDateString()
}

export function CompensationTimelinePanel({
  contractId,
  events,
}: {
  contractId: string
  events: QueryRows
}) {
  const rows = useMemo(() => {
    return events
      .filter((e) => String((e as Record<string, unknown>).contractId) === contractId)
      .sort((a, b) => {
        const ae = Number((a as Record<string, unknown>).effectiveFrom ?? 0)
        const be = Number((b as Record<string, unknown>).effectiveFrom ?? 0)
        return be - ae
      })
  }, [contractId, events])

  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No compensation changes recorded for this contract yet.
      </p>
    )
  }

  return (
    <ul className="space-y-3">
      {rows.map((row) => {
        const r = row as Record<string, unknown>
        return (
          <li key={String(r.id)} className="rounded-(--panel-radius) border border-border px-3 py-2 text-sm">
            <div className="font-medium">{formatCompEventDate(r.effectiveFrom)}</div>
            <div className="text-muted-foreground">
              Wage: {String(r.wage ?? "—")}
              {r.reason ? ` · ${String(r.reason)}` : ""}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function leaveDate(value: unknown, format: Intl.DateTimeFormat): string | undefined {
  const ms = hrDateMs(value) ?? (typeof value === "string" ? hrDateMs(stbTimestampMicros(value)) : null)
  return ms == null ? undefined : format.format(ms)
}

function approver(value: unknown) {
  const actor = optionalProjection(value)
  const hex = identityHex(actor)
  if (hex) return <code className="text-xs">{hex}</code>
  return typeof actor === "string" ? actor.trim() || undefined : undefined
}

/** The current projected leave is the only evidence available in this sheet. */
export function LeaveApprovalTimelinePanel({
  record,
}: {
  record: Record<string, unknown>
}) {
  const { t, i18n } = useTranslation()
  const locale = formattingLocale(i18n.language)
  const state = hrLeaveStateTag(record.state ?? record.State)
  // Form dates are stored at UTC midnight. A viewer's time zone must not
  // shift the requested dates or change an explicitly requested day count.
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" })
  const created = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "long", timeZone: "UTC" })
  const rawDays = record.numberOfDays ?? record.number_of_days
  const days = typeof rawDays === "number" || typeof rawDays === "string" ? Number(rawDays) : NaN
  const typeId = parseStrictU64(record.leaveTypeId ?? record.leave_type_id)
  const managerId = parseStrictU64(optionalProjection(record.managerId ?? record.manager_id))
  const request = [
    { label: t("hr.leaveRequests.columns.dateFrom"), detail: leaveDate(record.dateFrom ?? record.date_from, day) },
    { label: t("hr.leaveRequests.columns.dateTo"), detail: leaveDate(record.dateTo ?? record.date_to, day) },
    { label: t("hr.leaveRequests.columns.numberOfDays"), detail: Number.isFinite(days) && days > 0
      ? days.toLocaleString(locale, { maximumSignificantDigits: 17 }) : undefined },
    { label: t("hr.leaveRequests.columns.leaveTypeId"), detail: typeId ? `#${typeId}` : undefined },
  ].filter(field => field.detail !== undefined)
  const steps = [
    { label: t("hr.workflow.created"), detail: leaveDate(record.createdAt ?? record.created_at, created) },
    { label: t("hr.orgChart.manager"), detail: managerId ? `#${managerId}` : undefined },
    { label: t("hr.workflow.firstApprover"), detail: approver(record.firstApproverId ?? record.first_approver_id) },
    { label: t("hr.workflow.secondApprover"), detail: approver(record.secondApproverId ?? record.second_approver_id) },
  ]

  return (
    <div className="@container/leave space-y-3 text-sm" data-testid="hr-leave-approval-timeline">
      <div className="space-y-3 rounded-(--panel-radius) border border-border bg-muted/30 p-(--panel-padding)">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">{t("hr.workflow.currentRequest")}</h3>
          {state && <Badge variant="outline">{hrLeaveLabels.label(state, t)}</Badge>}
        </div>
        {request.length > 0 && (
          <dl className="grid grid-cols-2 gap-3 @min-[32rem]/leave:grid-cols-4">
            {request.map(({ label, detail }) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{detail}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {(state === "Validated" || state === "Cancelled") && (
        <p className="rounded-(--panel-radius) border border-border bg-muted/40 px-3 py-2 text-sm" role="note">
          {state === "Cancelled"
            ? t("hr.leaveCancellation.cancelledNote", { defaultValue: "This leave was cancelled. Its original approvals are retained." })
            : t("hr.leaveCancellation.approvedNote", {
                defaultValue: "A manager can cancel approved leave from the leave list while payroll is open. Leave requiring additional approval must follow the approval policy.",
              })}
        </p>
      )}
      <dl className="divide-y divide-border rounded-(--panel-radius) border border-border">
        {steps.map(({ label, detail }) => (
          <div key={label} className="grid gap-1 px-3 py-2 @min-[24rem]/leave:grid-cols-[minmax(8rem,1fr)_3fr]">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 tabular-nums [overflow-wrap:anywhere]">{detail ?? "—"}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export function HrOpsQueuePanel({
  leavesToApprove,
  payslipsToExport,
  hrIntegrationIntentsPending,
  onOpenLeavesToApprove,
  onOpenPayslipsToExport,
}: {
  leavesToApprove: number | null
  payslipsToExport: number
  hrIntegrationIntentsPending?: number
  onOpenLeavesToApprove?: () => void
  onOpenPayslipsToExport?: () => void
}) {
  const { t } = useTranslation()
  return (
    <section className="space-y-3" data-testid="hr-ops-queue-panel">
      <h3 className="text-sm font-semibold text-foreground">
        {t("hr.operations.workQueues", { defaultValue: "Work queues" })}
      </h3>
      <StatCardGrid className="flex-col divide-x-0 divide-y sm:flex-row sm:divide-x sm:divide-y-0">
        {leavesToApprove !== null && (
          <StatCard
            label={t("hr.operations.leavesToApprove", { defaultValue: "Leave requests to approve" })}
            value={leavesToApprove}
            icon={CalendarClock}
            tone="warning"
            onClick={onOpenLeavesToApprove}
            footer={
              onOpenLeavesToApprove
                ? t("hr.operations.openLeavesToApprove", { defaultValue: "Open approval queue" })
                : undefined
            }
            testId="hr-ops-leaves-to-approve"
          />
        )}
        <StatCard
          label={t("hr.operations.payslipsToExport", { defaultValue: "Payslips to export" })}
          value={payslipsToExport}
          icon={FileOutput}
          tone="info"
          onClick={onOpenPayslipsToExport}
          footer={
            onOpenPayslipsToExport
              ? t("hr.operations.openPayslipsToExport", { defaultValue: "View waiting payslips" })
              : undefined
          }
          testId="hr-ops-payslips-to-export"
        />
        <StatCard
          label={t("hr.operations.pendingIntegrations", { defaultValue: "Pending payroll integrations" })}
          value={hrIntegrationIntentsPending ?? 0}
          icon={Plug}
          testId="hr-ops-pending-integrations"
        />
      </StatCardGrid>
    </section>
  )
}

export function HrAdvancedWfmPanel({
  laborCostSnapshots,
  shiftOptJobs,
  globalAssignments,
  capacityForecast,
}: {
  laborCostSnapshots: number
  shiftOptJobs: number
  globalAssignments: number
  capacityForecast: number
}) {
  const { t } = useTranslation()
  return (
    <section className="space-y-3" data-testid="hr-advanced-wfm-panel">
      <h3 className="text-sm font-semibold text-foreground">
        {t("hr.operations.workforcePlanning", { defaultValue: "Workforce planning" })}
      </h3>
      <StatCardGrid>
        <StatCard label={t("hr.operations.laborCostSnapshots", { defaultValue: "Labor cost snapshots" })} value={laborCostSnapshots} icon={Coins} />
        <StatCard label={t("hr.operations.shiftOptJobs", { defaultValue: "Shift optimization jobs" })} value={shiftOptJobs} icon={CalendarRange} />
        <StatCard label={t("hr.operations.globalAssignments", { defaultValue: "Global assignments" })} value={globalAssignments} icon={Globe2} />
        <StatCard label={t("hr.operations.capacityForecast", { defaultValue: "Capacity forecast entries" })} value={capacityForecast} icon={TrendingUp} />
      </StatCardGrid>
    </section>
  )
}
