"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpRight, CalendarClock, ChevronRight, RefreshCw, Search } from "lucide-react"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { useOwnerReportSchedules } from "@lumiere/query-hooks/hooks/owner-reports"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { scheduleInventory, type Schedule } from "./workflow-schedules-model"
import { WorkerProvisioningPanel } from "./worker-provisioning-panel"
import type { WorkflowInstanceRow, WorkflowVersionRow } from "./workflow-read-rows"

interface Props {
  organizationId: bigint
  companyId: number | null
  versions: readonly WorkflowVersionRow[]
  versionsReady: boolean
  instances: readonly WorkflowInstanceRow[]
  instancesReady: boolean
  onOpenVersion: (row: WorkflowVersionRow) => void
}

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC",
})

function Time({ value }: { value: Date | null }) {
  return value ? <time className="tabular-nums" dateTime={value.toISOString()}>{timeFormat.format(value)}</time> : <>—</>
}

function ScheduleRow({ item, onOpenVersion }: { item: Schedule; onOpenVersion: Props["onOpenVersion"] }) {
  const { version } = item
  const active = item.status === "Active" || item.status === "Pending"
  const contents = <>
    <span className="min-w-0 col-span-2 pe-6 md:col-span-1 md:pe-0">
      <span className="block truncate font-medium">{item.name}</span>
      <span className="mt-1 block break-words text-xs text-muted-foreground">{item.detail}</span>
    </span>
    <span>{item.owner}</span>
    <span className="flex items-center gap-2">
      <span aria-hidden className={`size-2 rounded-full ${active ? "bg-success" : "bg-muted-foreground/50"}`} />
      {item.status}
    </span>
    <span>
      <span className="mb-1 block text-xs text-muted-foreground md:hidden">Next run · UTC</span>
      <Time value={item.next} />
    </span>
    <span>
      <span className="mb-1 block text-xs text-muted-foreground md:hidden">Latest run · UTC</span>
      <Time value={item.last} />
      {item.result && <span className="mt-1 block text-xs capitalize text-muted-foreground">{item.result}</span>}
    </span>
    {item.version ? <ChevronRight className="size-4" /> : <ArrowUpRight className="size-4" />}
  </>
  const style = "grid w-full grid-cols-[1fr_1fr] items-center gap-3 px-4 py-4 text-start text-sm outline-offset-[-2px] hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring md:grid-cols-[minmax(0,2fr)_1fr_1fr_1.4fr_1.4fr_1rem] [&>svg]:absolute [&>svg]:end-4 [&>svg]:top-4 [&>svg]:text-muted-foreground md:[&>svg]:static"
  return <li className="relative">
    {version
      ? <button type="button" className={style} onClick={() => onOpenVersion(version)}>{contents}</button>
      : item.href && <Link className={style} href={item.href} prefetch={false}>{contents}</Link>}
  </li>
}

const filters = ["All", "Workflow schedules", "Module jobs", "Next 24 hours"] as const

export function WorkflowSchedules({ organizationId, companyId, versions, versionsReady, instances, instancesReady, onOpenVersion }: Props) {
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<typeof filters[number]>("All")
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const client = useQueryClient()
  const canRead = permissionsReady !== false && !!currentUser && companyId != null
    && ["workflow", "workflows", "module:workflow", "module:workflows"].some(resource => checkPermission(resource, "read").allowed)
  const scope = [String(organizationId), companyId, currentUser?.id, currentUser?.roles]
  const jobs = useQuery({
    queryKey: ["workflow-module-schedules", ...scope],
    queryFn: () => fetchQueryList(`/api/query/workflow-module-schedules?companyId=${companyId}`, "Unable to load module schedules"),
    enabled: canRead, retry: false, gcTime: 0, refetchInterval: 60_000,
  })
  const canReadReports = canRead && ["scheduled_report", "scheduled-reports", "module:analytics"]
    .some(resource => checkPermission(resource, "read").allowed)
  const reports = useQuery({
    queryKey: ["scheduled-reports", ...scope],
    queryFn: () => fetchQueryList(`/api/query/scheduled-reports?companyId=${companyId}`, "Unable to load reports"),
    enabled: canReadReports, retry: false, gcTime: 0,
  })
  const canReadOwners = canRead && checkPermission("report", "read").allowed
  const owners = useOwnerReportSchedules(organizationId, canReadOwners ? companyId ?? undefined : undefined)
  const now = useMemo(() => new Date(), [jobs.dataUpdatedAt, versions])
  const inventory = useMemo(() => canRead && companyId != null ? scheduleInventory({
    organizationId, companyId, now,
    versions: versionsReady ? versions : [],
    instances: instancesReady ? instances : [],
    jobs: jobs.isSuccess ? jobs.data : [],
    reports: canReadReports && reports.isSuccess ? reports.data : [],
    ownerReports: canReadOwners && owners.isSuccess ? owners.data : undefined,
  }) : [], [canRead, organizationId, companyId, now, versionsReady, versions, instancesReady, instances,
    jobs.isSuccess, jobs.data, canReadReports, reports.isSuccess, reports.data, canReadOwners, owners.isSuccess, owners.data])

  if (!companyId) return <p role="status">Select a company to review its schedules.</p>
  if (permissionsReady === false) return <p role="status">Checking access…</p>
  if (!canRead) return <p role="status">Workflow read access is required.</p>

  const sources = [jobs, ...(canReadReports ? [reports] : []), ...(canReadOwners ? [owners] : [])]
  const loading = sources.some(source => source.isLoading)
  const refreshing = sources.some(source => source.isFetching)
  const partial = sources.some(source => source.isError) || !versionsReady || !instancesReady
  const truncated = jobs.isSuccess && jobs.data.some(row => row.truncated === true)
  const refresh = () => {
    for (const source of sources) void source.refetch()
    for (const resource of ["workflows", "workflow-versions", "workflow-instances"]) {
      void client.invalidateQueries({ queryKey: [resource, String(organizationId)] })
    }
  }
  const matches = (item: Schedule, group: typeof filters[number]) => {
    if (group === "Workflow schedules") return !!item.version
    if (group === "Module jobs") return !!item.href
    if (group === "Next 24 hours") return !!item.next && item.next >= now && item.next.getTime() < now.getTime() + 86_400_000
    return true
  }
  const term = query.trim().toLowerCase()
  const visible = inventory.filter(item => matches(item, filter) &&
    [item.name, item.detail, item.owner, item.status].some(value => value.toLowerCase().includes(term)))

  return <section aria-label="Scheduled jobs" className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold"><CalendarClock className="size-5 text-primary" />Schedules</h2>
        <p className="mt-1 text-sm text-muted-foreground">Next and latest runs are shown in UTC. Select a schedule to open its version or source module.</p>
      </div>
      <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
        <RefreshCw className={refreshing ? "animate-spin" : ""} />Refresh
      </Button>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Filter schedules">
        {filters.map(group => <Button key={group} size="sm" variant={filter === group ? "secondary" : "ghost"}
          aria-pressed={filter === group} onClick={() => setFilter(group)}>
          {group}<span className="text-xs tabular-nums text-muted-foreground">{inventory.filter(item => matches(item, group)).length}</span>
        </Button>)}
      </div>
      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label="Search schedules" placeholder="Search schedules" className="ps-9" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
    </div>
    {partial && !loading && <p role="status" className="text-sm text-muted-foreground">Some schedules or run details are unavailable. Refresh to try again.</p>}
    {truncated && <p role="status" className="text-sm text-muted-foreground">Showing up to 250 pending jobs per module. Open the source module to review the full list.</p>}
    <div className="overflow-hidden rounded-(--panel-radius) border bg-card text-card-foreground">
      <div className="hidden grid-cols-[minmax(0,2fr)_1fr_1fr_1.4fr_1.4fr_1rem] gap-3 border-b bg-muted/40 px-4 py-3 text-xs font-medium text-muted-foreground md:grid">
        <span>Schedule</span><span>Managed by</span><span>Status</span><span>Next run · UTC</span><span>Latest run · UTC</span>
      </div>
      <ul className="divide-y">
        {visible.map(item => <ScheduleRow key={item.key} item={item} onOpenVersion={onOpenVersion} />)}
      </ul>
      {loading || !visible.length ? <p role="status" className="p-6 text-center text-sm text-muted-foreground">
        {loading ? "Loading schedules…" : partial && !inventory.length ? "No schedule data available." : inventory.length
          ? "No schedules match these filters." : "No visible schedules for this company."}
      </p> : null}
    </div>
    <WorkerProvisioningPanel organizationId={organizationId} companyId={companyId} />
  </section>
}
