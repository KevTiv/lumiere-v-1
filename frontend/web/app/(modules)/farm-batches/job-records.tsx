"use client"

import { useContext, useId, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { enumTag } from "@/lib/accounting-post-draft"
import { useQuery } from "@tanstack/react-query"
import { Label } from "@lumiere/ui/components/label"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import {
  invoiceRecordPageHref, manufacturingOrderRecordPageHref, moduleTabHref, projectRecordPageHref,
  purchaseOrderRecordPageHref, saleOrderRecordPageHref, stockTransferRecordPageHref,
} from "@lumiere/erp-shared/record-links"
import { FarmFormChangeContext, FarmSelect } from "./farm-forms"
import { farmRecordId, farmRequest, jobSources, type AutomationKind, type JobSource, type FarmTranslation } from "./farm-batch-model"

const resources = {
  payslip: ["payslips", "/hr?tab=payslips", (id: string) => moduleTabHref("hr", "payslips", { id })],
  purchase: ["purchase-orders", "/purchasing?tab=orders", purchaseOrderRecordPageHref],
  sale: ["sale-orders", "/sales?tab=orders", saleOrderRecordPageHref],
  invoice: ["account-moves", "/accounting?tab=invoices", invoiceRecordPageHref],
  transfer: ["stock-pickings", "/inventory?tab=transfers", stockTransferRecordPageHref],
  manufacturing: ["mrp-productions", "/manufacturing?tab=orders", manufacturingOrderRecordPageHref],
  project: ["projects", "/projects", projectRecordPageHref],
  task: ["tasks", "/projects?tab=tasks", (id: string) => moduleTabHref("projects", "tasks", { id })],
  timesheet: ["timesheets", "/projects?tab=timesheets", (id: string) => moduleTabHref("projects", "timesheets", { id })],
} as const

export interface CompanyRecord {
  id?: string | number
  companyId?: string | number
  company_id?: string | number
  name?: string
  origin?: string
  reference?: string
  number?: string
  description?: string
  code?: string
  state?: unknown
  validationStatus?: unknown
  validation_status?: unknown
  moveRawIds?: unknown
  move_raw_ids?: unknown
  bomId?: string | number
  bom_id?: string | number
  invoiceStatus?: unknown
  invoice_status?: unknown
  accountMoveId?: string | number
  account_move_id?: string | number
  exportIntentId?: string | number
  export_intent_id?: string | number
  active?: boolean
  type?: unknown
  type_?: unknown
  internalType?: unknown
  internal_type?: unknown
  internalGroup?: unknown
  internal_group?: unknown
  deprecated?: boolean
}

export function sourceOptions(t: FarmTranslation) {
  return [
    ["none", t("batchFlow.noSource")] as const,
    ...jobSources.map((key) => [key, t(`batchFlow.source_${key}`)] as const),
  ]
}

export function JobRecordLink({ source, id }: { source: JobSource; id?: string }) {
  const { t } = useTranslation()
  const [, workspace, href] = resources[source]
  return (
    <a className="block text-sm text-primary underline underline-offset-4" href={id ? href(id) : workspace}>
      {t(`batchFlow.source_${source}`)}{id && " #" + id}
    </a>
  )
}

function eligibleTarget(row: CompanyRecord, kind?: AutomationKind) {
  const state = enumTag(row.state).toLowerCase()
  if (kind === "consume") {
    const raw = row.moveRawIds ?? row.move_raw_ids
    return ["progress", "toclose"].includes(state) && !!(row.bomId ?? row.bom_id) && Array.isArray(raw) && !raw.length
  }
  if (kind === "invoice") return ["sale", "done"].includes(state) && enumTag(row.invoiceStatus ?? row.invoice_status) !== "Invoiced"
  if (kind === "payroll") return state === "verify" && !(row.accountMoveId ?? row.account_move_id)
    && !(row.exportIntentId ?? row.export_intent_id)
  return true
}

export function JobRecordField({ required, companyId, action }: { required?: JobSource; companyId: string; action?: AutomationKind }) {
  const { t } = useTranslation()
  const [source, setSource] = useState(required)
  const mark = useContext(FarmFormChangeContext)
  return <>
    {required
      ? <input type="hidden" name="source" value={required} />
      : <FarmSelect label={t("batchFlow.attach")} name="source" value={source ?? "none"}
          onChange={(v) => { setSource(jobSources.find((key) => key === v)); mark?.() }} options={sourceOptions(t)} />}
    {source && <CompanyRecordPicker key={source} resource={resources[source][0]} companyId={companyId}
      name="recordId" label={action === "consume" ? t("batchFlow.activeOrder") : t(`batchFlow.source_${source}`)}
      eligible={(row) => eligibleTarget(row, action)} />}
  </>
}

// Use the same authorized list as the source module. The server verifies company,
// state and permissions again at completion, independently of this list.
export function CompanyRecordPicker({ resource, companyId, name, label, initial = "", eligible, optional }: {
  resource: string
  companyId: string
  name: string
  label: string
  initial?: string
  eligible: (row: CompanyRecord) => boolean
  optional?: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const { identity, organizationId } = useErpSession()
  const mark = useContext(FarmFormChangeContext)
  const [value, setValue] = useState(initial)
  const records = useQuery({
    queryKey: ["job-records", identity, organizationId, companyId, resource],
    queryFn: ({ signal }) => farmRequest<CompanyRecord[]>("/api/query/" + resource + "?companyId=" + companyId, { signal }),
    retry: false,
    gcTime: 0,
  })
  const options = (records.data ?? []).flatMap((row) => {
    const key = String(row.id)
    if (!farmRecordId(key) || (typeof row.id === "number" && !Number.isSafeInteger(row.id))
        || String(row.companyId ?? row.company_id) !== companyId || !eligible(row)) return []
    const name = [row.name, row.origin, row.reference, row.number, row.description]
      .find((candidate) => typeof candidate === "string" && candidate.trim())
    const state = row.state ?? row.validationStatus ?? row.validation_status
    const status = typeof state === "string" ? state : (state && typeof state === "object" && "tag" in state ? state.tag : null)
    return [{ value: key, label: ["#" + key, row.code, name, typeof status === "string" && status].filter(Boolean).join(" · ") }]
  })
  if (optional) options.unshift({ value: "", label: t("batchFlow.off") })
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <RecordPicker id={id} value={value} onChange={(v) => { setValue(v); mark?.() }}
        options={options} placeholder={t("batchFlow.choose")} searchPlaceholder={t("batchFlow.choose")}
        loadingText={records.isPending ? t("batchFlow.loading") : undefined}
        errorText={records.isError ? t("batchFlow.unavailable") : undefined} emptyText={t("batchFlow.empty")} />
      <input type="hidden" name={name} value={value} />
    </div>
  )
}
