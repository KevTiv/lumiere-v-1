"use client"

import { useState } from "react"
import { CheckCircle2, ChevronRight, RotateCcw } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { amountMinor, amountText, needsApproval, previewNext, type Draft } from "./workflow-design"
import { Field, selectClass, useRecordChoices, type DesignerOptions } from "./workflow-inspector"

export interface Preview {
  selected: string
  path: string[]
  outcomes: Record<string, "approved" | "rejected">
  sample?: string
}

export function startPreview(draft: Draft): Preview {
  return { selected: draft.purchase_gate ? "condition" : draft.steps[0]!.key, path: ["start"], outcomes: {} }
}

function PurchasePreview({ draft, options, advance }: {
  draft: Draft
  options: DesignerOptions
  advance: (target: string, sample: string) => void
}) {
  const gate = draft.purchase_gate!
  const { currencies } = options
  const records = useRecordChoices("purchase_order", options, true)
  const [recordId, chooseRecord] = useState("")
  const [exampleCode, chooseCurrency] = useState(gate.currency)
  const [example, setExample] = useState("")
  const order = records.isError ? undefined : records.data?.find(row => row.id === recordId)
  const currency = currencies.find(row => recordId ? row.id === order?.currencyId : row.code === exampleCode)
  const amount = recordId ? order?.amount ?? "" : example
  const minor = currency ? amountMinor(amount, currency.scale) : -1
  const required = currency && minor >= 0 ? needsApproval(gate, minor, currency.code) : undefined
  return <>
    <p className="font-medium">Check purchase total</p>
    <Field label="Preview input">
      <select className={selectClass} value={recordId} onChange={event => chooseRecord(event.target.value)}>
        <option value="">Example amount</option>
        {!records.isError && records.data?.map(record => <option key={record.id} value={record.id}>{record.name}</option>)}
      </select>
    </Field>
    {(records.isError || records.data?.length === 0) && <p className="text-xs text-muted-foreground">No orders available to preview. Enter an example amount.</p>}
    <div className="grid grid-cols-[6rem_1fr] gap-3">
      <Field label="Currency">
        <select className={selectClass} disabled={!!recordId} value={currency?.code ?? ""} onChange={event => chooseCurrency(event.target.value)}>
          {!currency && <option value="">—</option>}
          {currencies.map(row => <option key={row.id} value={row.code}>{row.code}</option>)}
        </select>
      </Field>
      <Field label="Order total">
        <Input disabled={!!recordId} inputMode="decimal" maxLength={32} placeholder="7500" value={amount} onChange={event => setExample(event.target.value)} />
      </Field>
    </div>
    {required !== undefined && currency ?
      <>
        <p className="rounded-lg bg-muted p-3 text-xs">{required
          ? currency.code !== gate.currency ? "Approval required for other currencies." : "Above the threshold. Approval required."
          : "At or below the threshold. Confirmation proceeds without extra approval."}</p>
        <Button onClick={() => advance(required ? draft.steps[0]!.key : "confirm", currency.code + " " + amountText(minor, currency.scale))}>
          {required ? "Request approval" : "Continue"}<ChevronRight />
        </Button>
      </> : amount || recordId ? <p role="alert" className="text-xs text-destructive">Check the total and currency precision.</p> : null}
  </>
}

export function PreviewInspector({ draft, options, preview, update }: {
  draft: Draft; options: DesignerOptions; preview: Preview; update: (next: Preview) => void
}) {
  const { selected, path, outcomes } = preview
  const index = draft.steps.findIndex(s => s.key === selected)
  const step = draft.steps[index]
  const advance = (target: string, sample?: string, decision?: "approved" | "rejected") => update({
    selected: target, path: [...path, selected], sample: sample ?? preview.sample,
    outcomes: decision ? { ...outcomes, [selected]: decision } : outcomes,
  })
  const finishStep = (reject = false) => {
    const target = draft.purchase_gate && !reject ? "confirm" : draft.steps[previewNext(draft.steps, index, reject)]?.key ?? "end"
    advance(target, undefined, step?.kind === "Approval" ? reject ? "rejected" : "approved" : undefined)
  }
  const names: Record<string, string> = {
    start: draft.sales_shortage ? "Primary warehouse shortfall" : draft.schedule?.subject_id === 0 ? "Overdue invoice" : "Start",
    condition: "Order total · " + preview.sample,
    confirm: "Confirm purchase order",
  }
  return <div className="space-y-4">
    <h3 className="font-semibold">Path preview</h3>
    <p className="text-xs leading-relaxed text-muted-foreground">Walk through a single run without creating tasks, starting timers or changing records.</p>
    <ol className="space-y-2 border-b pb-4 text-xs text-muted-foreground">
      {path.map(key => <li key={key} className="flex items-center gap-2">
        <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        {names[key] ?? draft.steps.find(s => s.key === key)?.name}{outcomes[key] && " · " + outcomes[key]}
      </li>)}
    </ol>
    {selected === "condition" && <PurchasePreview draft={draft} options={options} advance={advance} />}
    {step && <>
      <p className="font-medium">{step.name}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => finishStep()}>{step.kind === "Delay" ? `Skip ${step.delay_minutes} min` : step.kind === "Approval" ? "Approve" : "Complete"}<ChevronRight /></Button>
        {step.kind === "Approval" && <Button variant="outline" onClick={() => finishStep(true)}>Reject</Button>}
      </div>
    </>}
    {selected === "confirm" && <>
      <p className="font-medium">The order would proceed to confirmation.</p>
      <Button onClick={() => advance("end")}>Finish preview<ChevronRight /></Button>
    </>}
    {selected === "end" && <>
      <p className="font-medium">{draft.purchase_gate && !path.includes("confirm") ? "Rejected. The order stays unconfirmed." : "Run finished"}</p>
      <Button variant="outline" onClick={() => update(startPreview(draft))}><RotateCcw />Restart preview</Button>
    </>}
  </div>
}
