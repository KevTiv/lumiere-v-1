"use client"

import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useClaimHumanTask } from "@lumiere/query-hooks/hooks/approvals"
import { invalidateQueryResources } from "@lumiere/query-hooks/hooks/workflow"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { canReview, eligible, moduleActions, readModuleRecord, runModuleStep, type ModuleReview } from "../../lib/reviewed-module-actions"

export default function ReviewedModuleStep({ organizationId, companyId, actorIdentity, modules }: {
  organizationId: number; companyId: number; actorIdentity: string; modules: string[]
}) {
  const { currentUser, roles, policies, permissionsReady, checkPermission } = useRBAC()
  const scope = {
    organizationId, companyId, actorIdentity, authorizationKey: JSON.stringify({ currentUser, roles, policies }),
    scope: "finance" as const, view: "eligible" as const,
  }
  const actions = permissionsReady && actorIdentity === currentUser?.id ? moduleActions.filter(action =>
    canReview(action, modules, (key, operation) => checkPermission(key, operation).allowed)) : []
  const [selected, setSelected] = useState("")
  const [record, setRecord] = useState("")
  const [input, setInput] = useState("")
  const [checked, setChecked] = useState(false)
  const [review, setReview] = useState<ModuleReview>()
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const live = useRef({ active: true, actions, scope })
  live.current = { ...live.current, actions, scope }
  const claim = useClaimHumanTask(organizationId, scope)
  const qc = useQueryClient()
  useEffect(() => {
    live.current.active = true
    return () => { live.current.active = false }
  }, [])

  const action = actions.find(item => item.label === selected)
  const current = review && action === review.action &&
    JSON.stringify(review.scope) === JSON.stringify(scope) ? review : undefined
  function reset() {
    setReview(undefined)
    setInput("")
    setChecked(false)
    setMessage("")
  }
  async function run(submit: boolean) {
    if (!action || pending.current) return
    const allowed = () => live.current.active && live.current.actions.includes(action) &&
      JSON.stringify(live.current.scope) === JSON.stringify(scope)
    pending.current = true
    setBusy(true)
    try {
      const id = parseStrictU64(record)
      if (!id) throw new Error("Enter a positive record ID.")
      if (submit) {
        if (!current || !checked || current.id !== id) throw new Error("Review this record first.")
        const result = await runModuleStep(current, input, allowed, async (taskId, expectedRevision) => {
          await claim.mutateAsync({ taskId, companyId, expectedRevision })
        })
        if (allowed()) {
          reset()
          setMessage(`Verified · ${action.label} · #${id} · ${action.field} = ${result.value}`)
        }
      } else {
        reset()
        const result = await readModuleRecord(action, id, scope)
        if (allowed()) setReview(result)
      }
    } catch (error) {
      reset()
      setMessage(error instanceof Error ? error.message : "The outcome is unconfirmed. Review the record again.")
    } finally {
      if (submit) void invalidateQueryResources(qc, BigInt(organizationId), [action.resource])
      pending.current = false
      setBusy(false)
    }
  }
  if (!actions.length) return null
  const style = "min-h-9 w-full rounded-md border bg-background px-2 text-sm"
  const title = current?.row.name ?? current?.row.title ?? current?.row.summary ?? current?.row.workSourceTitle
  return <details className="text-sm" aria-busy={busy}>
    <summary className="cursor-pointer">Review an ERP action</summary>
    <div className="mt-2 space-y-2">
      <select aria-label="ERP action" className={style} value={action?.label ?? ""} disabled={busy}
        onChange={event => { reset(); setSelected(event.target.value); setRecord("") }}>
        <option value="">Choose an action</option>
        {actions.map(item => <option key={item.label} value={item.label}>{item.label}</option>)}
      </select>
      {action && <>
        <label className="block text-xs">{action.resource} · Record ID
          <input className={style} inputMode="numeric" value={record} disabled={busy}
            onChange={event => { reset(); setRecord(event.target.value) }} />
        </label>
        {current && eligible(current) && action.input && <label className="block text-xs">{action.input}
          <input className={style} value={input} maxLength={120} disabled={busy}
            onChange={event => { setInput(event.target.value); setChecked(false) }} />
        </label>}
        <Button type="button" size="sm" variant="outline" disabled={busy || !record} onClick={() => void run(false)}>
          Review record
        </Button>
        {current && <>
          <p>Organization #{organizationId}{action.organizationOnly ? " · Shared across the organization" : ` · Company #${companyId}`}</p>
          <p className="break-words">#{String(current.id)} {typeof title === "string" && title} · {action.field} · {current.value || "empty"}</p>
          {["partnerId", "currencyId", "amountTotal", "totalAmount", "originalValue", "value", "productId", "productQty", "dateFrom", "dateTo"].map(field => {
            const value = current.row[field]
            if (typeof value !== "string" && typeof value !== "number") return null
            return <p className="text-xs" key={field}>{field.replace(/[A-Z]/g, letter => " " + letter.toLowerCase())} · {value}</p>
          })}
          {eligible(current) ? <>
            <label className="flex items-start gap-2">
              <input type="checkbox" disabled={busy} checked={checked} onChange={event => setChecked(event.target.checked)} />
              {action.input ? `I authorize the change to “${input.trim() || "the new value"}”.` :
                `I authorize “${action.label}” for record #${current.id}.`}
            </label>
            <Button type="button" size="sm" disabled={busy || !checked || (!!action.input && !input.trim())}
              onClick={() => void run(true)}>{action.label}</Button>
          </> : <p>This action is unavailable in the current state.</p>}
        </>}
      </>}
      {message && <p role="status" className="break-words">{message}</p>}
    </div>
  </details>
}
