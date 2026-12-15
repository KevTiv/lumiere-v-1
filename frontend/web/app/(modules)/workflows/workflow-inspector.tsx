"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowDown, ArrowUp, Clock3, Copy, Trash2 } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { StepIcon } from "./workflow-canvas"
import { workflowZones } from "./workflow-timezone"
import {
  amountMinor, amountText, changeTrigger, models, nextRuns, triggerOf, workflowKey,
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

export const selectClass = "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm font-normal shadow-xs focus-visible:outline-ring disabled:opacity-70 pointer-coarse:min-h-11"
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-xs font-medium">{label}{children}</label>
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
    <Field label="Record to review">
      <select className={selectClass} value={schedule.subject_id} onChange={event => patch({ schedule: { ...schedule, subject_id: Number(event.target.value) } })}>
        <option value="-1" disabled>{records.isLoading ? "Loading…" : "Select record"}</option>
        {model === "account_move" && <option value="0">All overdue customer invoices</option>}
        {schedule.subject_id > 0 && !records.data?.some(r => r.id === String(schedule.subject_id)) && <option value={schedule.subject_id}>#{schedule.subject_id}</option>}
        {!records.isError && records.data?.map(record => <option key={record.id} value={record.id}>{record.name}</option>)}
      </select>
    </Field>
    {overdue && <Hint>The worker checks posted customer invoices past their due date in the selected time zone with a balance still outstanding. It starts up to 32 reviews per check during the scheduled minute. Remaining invoices wait for the next run.</Hint>}
    {editable && !overdue && (records.isError || records.data?.length === 0) && <Hint>
      {records.isError ? "Unable to load records. Check your access." : "No records available for this company."}
    </Hint>}
    <Field label="Time zone">
      <select className={selectClass} value={schedule.timezone}
        onChange={event => patch({ schedule: { ...schedule, timezone: event.target.value } })}>
        {!workflowZones.includes(schedule.timezone) && <option value={schedule.timezone}>{schedule.timezone}</option>}
        {workflowZones.map(zone => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
      </select>
    </Field>
    <Field label="Schedule preset">
      <select className={selectClass} value={presets.some(([, cron]) => cron === schedule.cron) ? schedule.cron : ""}
        onChange={e => setCron(e.target.value)}>
        <option value="">Custom cron</option>
        {presets.map(([label, cron]) => <option key={cron} value={cron}>{label}</option>)}
      </select>
    </Field>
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
    {runs.length ? <div className="space-y-1 rounded-lg bg-muted/60 p-3 text-xs">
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
    <h3 className="border-t pt-4 font-medium">When confirmation is requested</h3>
    <Field label="Threshold currency">
      <select className={selectClass} value={gate.currency} onChange={e => {
        setText("")
        patch({ purchase_gate: { currency: e.target.value, amount_minor: -1 } })
      }}>
        <option value="" disabled>Choose currency</option>
        {!currency && gate.currency && <option value={gate.currency}>{gate.currency} · Unavailable</option>}
        {currencies.map(row => <option key={row.id} value={row.code}>{row.code}</option>)}
      </select>
    </Field>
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
    <Field label="Start this workflow">
      <select className={selectClass} value={triggerOf(draft)}
        onChange={e => patch(changeTrigger(draft, e.target.value as Trigger, options.currencies.length === 1 ? options.currencies[0] : undefined))}>
        <option value="manual">Manually</option>
        <option value="schedule" disabled={!options.canSchedule}>On a schedule</option>
        {(!locked || model === "purchase_order") &&
          <option value="purchase_gate" disabled={!options.canPurchase}>Purchase order confirmation requested</option>}
        {(!locked || model === "sale_order") &&
          <option value="sales_shortage" disabled={!options.canStock}>Primary warehouse shortfall on confirmation</option>}
      </select>
    </Field>
    {purchase_gate ? <Threshold gate={purchase_gate} currencies={options.currencies} patch={patch} /> :
      sales_shortage ? <Hint>When a sales order is confirmed using stock across warehouses, a shortfall at the primary warehouse opens a single follow-up task. The task leaves stock quantities unchanged.</Hint> : <>
        <Field label="ERP record type">
          <select className={selectClass} value={model} disabled={locked}
            onChange={e => patch({ model: e.target.value as Model, schedule: draft.schedule && { ...draft.schedule, subject_id: -1 } })}>
            {Object.entries(models).map(([id, model]) => <option key={id} value={id}>{model.label}</option>)}
          </select>
        </Field>
        {draft.schedule ? <Schedule draft={draft} patch={patch} options={options} editable={editable} /> :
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

export function StepInspector({ draft, index, roles, editable, patch, select, duplicate }: {
  draft: Draft; index: number; roles: DesignerOptions["roles"]; editable: boolean; patch: Patch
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
    {step.kind === "Delay" ?
      <Field label="Wait time in minutes"><Input type="number" min={1} max={525600} value={step.delay_minutes || ""} onChange={e => change({ delay_minutes: Number(e.target.value) })} /></Field> :
      <>
        <Field label="Assigned role">
          <select className={selectClass} value={step.role_id || ""} onChange={e => change({ role_id: Number(e.target.value) })}>
            <option value="">{roles.length ? "Choose role" : "No roles available"}</option>
            {step.role_id > 0 && !roles.some(role => role.id === String(step.role_id)) &&
              <option value={step.role_id} disabled>Assigned role unavailable</option>}
            {roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        </Field>
        {editable && roles.length === 0 && <Hint>Role selection requires access to the organization’s roles.</Hint>}
        <Hint>{draft.purchase_gate ? "Approving confirms the purchase order. Rejecting requires a comment and leaves the order unconfirmed."
          : "One eligible member can act in Approvals. The decision only advances this workflow."}</Hint>
      </>}
    {step.kind === "Approval" && !draft.purchase_gate && <>
      <Field label="If rejected">
        <select className={selectClass} value={step.reject_to} onChange={e => change({ reject_to: e.target.value })}>
          {step.reject_to !== "end" && !steps.slice(index + 1).some(s => s.key === step.reject_to) && <option value={step.reject_to} disabled>Choose destination</option>}
          <option value="end">Finish this run</option>
          {steps.slice(index + 1).map(s => <option key={s.key} value={s.key}>{s.name}</option>)}
        </select>
      </Field>
      <Hint>Approval continues to the next step. Rejection requires a comment.</Hint>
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
