"use client"

import { matchingActions, type ReviewRequest } from "../../lib/reviewed-action-intent"
import { drawerSummary } from "../../lib/reviewed-business-steps"
import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useClaimHumanTask, useDecideHumanTask } from "@lumiere/query-hooks/hooks/approvals"
import { invalidateQueryResources } from "@lumiere/query-hooks/hooks/workflow"
import { Button } from "@lumiere/ui/components/button"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { decideReviewedTask, nextModuleActions, canReview, eligible, moduleActions, readModuleRecord, runModuleStep, type ModuleReview } from "../../lib/reviewed-module-actions"

export default function ReviewedModuleStep({ organizationId, companyId, actorIdentity, modules, request, onRequestHandled }: {
  request?: ReviewRequest; onRequestHandled?: () => void
  organizationId: number; companyId: number; actorIdentity: string; modules: string[]
}) {
  const { currentUser, roles, policies, permissionsReady, checkPermission } = useRBAC()
  const scope = {
    organizationId, companyId, actorIdentity, authorizationKey: JSON.stringify({ currentUser, roles, policies }),
    scope: "finance" as const, view: "eligible" as const,
  }
  const actions = permissionsReady && actorIdentity === currentUser?.id ? moduleActions.filter(action =>
    canReview(action, modules, (key, operation) => checkPermission(key, operation).allowed)) : []
  const panel = useRef<HTMLDetailsElement>(null)
  const [filter, setFilter] = useState("")
  const choices = matchingActions(actions, filter)
  const [selected, setSelected] = useState("")
  const [record, setRecord] = useState("")
  const [input, setInput] = useState("")
  const [fields, setFields] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState(false)
  const [review, setReview] = useState<ModuleReview>()
  const [completed, setCompleted] = useState<ModuleReview>()
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const live = useRef({ active: true, actions, scope })
  live.current = { ...live.current, actions, scope }
  const decide = useDecideHumanTask(organizationId, scope)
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
    setCompleted(undefined)
    setFields({})
    setInput("")
    setChecked(false)
    setMessage("")
  }
  // Keep the existing confirmation mounted while its write is in flight.
  useEffect(() => {
    if (!request || busy || pending.current) return
    const allowed = request.label && actions.some(item => item.label === request.label)
    reset()
    setFilter(request.filter)
    setSelected(allowed ? request.label : "")
    setRecord(allowed ? request.record : "")
    if (panel.current) {
      panel.current.open = true
      panel.current.scrollIntoView({ block: "nearest" })
    }
    onRequestHandled?.()
  }, [request, busy, onRequestHandled, actions])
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
        if (action.decision) {
          await decideReviewedTask(current, allowed, async (taskId, expectedTaskRevision, expectedInstanceRevision, decision) => {
            await decide.mutateAsync({ taskId, companyId, expectedTaskRevision, expectedInstanceRevision, decision: { tag: decision } })
          })
          if (allowed()) {
            reset()
            setMessage(`Verified · ${action.label} · #${id}`)
          }
          return
        }
        const result = await runModuleStep(current, input, allowed, async (taskId, expectedRevision) => {
          await claim.mutateAsync({ taskId, companyId, expectedRevision })
        }, undefined, fields)
        if (allowed()) {
          reset()
          setCompleted(result)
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
  const next = completed && action === completed.action && JSON.stringify(completed.scope) === JSON.stringify(scope)
    ? nextModuleActions(completed, actions) : []
  const style = "min-h-9 w-full rounded-md border bg-background px-2 text-sm"
  const title = current?.row.name ?? current?.row.title ?? current?.row.summary ?? current?.row.workSourceTitle
  return <details ref={panel} className="text-sm" aria-busy={busy}>
    <summary className="cursor-pointer">Review an ERP action</summary>
    <div className="mt-2 space-y-2">
      <p className="text-xs">Type /review and an action in chat, or find one here.</p>
      <input type="search" aria-label="Find ERP actions" placeholder="Search by action or module" className={style}
        value={filter} maxLength={120} disabled={busy}
        onChange={event => { reset(); setFilter(event.target.value); setSelected(""); setRecord("") }} />
      <Select value={action?.label ?? "__none__"} disabled={busy}
        onValueChange={value => { reset(); setFilter(""); setSelected(value === "__none__" ? "" : value); setRecord("") }}>
        <SelectTrigger aria-label="ERP action" className={style}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">{choices.length ? "Choose an action" : "No matching actions"}</SelectItem>
          {Array.from(new Set(choices.map(item => item.module))).sort().map(group =>
            <SelectGroup key={group}>
              <SelectLabel>{group === "farm-batches" ? "Production" : group.replace(/^(.)/, c => c.toUpperCase())}</SelectLabel>
              {choices.filter(item => item.module === group).map(item =>
                <SelectItem key={item.label} value={item.label}>{item.label}</SelectItem>)}
            </SelectGroup>)}
        </SelectContent>
      </Select>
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
          {["projectId", "stageId", "teamId", "employeeId", "fiscalYearId", "journalId", "amount", "balanceStart", "balanceEnd", "unitAmount", "date", "driverId", "warehouseId", "stockLocation", "accountMoveId", "reimbursementMoveId", "partnerId", "currencyId", "amountTotal", "totalAmount", "originalValue", "value", "productId", "productQty", "qtyProduced", "invoiceCount", "workSourceTitle", "dateFrom", "dateTo"].map(field => {
            const value = current.row[field]
            if (typeof value !== "string" && typeof value !== "number") return null
            return <p className="text-xs" key={field}>{field.replace(/[A-Z]/g, letter => " " + letter.toLowerCase())} · {value}</p>
          })}
          {action.resource === "account-moves" && Array.isArray(current.row.lines) &&
            current.row.lines.map(line => <p className="text-xs" key={String(line.id)}>
              Account #{String(line.accountId)} · Debit {String(line.debit)} · Credit {String(line.credit)}
            </p>)}
          {action.to === "toclose" && eligible(current) && <p>Record {Number(current.row.productQty) - Number(current.row.qtyProduced)} units produced.</p>}
          {action.decision && <p>Confirm the decision for this task and the linked source document.</p>}
          {action.resource === "pos-sessions" && <p>{drawerSummary(current.row)}</p>}
          {eligible(current) ? <>
            {action.controls?.map(([key,label,kind]) => <label key={key} className="block text-xs">{label}
              <input className={style} value={fields[key] ?? ""} disabled={busy} maxLength={200}
                type={kind === "date" ? "date" : "text"} inputMode={kind === "id" ? "numeric" : kind === "amount" ? "decimal" : "text"}
                onChange={event => { setFields({ ...fields, [key]: event.target.value }); setChecked(false) }} />
            </label>)}
            <label className="flex items-start gap-2">
              <input type="checkbox" disabled={busy} checked={checked} onChange={event => setChecked(event.target.checked)} />
              {action.input ? `I authorize the change to “${input.trim() || "the new value"}”.` :
                `I authorize “${action.label}” for record #${current.id}.`}
            </label>
            <Button type="button" size="sm" disabled={busy || !checked || (!!action.input && !input.trim()) || action.controls?.some(([key]) => !fields[key]?.trim())}
              onClick={() => void run(true)}>{action.label}</Button>
          </> : <p>This action is unavailable in the current state.</p>}
        </>}
      </>}
      {next.length > 0 && <div className="space-y-1">
        <p>Continue with record #{record}</p>
        {next.map(step => <Button key={step.label} type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => { reset(); setSelected(step.label) }}>{step.label}</Button>)}
      </div>}
      {message && <p role="status" className="break-words">{message}</p>}
    </div>
  </details>
}
