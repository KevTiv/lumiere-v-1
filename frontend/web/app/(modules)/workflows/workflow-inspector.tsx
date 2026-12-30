"use client"

import { useEffect, useMemo, useState, type ReactNode, type ComponentProps } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowDown, ArrowUp, Clock3, Copy, Trash2 } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { BuilderSelect } from "./builder-select"
import { StepIcon } from "./workflow-canvas"
import { workflowZones } from "./workflow-timezone"
import {
  amountField, amountMinor, amountText, changeTrigger, eventLabels, models, nextRuns, operators, remapModel, stateLabels, triggerOf, workflowKey,
  type Currency, type Draft, type Model, type RecordChoice, type Step, type Trigger,
} from "./workflow-design"

export interface DesignerOptions {
  scope: string
  roles: { id: string; name: string }[]
  loadRecords: (model: Model) => Promise<RecordChoice[]>
  currencies: Currency[]
  canSchedule: boolean
  canPurchase: boolean
  canStock: boolean
  canDispatch: boolean
}

type Patch = (update: Partial<Draft>) => void
const presets = [
  ["Every 15 minutes", "*/15 * * * *"],
  ["Hourly", "0 * * * *"],
  ["Daily at 08:00", "0 8 * * *"],
  ["Daily at 09:00", "0 9 * * *"],
  ["Weekdays at 09:00", "0 9 * * 1-5"],
  ["Monday at 09:00", "0 9 * * 1"],
  ["First of the month", "0 9 1 * *"],
] as const

const selectClass = "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm font-normal shadow-xs focus-visible:outline-ring disabled:opacity-70 pointer-coarse:min-h-11"
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-xs font-medium">{label}{children}</label>
}

export function Choice(props: ComponentProps<typeof BuilderSelect>) {
  return <div className="grid min-w-0 gap-1.5 text-xs font-medium">
    {props.label}<BuilderSelect {...props} className={selectClass} />
  </div>
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
}

export function useRecordChoices(model: Model, { scope, loadRecords }: Pick<DesignerOptions, "scope" | "loadRecords">, enabled: boolean) {
  return useQuery({
    queryKey: ["workflow-designer-records", scope, model],
    queryFn: () => loadRecords(model), enabled, retry: false,
  })
}

function Schedule({ draft, patch, options, editable }: {
  draft: Draft; patch: Patch; options: DesignerOptions; editable: boolean
}) {
  const { schedule, model } = draft
  const records = useRecordChoices(model, options, !!schedule)
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    const timer = setTimeout(() => setMinute(Math.floor(Date.now() / 60_000)), 60_000 - (Date.now() % 60_000))
    return () => clearTimeout(timer)
  }, [minute])
  const runs = useMemo(() => {
    if (!schedule) return []
    const instants = nextRuns(schedule.cron, new Date(minute * 60_000), schedule.timezone)
    if (!instants.length) return []
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone: schedule.timezone, month: "short", day: "numeric", year: "numeric",
      weekday: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset",
    })
    return instants.map(run => ({ date: run.toISOString(), label: local.format(run) }))
  }, [minute, schedule?.cron, schedule?.timezone])
  if (!schedule) return null
  const setCron = (cron: string) => patch({ schedule: { ...schedule, cron } })
  const overdue = model === "account_move" && schedule.subject_id === 0
  const clock = /^(\d{1,2}) (\d{1,2}) (.+)$/.exec(schedule.cron)
  return <>
    <Choice label="Record to review" value={String(schedule.subject_id)}
      onChange={value => patch({ schedule: { ...schedule, subject_id: Number(value) } })}
      options={[
        { value: "-1", disabled: true, label: records.isLoading ? "Loading…" : "Select record" },
        ...(model === "account_move" ? [{ value: "0", label: "All overdue customer invoices" }] : []),
        ...(schedule.subject_id > 0 && !records.data?.some(r => r.id === String(schedule.subject_id))
          ? [{ value: String(schedule.subject_id), label: "#" + schedule.subject_id }] : []),
        ...(records.isError ? [] : records.data ?? []).map(record => ({ value: record.id, label: record.name })),
      ]} />
    {overdue && <Hint>The worker checks posted customer invoices past their due date in the selected time zone with a balance still outstanding. It starts up to 32 reviews per check during the scheduled minute. Remaining invoices wait for the next run.</Hint>}
    {editable && !overdue && (records.isError || records.data?.length === 0) && <Hint>
      {records.isError ? "Unable to load records. Check your access." : "No records available for this company."}
    </Hint>}
    <Choice label="Time zone" value={schedule.timezone}
      onChange={timezone => patch({ schedule: { ...schedule, timezone } })}
      options={Array.from(new Set([schedule.timezone, ...workflowZones]), value => ({ value, label: value.replaceAll("_", " ") }))} />
    <Choice label="Schedule preset" value={presets.some(([, cron]) => cron === schedule.cron) ? schedule.cron : ""}
      onChange={setCron} options={[{ value: "", label: "Custom cron" }, ...presets.map(([label, value]) => ({ value, label }))]} />
    {clock && <Field label="Run at">
      <Input type="time" value={clock[2]!.padStart(2, "0") + ":" + clock[1]!.padStart(2, "0")}
        onChange={event => {
          const [hour, minute] = event.target.value.split(":")
          if (hour && minute) setCron(`${Number(minute)} ${Number(hour)} ${clock[3]}`)
        }} />
    </Field>}
    <Field label="Cron expression">
      <Input value={schedule.cron} maxLength={128} className="font-mono" placeholder="0 9 * * 1-5"
        onChange={e => setCron(e.target.value)} />
    </Field>
    <Hint>Minute, hour, day, month, weekday (0–6, Sunday first). Use * for any value, commas for lists, - for ranges and / for steps.</Hint>
    {runs.length ? <div className="space-y-1 rounded-(--panel-radius) bg-muted/60 p-(--panel-padding) text-xs">
      <p className="mb-2 flex items-center gap-1.5 font-medium"><Clock3 className="size-3.5" />Next scheduled times · {schedule.timezone}</p>
      {runs.map(run => <time key={run.date} dateTime={run.date} className="block tabular-nums">{run.label}</time>)}
    </div> : <p role="alert" className="text-xs text-destructive">Check the time zone, cron fields and calendar dates.</p>}
    {schedule.timezone !== "UTC" && <Hint>When clocks change, skipped local times do not run. Repeated times run once, at the first occurrence.</Hint>}
    <Hint>Publishing activates this schedule. Open runs skip the next start. Pause or resume this version from Schedules.</Hint>
  </>
}

function Threshold({ gate, currencies, patch }: {
  gate: NonNullable<Draft["purchase_gate"]>; currencies: Currency[]; patch: Patch
}) {
  const currency = currencies.find(row => row.code === gate.currency)
  const scale = currency?.scale ?? 0
  const [text, setText] = useState("")
  // Preserve partial decimal input while editing, but also reflect undo/redo.
  const value = amountMinor(text, scale) === gate.amount_minor ? text : amountText(gate.amount_minor, scale)
  return <>
    <h3 className="border-t pt-4 font-semibold">When confirmation is requested</h3>
    <Choice label="Threshold currency" value={gate.currency} onChange={value => {
      setText("")
      patch({ purchase_gate: { currency: value, amount_minor: -1 } })
    }} options={[
      { value: "", label: "Choose currency", disabled: true },
      ...(!currency && gate.currency ? [{ value: gate.currency, label: gate.currency + " · Unavailable" }] : []),
      ...currencies.map(row => ({ value: row.code })),
    ]} />
    <Field label="Order threshold">
      <Input value={currency ? value : ""} inputMode="decimal" maxLength={32} placeholder="5000"
        disabled={!currency} aria-invalid={Boolean(text && gate.amount_minor < 0)} onChange={e => {
          setText(e.target.value)
          patch({ purchase_gate: { ...gate, amount_minor: amountMinor(e.target.value, scale) } })
        }} />
    </Field>
    <Hint>{!currency ? "Select an active currency before setting the threshold." : gate.amount_minor < 0 && text
      ? `Use a nonnegative amount with up to ${currency.scale} decimal places.`
      : "Only orders above the threshold or in another currency require approval. All others follow the usual confirmation process."}</Hint>
  </>
}

export function TriggerInspector({ draft, patch, options, editable }: {
  draft: Draft; patch: Patch; options: DesignerOptions; editable: boolean
}) {
  const { model, purchase_gate, sales_shortage } = draft
  const locked = draft.versionId !== null
  return <>
    <h3 className="font-semibold">Workflow and trigger</h3>
    <Field label="Workflow name">
      <Input placeholder="Purchase order review" value={draft.name} maxLength={160} onChange={e => patch({ name: e.target.value })} />
    </Field>
    <Choice label="Start this workflow" value={triggerOf(draft)}
      onChange={value => patch(changeTrigger(draft, value as Trigger, options.currencies.length === 1 ? options.currencies[0] : undefined))}
      options={[
        { value: "manual", label: "Manually" },
        { value: "schedule", label: "On a schedule", disabled: !options.canSchedule },
        { value: "record_event", label: "On an ERP event", disabled: !options.canSchedule || !eventLabels[model] },
        ...(!locked || model === "purchase_order" ? [{ value: "purchase_gate", label: "Purchase order confirmation requested", disabled: !options.canPurchase }] : []),
        ...(!locked || model === "sale_order" ? [{ value: "sales_shortage", label: "Primary warehouse shortfall on confirmation", disabled: !options.canStock }] : []),
      ]} />
    {purchase_gate ? <Threshold gate={purchase_gate} currencies={options.currencies} patch={patch} /> :
      sales_shortage ? <Hint>When a sales order is confirmed using stock across warehouses, a shortfall at the primary warehouse opens a single follow-up task. The task leaves stock quantities unchanged.</Hint> : <>
        <Choice label={draft.record_event ? "ERP event" : "ERP record type"} value={model} disabled={locked}
          onChange={value => patch(remapModel(draft, value as Model))}
          options={draft.record_event ? Object.entries(eventLabels).map(([value, label]) => ({ value, label }))
            : Object.entries(models).map(([value, model]) => ({ value, label: model.label }))} />
        {draft.record_event ? <Hint>Publishing starts this workflow automatically for new matching events in this company.</Hint> : draft.schedule ? <Schedule draft={draft} patch={patch} options={options} editable={editable} /> :
          <Hint>After publishing, open the version and choose a record to start a run. Select any step to configure it.</Hint>}
      </>}
    {editable && !locked && <details className="border-t pt-3">
      <summary className="cursor-pointer text-xs text-muted-foreground">Advanced settings</summary>
      <div className="pt-3"><Field label="Workflow key">
        <Input placeholder={workflowKey(draft) || "Generated from the name"} maxLength={128} value={draft.workflowKey}
          onChange={e => patch({ workflowKey: e.target.value })} />
      </Field></div>
    </details>}
  </>
}

interface StepSettings {
  step: Step
  change: (update: Partial<Step>) => void
}

function TaskSettings({ step, change, roles }: StepSettings & Pick<DesignerOptions, "roles">) {
  const parallel = step.parallel_role_ids
  const timed = step.escalate_after_minutes !== 0 || step.escalation_role_id !== 0
  const roleOptions = (selected: number) => [
    { value: "", label: "Choose role" },
    ...roles.map(role => ({ value: role.id, label: role.name, disabled: role.id !== String(selected)
      && [step.role_id, ...parallel, step.escalation_role_id].includes(Number(role.id)) })),
  ]
  return <>
    {step.kind === "Task" && <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
      <h4 className="text-sm font-semibold">Parallel review</h4>
      {parallel.map((role, i) => <div key={i} className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Choice label={`Additional role ${i + 1}`} value={String(role || "")} options={roleOptions(role)}
            onChange={value => change({ parallel_role_ids: parallel.map((entry, j) => i === j ? Number(value) : entry) })} />
        </div>
        <Button size="icon-sm" variant="ghost" aria-label={`Remove role ${i + 1}`}
          onClick={() => change({ parallel_role_ids: parallel.filter((_, j) => j !== i) })}><Trash2 /></Button>
      </div>)}
      {parallel.length < 3 && <Button variant="outline" size="sm" onClick={() => change({ parallel_role_ids: [...parallel, 0] })}>Add parallel role</Button>}
      <Hint>Each role receives a separate task. All tasks must finish before the next step.</Hint>
    </div>}
    <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" checked={timed} onChange={e => change({
          escalate_after_minutes: e.target.checked ? 1440 : 0, escalation_role_id: 0,
        })} />Escalate if overdue
      </label>
      {timed && <>
        <Field label="Escalate after (minutes)">
          <Input type="number" min={1} max={525600} value={step.escalate_after_minutes > 0 ? step.escalate_after_minutes : ""}
            onChange={e => change({ escalate_after_minutes: Number(e.target.value) || -1 })} />
        </Field>
        <Choice label="Escalation role" value={String(step.escalation_role_id || "")} options={roleOptions(step.escalation_role_id)}
          onChange={value => change({ escalation_role_id: Number(value) })} />
        <Hint>After this many elapsed minutes, the additional role can act on pending tasks. Claimed tasks reopen.</Hint>
      </>}
    </div>
  </>
}

function ConditionSettings({ step, change, model, currencies }: StepSettings & { model: Model; currencies: Currency[] }) {
  const [text, setText] = useState("")
  const money = step.condition_field !== "state"
  const currency = currencies.find(row => row.code === step.condition_currency)
  const scale = currency?.scale ?? 0
  const minor = step.condition_value ? Number(step.condition_value) : -1
  const value = amountMinor(text, scale) === minor ? text : amountText(minor, scale)
  return <>
    <Choice label="Record field" value={step.condition_field}
      options={[{ value: "state", label: "Status" }, { value: amountField(model), label: model === "account_payment" ? "Payment amount" : "Total amount" }]}
      onChange={value => {
        setText("")
        change({ condition_field: value, condition_value: "", condition_op: money ? "eq" : "gt",
          condition_currency: !money && currencies.length === 1 ? currencies[0]!.code : "" })
      }} />
    <Choice label="Comparison" value={step.condition_op} onChange={value => change({ condition_op: value })}
      options={Object.entries(operators).filter(([id]) => money || id === "eq" || id === "ne").map(([value, label]) => ({ value, label }))} />
    {money ? <>
      <Choice label="Condition currency" value={step.condition_currency} onChange={currency => {
        setText("")
        change({ condition_currency: currency, condition_value: "" })
      }} options={[{ value: "", label: "Choose currency" }, ...currencies.map(row => ({ value: row.code }))]} />
      <Field label="Compare with amount">
        <Input disabled={!currency} value={value} inputMode="decimal" maxLength={32} placeholder="5000"
          onChange={e => {
            setText(e.target.value)
            const parsed = amountMinor(e.target.value, scale)
            change({ condition_value: parsed < 0 ? "" : String(parsed) })
          }} />
      </Field>
      <Hint>Amounts in any other currency follow the false branch.</Hint>
    </> : <Choice label="Compare with status" value={step.condition_value} onChange={value => change({ condition_value: value })}
      options={[{ value: "", label: "Choose status" }, ...Object.entries(stateLabels[model]).map(([value, label]) => ({ value, label }))]} />}
  </>
}

function DispatchSettings({ step, change, model }: StepSettings & { model: Model }) {
  return <>
    <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
      <h4 className="font-semibold">Send record reference</h4>
      <Hint>The registered webhook receives the record type and ID. Select additional fields to share.</Hint>
      {[["state", "Status"], [amountField(model), "Amount and currency"]].map(([key, label]) =>
        <label key={key} className="flex items-center gap-2">
          <input type="checkbox" checked={step.mapped_fields.includes(key!)}
            onChange={e => change({ mapped_fields: e.target.checked ? [...step.mapped_fields, key!] : step.mapped_fields.filter(f => f !== key) })} />
          {label}
        </label>)}
    </div>
    <Hint>Delivery uses the administrator’s configured destination. Failed requests can be tried up to three times in total.</Hint>
  </>
}

export function StepInspector({ draft, index, roles, currencies, editable, patch, select, duplicate }: {
  draft: Draft; index: number; roles: DesignerOptions["roles"]; currencies: Currency[]; editable: boolean; patch: Patch
  select: (key: string) => void; duplicate: (step: Step) => void
}) {
  const { steps } = draft
  const step = steps[index]!
  const change = (update: Partial<Step>) =>
    patch({ steps: steps.map(s => s.key === step.key ? { ...s, ...update } : s) })
  const move = (offset: number) => {
    const copy = steps.filter(s => s.key !== step.key)
    copy.splice(index + offset, 0, step)
    patch({ steps: copy })
  }
  return <>
    <h3 className="flex items-center gap-2 font-semibold"><StepIcon kind={step.kind} />{step.kind} · Step {index + 1}</h3>
    <Field label="Step name"><Input value={step.name} maxLength={160} onChange={e => change({ name: e.target.value })} /></Field>
    {step.kind === "Condition" ? <ConditionSettings step={step} model={draft.model} change={change} currencies={currencies} /> :
      step.kind === "External" ? <DispatchSettings step={step} model={draft.model} change={change} /> :
      step.kind === "Delay" ?
      <Field label="Wait time in minutes"><Input type="number" min={1} max={525600} value={step.delay_minutes || ""} onChange={e => change({ delay_minutes: Number(e.target.value) })} /></Field> :
      <>
        <Choice label="Assigned role" value={String(step.role_id || "")} onChange={value => change({ role_id: Number(value) })}
          options={[
            { value: "", label: roles.length ? "Choose role" : "No roles available" },
            ...(step.role_id > 0 && !roles.some(role => role.id === String(step.role_id))
              ? [{ value: String(step.role_id), disabled: true, label: "Assigned role unavailable" }] : []),
            ...roles.map(role => ({ value: role.id, label: role.name })),
          ]} />
        {editable && roles.length === 0 && <Hint>Role selection requires access to the organization’s roles.</Hint>}
        <Hint>{draft.purchase_gate ? "Approving confirms the purchase order. Rejecting requires a comment and leaves the order unconfirmed."
          : "One eligible member can act in Approvals. The decision only advances this workflow."}</Hint>
        {!draft.purchase_gate && !draft.sales_shortage && <TaskSettings step={step} change={change} roles={roles} />}
      </>}
    {(step.kind === "Approval" || step.kind === "Condition") && !draft.purchase_gate && <>
      <Choice label={step.kind === "Condition" ? "If false" : "If rejected"} value={step.reject_to} onChange={value => change({ reject_to: value })}
        options={[
          ...(step.reject_to !== "end" && !steps.slice(index + 1).some(s => s.key === step.reject_to)
            ? [{ value: step.reject_to, disabled: true, label: "Choose destination" }] : []),
          { value: "end", label: "Finish this run" },
          ...steps.slice(index + 1).map(s => ({ value: s.key, label: s.name })),
        ]} />
      <Hint>{step.kind === "Condition" ? "Matching records continue to the next step." : "Approval continues to the next step. Rejection requires a comment."}</Hint>
    </>}
    {editable && !draft.purchase_gate && !draft.sales_shortage && <div className="flex flex-wrap gap-2 border-t pt-4">
      <Button size="icon-sm" variant="outline" aria-label="Move step up" disabled={index === 0} onClick={() => move(-1)}><ArrowUp /></Button>
      <Button size="icon-sm" variant="outline" aria-label="Move step down" disabled={index === steps.length - 1} onClick={() => move(1)}><ArrowDown /></Button>
      <Button size="icon-sm" variant="outline" aria-label="Duplicate step" title="Duplicate step" disabled={steps.length >= 32} onClick={() => duplicate(step)}><Copy /></Button>
      <Button size="sm" variant="destructive" onClick={() => {
        patch({ steps: steps.filter(s => s !== step) })
        select("start")
      }}><Trash2 />Remove</Button>
    </div>}
  </>
}
