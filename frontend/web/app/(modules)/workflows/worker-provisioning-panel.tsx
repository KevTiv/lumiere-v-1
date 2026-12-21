"use client"

import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  RefreshCw,
  ServerCog,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Button } from "@lumiere/ui/components/button"
import {
  denialReasonLabel,
  formatMicrosUtc,
  normalizeWorkerProvisioningRows,
  statusLabel,
  summarizeWorkerProvisioning,
  type CompanyWorkerProvisioningRow,
} from "./worker-provisioning-model"

interface Props {
  organizationId: bigint
  companyId: number | null
}

function statusBadgeStyle(status: CompanyWorkerProvisioningRow["status"]): string {
  switch (status) {
    case "enabled":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
    case "disabled":
      return "border-border bg-muted text-muted-foreground"
    case "revoked":
    case "denied":
      return "border-destructive/30 bg-destructive/10 text-destructive"
  }
}

function WorkerCard({ row }: { row: CompanyWorkerProvisioningRow }) {
  const showSetupChecklist = row.status !== "enabled"
  return (
    <article
      className="flex flex-col justify-between gap-4 rounded-xl border bg-card p-4 text-card-foreground"
      aria-label={row.label}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">{row.label}</h3>
            <p className="text-xs text-muted-foreground">
              {row.binaryName} · {row.serviceName}
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeStyle(row.status)}`}
          >
            {row.status === "enabled" ? (
              <ShieldCheck className="size-3.5" />
            ) : row.status === "disabled" ? (
              <CircleDashed className="size-3.5" />
            ) : (
              <ShieldAlert className="size-3.5" />
            )}
            {statusLabel(row.status)}
          </span>
        </div>

        <p className="text-xs text-muted-foreground">{row.scopeNote}</p>

        {row.nonStatutoryOnly && (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
            Non-statutory boundary enforced: internal payroll journal handoffs only.
            Statutory filings and tax submissions are refused.
          </p>
        )}

        {row.lastDenial && (
          <div
            role="status"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs"
          >
            <p className="flex items-center gap-1.5 font-medium text-destructive">
              <AlertTriangle className="size-3.5 shrink-0" />
              {denialReasonLabel(row.lastDenial.reason)}
            </p>
            {row.lastDenial.detail && (
              <p className="mt-1 text-muted-foreground">{row.lastDenial.detail}</p>
            )}
            <p className="mt-1 text-muted-foreground">
              Blocked ({row.lastDenial.trigger}) · {formatMicrosUtc(row.lastDenial.recordedAtMicros)}
            </p>
          </div>
        )}

        {showSetupChecklist && (
          <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3">
            <p className="text-xs font-medium">Company setup prerequisites</p>
            <ul className="space-y-1">
              {row.prerequisites.map((step) => (
                <li
                  key={step.key}
                  className="flex items-start gap-2 text-xs text-muted-foreground"
                >
                  {step.satisfied ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                  ) : (
                    <CircleDashed className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className={step.satisfied ? "text-foreground" : undefined}>
                    {step.label}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-2 border-t pt-3 text-xs">
        <div>
          <dt className="text-muted-foreground">Last receipt</dt>
          <dd className="mt-0.5 font-mono text-[11px] break-all">
            {row.lastReceipt ? row.lastReceipt.receiptId : "No executions yet"}
          </dd>
          {row.lastReceipt && (
            <dd className="text-muted-foreground">
              {formatMicrosUtc(row.lastReceipt.recordedAtMicros)}
              {row.lastReceipt.recoveredFromDowntime ? " · Recovered" : ""}
            </dd>
          )}
        </div>
        <div>
          <dt className="text-muted-foreground">Downtime recovery</dt>
          <dd className="mt-0.5 tabular-nums">
            {row.recovery.pendingCatchupSlots > 0
              ? `${row.recovery.pendingCatchupSlots} slot(s) pending catch-up`
              : `${row.recovery.recoveredReceiptCount} recovered receipt(s)`}
          </dd>
          <dd className="text-muted-foreground">
            Required role: {row.requiredPermission}
          </dd>
        </div>
      </dl>
    </article>
  )
}

export function WorkerProvisioningPanel({ organizationId, companyId }: Props) {
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const canRead =
    permissionsReady !== false &&
    !!currentUser &&
    companyId != null &&
    ["workflow", "workflows", "module:workflow", "module:workflows"].some(
      (resource) => checkPermission(resource, "read").allowed,
    )

  const query = useQuery({
    queryKey: [
      "workflow-worker-provisioning",
      String(organizationId),
      companyId,
      currentUser?.id,
    ],
    queryFn: () =>
      fetchQueryList(
        `/api/query/workflow-worker-provisioning?companyId=${companyId}`,
        "Unable to load company worker provisioning",
      ),
    enabled: canRead,
    retry: false,
    gcTime: 0,
    refetchInterval: 60_000,
  })

  const rows = useMemo(
    () =>
      companyId != null
        ? normalizeWorkerProvisioningRows(
            query.isSuccess ? query.data : [],
            organizationId,
            companyId,
          )
        : [],
    [companyId, organizationId, query.data, query.isSuccess],
  )
  const overview = useMemo(() => summarizeWorkerProvisioning(rows), [rows])

  if (!companyId || !canRead) return null

  return (
    <section aria-label="Company worker provisioning" className="space-y-4 pt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <ServerCog className="size-5 text-primary" />
            Company Worker Provisioning
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Workers stay disabled per company until explicitly provisioned with an active service
            identity and role permission. {overview.enabledCount} of {overview.total} enabled
            {overview.blockedCount > 0 ? ` · ${overview.blockedCount} blocked` : ""}
            {overview.disabledCount > 0 ? ` · ${overview.disabledCount} awaiting setup` : ""}.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          <RefreshCw className={query.isFetching ? "animate-spin" : ""} />
          Refresh workers
        </Button>
      </div>

      {query.isError && (
        <p role="status" className="text-sm text-muted-foreground">
          Live worker provisioning telemetry is unavailable; showing fail-closed setup checklists.
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {rows.map((row) => (
          <WorkerCard key={row.worker} row={row} />
        ))}
      </div>
    </section>
  )
}
