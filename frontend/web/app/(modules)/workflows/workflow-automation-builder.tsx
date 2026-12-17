"use client"

import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { decodeOperationDispatch } from "@lumiere/api-client"
import { executeOperationWithCanonicalReadback, resolveUniqueRow } from "@lumiere/query-hooks/hooks/operation-effect"
import { apiFetch, fetchQueryList } from "@lumiere/query-hooks/http"
import { useSettingsRoles } from "@lumiere/query-hooks/hooks/auth"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { usePermission } from "@lumiere/ui/lib/rbac-context"
import { enumTag, versionStatusTag } from "@/lib/workflow-enum"
import { designCommand, matchesSavedDesign, models, type Draft, type Model } from "./workflow-design"
import { inCompany, type CompanyScope, type WireInteger } from "./workflow-read-rows"
import dynamic from "next/dynamic"

const WorkflowDesigner = dynamic(() => import("./workflow-designer").then(mod => mod.WorkflowDesigner), { ssr: false })

type SubjectRow = CompanyScope & {
  id: WireInteger
  name?: string
  reference?: string
  ref?: string
  clientOrderRef?: string
  origin?: string
  state?: unknown
  amountTotal?: number | string
  amount_total?: number | string
  amount?: number | string
  currencyId?: WireInteger
  currency_id?: WireInteger
}

export async function workflowRecordChoices(organizationId: bigint, companyId: number, model: Model) {
  const rows: SubjectRow[] = await fetchQueryList(`/api/query/${models[model].resource}`, "Unable to load records")
  return rows.filter(r => inCompany(r, organizationId, companyId) && Number.isSafeInteger(Number(r.id)))
    .map(r => ({
      id: String(r.id),
      name: String(r.name || r.reference || r.ref || r.clientOrderRef || r.origin || `${models[model].label} #${r.id}`),
      state: enumTag(r.state),
      amount: String(r.amountTotal ?? r.amount_total ?? r.amount ?? ""),
      currencyId: String(r.currencyId ?? r.currency_id ?? ""),
    }))
}

export function WorkflowAutomationBuilder({ actorId, organizationId, companyId, initial, editable, onClose, onSaved }: {
  actorId: string
  organizationId: bigint
  companyId: number
  initial: Draft
  editable: boolean
  onClose: () => void
  onSaved: (row: { id: string }) => void
}) {
  const scope = `${actorId}:${organizationId}:${companyId}`
  const activeScope = useRef<string | null>(null)
  useEffect(() => {
    activeScope.current = scope
    return () => { activeScope.current = null }
  }, [scope])
  const roles = useSettingsRoles(organizationId)
  const currencies = useCurrencies()
  const client = useQueryClient()
  const canSchedule = usePermission("workflow_instance", "create").allowed
  const canDispatch = usePermission("workflow_outbox", "create").allowed && canSchedule
  const canWriteOrder = usePermission("purchase_order", "write").allowed
  const canReadOrder = usePermission(models.purchase_order.resource, "read").allowed
  const canReadStock = usePermission("stock_quant", "read").allowed
  const canReadSales = usePermission(models.sale_order.resource, "read").allowed
  const currencyChoices = currencies.isError ? [] : (currencies.data ?? []).flatMap(row => {
    const code = String(row.code)
    const scale = Number(row.decimalPlaces ?? row.decimal_places)
    return /^[A-Z]{3}$/.test(code) && Number.isInteger(scale) && scale >= 0 && scale <= 18
      ? [{ id: String(row.id), code, scale }] : []
  })
  async function save(draft: Draft) {
    if (activeScope.current !== scope) throw new Error("Company changed. Reopen the designer.")
    const command = designCommand(companyId, draft)
    const inScope = (row: CompanyScope) => inCompany(row, organizationId, companyId)
    const result = await executeOperationWithCanonicalReadback({
      resolveBeforeDispatch: false,
      dispatch: async () => decodeOperationDispatch(await apiFetch("/api/operations/erp.save_workflow_design", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-lumiere-organization-id": String(organizationId) },
        body: JSON.stringify(command),
      }), "Could not save this draft. Check your access and revision."),
      resolveEffect: async () => {
        if (activeScope.current !== scope) return null
        const [workflows, versions] = await Promise.all([
          fetchQueryList("/api/query/workflows", "Could not verify the saved workflow"),
          fetchQueryList("/api/query/workflow-versions", "Could not verify the draft revision"),
        ])
        const workflow = resolveUniqueRow(workflows, w => inScope(w)
          && w.workflowKey === command.params.workflow_key && w.model === draft.model)
        if (!workflow) return null
        const row = resolveUniqueRow(versions, v => inScope(v) && String(v.workflowId) === String(workflow.id)
          && (draft.versionId === null || String(v.id) === String(draft.versionId))
          && Number(v.draftRevision) === draft.revision + 1
          && versionStatusTag(v.status) === "Draft" && v.name === command.params.name
          && matchesSavedDesign(draft, v.metadata))
        return row ? { resource: "workflow-versions", id: String(row.id) } : null
      },
      afterDispatch: async () => {
        await Promise.all(["workflows", "workflow-versions", "workflow-nodes", "workflow-edges"].map(resource =>
          client.invalidateQueries({ queryKey: [resource, String(organizationId)] })))
      },
    })
    if (result.kind === "rejected") throw result.error
    if (result.kind === "outcome-unknown") throw new Error("Save could not be verified. Check Versions before trying again.")
    if (activeScope.current !== scope) return
    onSaved({ id: result.ref.id })
  }

  return <WorkflowDesigner initial={initial} roles={roles.isError ? [] : roles.data ?? []}
    actorId={actorId} canDispatch={canDispatch} currencies={currencyChoices}
    canPurchase={canSchedule && canReadOrder && canWriteOrder}
    canStock={canSchedule && canReadStock && canReadSales}
    scope={scope} loadRecords={model => workflowRecordChoices(organizationId, companyId, model)} canSchedule={canSchedule}
    onClose={onClose} onSave={editable ? save : undefined} />
}
