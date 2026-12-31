"use client"

import { useState } from "react"
import { CheckCircle2, ChevronRight, RefreshCw } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { amountField, amountMinor, amountText, conditionMatches, eventLabels, needsApproval, previewNext, stateLabels, type Draft, type Step } from "./workflow-design"
import { Field, Choice, useRecordChoices, type DesignerOptions } from "./workflow-inspector"

export interface Preview {
  selected: string
  path: string[]
  outcomes: Record<string, "approved" | "rejected">
  sample?: string
  input?: PreviewInput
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
    <Choice label="Preview input" value={recordId} onChange={chooseRecord}
      options={[{ value: "", label: "Example amount" }, ...(records.isError ? [] : records.data ?? []).map(row => ({ value: row.id, label: row.name }))]} />
    {(records.isError || records.data?.length === 0) && <p className="text-xs text-muted-foreground">No orders available to preview. Enter an example amount.</p>}
    <div className="grid grid-cols-[6rem_1fr] gap-3">
      <Choice label="Currency" value={currency?.code ?? ""} disabled={!!recordId} onChange={chooseCurrency}
        options={currencies.map(row => ({ value: row.code }))} />
      <Field label="Order total">
        <Input disabled={!!recordId} inputMode="decimal" maxLength={32} placeholder="7500" value={amount} onChange={event => setExample(event.target.value)} />
      </Field>
    </div>
    {required !== undefined && currency ?
      <>
        <p className="rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding) text-xs">{required
          ? currency.code !== gate.currency ? "Approval required for other currencies." : "Above the threshold. Approval required."
          : "At or below the threshold. Confirmation proceeds without extra approval."}</p>
        <Button onClick={() => advance(required ? draft.steps[0]!.key : "confirm", currency.code + " " + amountText(minor, currency.scale))}>
          {required ? "Request approval" : "Continue"}<ChevronRight />
        </Button>
      </> : amount || recordId ? <p role="alert" className="text-xs text-destructive">Check the total and currency precision.</p> : null}
  </>
}

type PreviewInput = { recordId: string; state: string; currency: string; amount: string }

function DataPreview({ step, draft, options, initial, resolve }: {
  step: Step; draft: Draft; options: DesignerOptions; initial?: PreviewInput
  resolve: (input: PreviewInput, branch?: boolean) => void
}) {
  const { currencies } = options
  const { model } = draft
  const records = useRecordChoices(model, options, true)
  const [example, setExample] = useState<PreviewInput>(initial ?? {
    recordId: "", state: "", currency: step.condition_currency || currencies[0]?.code || "", amount: "",
  })
  const record = records.isError ? undefined : records.data?.find(row => row.id === example.recordId)
  const currency = currencies.find(row => example.recordId ? row.id === record?.currencyId : row.code === example.currency)
  const state = example.recordId ? record?.state ?? "" : example.state
  const amount = example.recordId ? record?.amount ?? "" : example.amount
  const minor = currency ? amountMinor(amount, currency.scale) : -1
  const condition = step.kind === "Condition"
  const fields = condition ? [step.condition_field] : step.mapped_fields
  const money = fields.includes(amountField(model))
  const status = fields.includes("state")
  const ready = (!example.recordId || !!record) && (!status || !!state) && (!money || minor >= 0)
  const matches = ready && conditionMatches(step, { state, amountMinor: minor, currency: currency?.code ?? "" })
  return <>
    <p className="font-medium">{step.name}</p>
    <Choice label="Preview record" value={example.recordId} onChange={recordId => setExample({ ...example, recordId })}
      options={[{ value: "", label: "Example record" },
        ...(records.isError ? [] : records.data ?? []).map(row => ({ value: row.id, label: row.name }))]} />
    {status && <Choice label="Record status" value={state} disabled={!!example.recordId}
      onChange={state => setExample({ ...example, state })}
      options={[{ value: "", label: "Choose status" }, ...Object.entries(stateLabels[model]).map(([value, label]) => ({ value, label }))]} />}
    {money && <>
      <Choice label="Record currency" value={currency?.code ?? ""} disabled={!!example.recordId}
        onChange={currency => setExample({ ...example, currency })}
        options={currencies.map(row => ({ value: row.code }))} />
      <Field label="Record amount">
        <Input disabled={!!example.recordId} inputMode="decimal" maxLength={32} value={amount} onChange={event => setExample({ ...example, amount: event.target.value })} />
      </Field>
    </>}
    {ready ? condition ? <>
      <p className="rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding) text-xs">{matches ? "Matches. Continue to the next step." : "No match. Follow the false branch."}</p>
      <Button onClick={() => resolve(example, matches)}>Follow branch<ChevronRight /></Button>
    </> : <>
      <p className="text-xs text-muted-foreground">The webhook would receive these fields. Preview sends nothing.</p>
      <pre className="whitespace-pre-wrap rounded-(--panel-radius) bg-muted p-(--panel-padding) text-xs">{JSON.stringify({
        subjectModel: model, subjectId: example.recordId || "example",
        fields: {
          ...(status ? { state } : {}),
          ...(money ? { [amountField(model)]: { currency: currency?.code, minorUnits: String(minor) } } : {}),
        },
      }, null, 2)}</pre>
      <Button onClick={() => resolve(example)}>Simulate delivery<ChevronRight /></Button>
    </> : <p className="text-xs text-muted-foreground">Choose a record with all required fields or enter example values.</p>}
  </>
}

function TaskPreview({ step, roles, finish }: {
  step: Step; roles: DesignerOptions["roles"]; finish: (reject?: boolean) => void
}) {
  const [done, setDone] = useState<number[]>([])
  const [escalated, setEscalated] = useState(false)
  const roleName = (id: number) => roles.find(row => row.id === String(id))?.name ?? "Assigned role"
  const all = [step.role_id, ...step.parallel_role_ids]
  return <>
    <p className="font-medium">{step.name}</p>
      {step.escalate_after_minutes > 0 && (escalated ?
        <p className="text-xs">{roleName(step.escalation_role_id)} can now act on pending tasks.</p> :
        <Button size="sm" variant="outline" onClick={() => setEscalated(true)}>Skip {step.escalate_after_minutes} min to escalation</Button>)}
    {step.parallel_role_ids.length > 0 ? <>
      <p className="text-xs text-muted-foreground">Complete each role’s task to continue.</p>
      {all.map(id => <Button key={id} variant="outline" className="block max-w-full truncate" disabled={done.includes(id)}
        onClick={() => done.length + 1 === all.length ? finish() : setDone([...done, id])}>
        {done.includes(id) ? "Completed" : "Complete"} · {roleName(id)}
      </Button>)}
    </> : <>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => finish()}>{step.kind === "Delay" ? `Skip ${step.delay_minutes} min` : step.kind === "Approval" ? "Approve" : "Complete"}<ChevronRight /></Button>
        {step.kind === "Approval" && <Button variant="outline" onClick={() => finish(true)}>Reject</Button>}
      </div>
    </>}
  </>
}

export function PreviewInspector({ draft, options, preview, update }: {
  draft: Draft; options: DesignerOptions; preview: Preview; update: (next: Preview) => void
}) {
  const { selected, path, outcomes } = preview
  const index = draft.steps.findIndex(s => s.key === selected)
  const step = draft.steps[index]
  const advance = (target: string, sample?: string, decision?: "approved" | "rejected", input?: PreviewInput) => update({
    selected: target, path: [...path, selected], sample: sample ?? preview.sample, input: input ?? preview.input,
    outcomes: decision ? { ...outcomes, [selected]: decision } : outcomes,
  })
  const finishStep = (reject = false, input?: PreviewInput) => {
    const target = draft.purchase_gate && !reject ? "confirm" : draft.steps[previewNext(draft.steps, index, reject)]?.key ?? "end"
    advance(target, undefined, step?.kind === "Approval" || step?.kind === "Condition" ? reject ? "rejected" : "approved" : undefined, input)
  }
  const names: Record<string, string> = {
    start: draft.record_event ? eventLabels[draft.model] ?? "Event" : draft.sales_shortage ? "Primary warehouse shortfall" : draft.schedule?.subject_id === 0 ? "Overdue invoice" : "Start",
    condition: "Order total · " + preview.sample,
    confirm: "Confirm purchase order",
  }
  return <div className="space-y-4">
    <h3 className="font-semibold">Path preview</h3>
    <p className="text-xs leading-relaxed text-muted-foreground">Walk through a single run without creating tasks, starting timers or changing records.</p>
    <ol className="space-y-2 border-b pb-4 text-xs text-muted-foreground">
      {path.map(key => <li key={key} className="flex items-center gap-2">
        <CheckCircle2 className="size-4 shrink-0 text-success" />
        {names[key] ?? draft.steps.find(s => s.key === key)?.name}{outcomes[key] && " · " +
          (draft.steps.find(s => s.key === key)?.kind === "Condition" ? outcomes[key] === "approved" ? "true" : "false" : outcomes[key])}
      </li>)}
    </ol>
    {selected === "condition" && <PurchasePreview draft={draft} options={options} advance={advance} />}
    {step && (step.kind === "Condition" || step.kind === "External"
      ? <DataPreview step={step} options={options} draft={draft} initial={preview.input} resolve={(input, branch) => finishStep(branch === false, input)} />
      : <TaskPreview step={step} roles={options.roles} finish={finishStep} />)}
    {selected === "confirm" && <>
      <p className="font-medium">The order would proceed to confirmation.</p>
      <Button onClick={() => advance("end")}>Finish preview<ChevronRight /></Button>
    </>}
    {selected === "end" && <>
      <p className="font-medium">{draft.purchase_gate && !path.includes("confirm") ? "Rejected. The order stays unconfirmed." : "Run finished"}</p>
      <Button variant="outline" onClick={() => update(startPreview(draft))}><RefreshCw />Restart preview</Button>
    </>}
  </div>
}
