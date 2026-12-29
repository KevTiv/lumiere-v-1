"use client"

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { accountMoveDetailHref, invoiceRecordPageHref } from "@lumiere/erp-shared/record-links"
import { Button } from "@lumiere/ui/components/button"
import { enumTag } from "@/lib/accounting-post-draft"
import {
  FarmApiError, farmApiPath, farmRequest, farmWrite,
  type Automation, type AutomationKind, type FarmTranslation, type StepCompletion,
} from "./farm-batch-model"
import { FarmSelect, fieldValue } from "./farm-forms"
import { CompanyRecordPicker, type CompanyRecord } from "./job-records"

const mappings = {
  consume: [],
  invoice: [["journalId", "Sale"], ["incomeAccountId", "Income"], ["receivableAccountId", "Receivable"]],
  payroll: [["journalId", "General"], ["expenseAccountId", "Expense"], ["payableAccountId", "Payable"], ["withholdingAccountId", "Liability"]],
} as const

export function readAutomation(data: FormData, step: string, kind: AutomationKind | undefined, t: FarmTranslation) {
  if (!kind) return undefined
  const config: Automation = { kind }
  for (const [field] of mappings[kind]) {
    const value = fieldValue(data, field + "-" + step)
    if (!value && field !== "withholdingAccountId") throw new FarmApiError(t("batchFlow.mapRequired"), 400)
    if (value) config[field] = value
  }
  return config
}

function matches(row: CompanyRecord, role: string) {
  if (role === "Sale" || role === "General") return row.active === true && enumTag(row.type ?? row.type_) === role
  const type = enumTag(row.internalType ?? row.internal_type)
  const group = enumTag(row.internalGroup ?? row.internal_group)
  return row.deprecated === false && (type === role || (!["Receivable", "Payable"].includes(role) && group === role))
}

export function AutomationSetup({ stepKey, companyId, action, onChange }: {
  stepKey: string
  companyId: string
  action?: Automation
  onChange: (automation?: Automation) => void
}) {
  const { t } = useTranslation()
  return <>
    <FarmSelect label={t("batchFlow.onComplete")} name={"action-" + stepKey} value={action?.kind ?? "off"}
      options={[["off", t("batchFlow.off")], ["consume", t("batchFlow.auto_consume")],
        ["invoice", t("batchFlow.auto_invoice")], ["payroll", t("batchFlow.auto_payroll")]]}
      onChange={(kind) => onChange(kind === "off" ? undefined : { kind: kind as AutomationKind })} />
    {action && <div key={action.kind} className="space-y-3 rounded-(--panel-radius) border bg-muted/30 p-(--panel-padding)">
      <p className="text-muted-foreground">{t(`batchFlow.explain_${action.kind}`)}</p>
      {mappings[action.kind].map(([field, role]) => (
        <CompanyRecordPicker key={field} name={field + "-" + stepKey} label={t(`batchFlow.${field}`)}
          companyId={companyId} resource={field === "journalId" ? "account-journals" : "account-accounts"}
          eligible={(row) => matches(row, role)} initial={action[field]} optional={field === "withholdingAccountId"} />
      ))}
    </div>}
  </>
}

export function useAutomationRefresh() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.some((value) => typeof value === "string" &&
        /^(job-records|job-links|hr-payslips|account-|invoices|sale-orders|sales-|stock-|inventory|mrp-|manufacturing)/.test(value)),
    })
  }
}

export function AutomationStatus({ action, companyId, batchId, stepNumber, canRetry, onSaved }: {
  action: NonNullable<StepCompletion["automation"]>
  companyId: string
  batchId: string
  stepNumber: number
  canRetry: boolean
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const refreshERP = useAutomationRefresh()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  if (action.status === "verified") {
    const id = action.resultId
    const href = id && action.kind !== "consume"
      ? action.kind === "invoice" ? invoiceRecordPageHref(id) : accountMoveDetailHref(id)
      : null
    return <p className="text-muted-foreground">
      {href ? <a href={href} className="text-primary underline underline-offset-4">{t(`batchFlow.receipt_${action.kind}`)} #{id}</a>
        : t(`batchFlow.receipt_${action.kind}`)}
    </p>
  }
  async function retry() {
    setBusy(true)
    setError("")
    try {
      await farmRequest(farmApiPath(companyId, `/${batchId}/automation`), farmWrite("POST", { companyId, stepNumber }))
      refreshERP()
      onSaved()
    } catch (caught) {
      setError(caught instanceof FarmApiError ? caught.message : t("batchFlow.unavailable"))
    } finally {
      setBusy(false)
    }
  }
  return <div className="mt-2 space-y-2 rounded-(--panel-radius) border bg-muted/40 p-(--panel-padding)">
    <p role="status">{t(`batchFlow.status_${action.status}`)}</p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {canRetry && <Button size="sm" variant="outline" type="button" disabled={busy} onClick={retry}>
      {busy ? t("batchFlow.loading") : t("batchFlow.retry")}
    </Button>}
  </div>
}
