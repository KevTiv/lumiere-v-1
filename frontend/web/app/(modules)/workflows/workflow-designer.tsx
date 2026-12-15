"use client"

import { useMemo, useState } from "react"
import { CircleAlert, CircleCheck, LayoutTemplate, Play, Redo2, Save, Undo2, Workflow } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@lumiere/ui/components/dialog"
import { WorkflowCanvas } from "./workflow-canvas"
import { StepInspector, TriggerInspector, type DesignerOptions } from "./workflow-inspector"
import { PreviewInspector, startPreview, type Preview } from "./workflow-preview"
import {
  changeTrigger, designLayout, issue, makeStep, models, newDraft, triggerOf,
  type Currency, type Draft, type Step, type StepKind,
} from "./workflow-design"

interface Props extends Pick<DesignerOptions, "roles" | "scope" | "loadRecords" | "canSchedule"> {
  initial: Draft
  onClose: () => void
  onSave?: (draft: Draft) => Promise<void>
  currencies?: Currency[]
  canPurchase?: boolean
  canStock?: boolean
}

type History = { past: Draft[]; current: Draft; future: Draft[] }

function applyTemplate(key: string, currency: Currency | undefined) {
  const base = newDraft()
  switch (key) {
    case "purchase": return { ...base, ...changeTrigger(base, "purchase_gate", currency), name: "Purchase order approval" }
    case "sales": return { ...base, ...changeTrigger(base, "sales_shortage"), name: "Warehouse shortfall follow-up" }
    case "collections": return {
      ...base, name: "Daily overdue invoice review", model: "account_move" as const,
      schedule: { cron: "0 8 * * 1-5", subject_id: 0, timezone: "UTC" },
      steps: [{ ...makeStep("Task", "review"), name: "Review outstanding balance" }],
    }
    default: return base
  }
}

export function WorkflowDesigner({
  initial, scope, roles, loadRecords, onClose, onSave, canSchedule,
  currencies = [], canPurchase = false, canStock = false,
}: Props) {
  const options = { scope, roles, loadRecords, canSchedule, currencies, canPurchase, canStock }
  const [history, setHistory] = useState<History>({ past: [], current: initial, future: [] })
  const { current: draft, past, future } = history
  const [selection, select] = useState("start")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [discard, setDiscard] = useState(false)
  const editable = !!onSave && !pending && !preview
  const { steps } = draft
  const selected = preview?.selected ?? selection
  const index = steps.findIndex(s => s.key === selected)
  const layout = useMemo(() => Object.fromEntries(draft.layout.map(({ key, x, y }) => [key, { x, y }])), [draft.layout])
  const currency = currencies.find(row => row.code === draft.purchase_gate?.currency)
  const blocked = (draft.purchase_gate && !canPurchase) || (draft.sales_shortage && !canStock) || (draft.schedule && !canSchedule)
  const problem = blocked && !!onSave ? "You do not have permission to configure this trigger."
    : draft.purchase_gate && !currency ? "Choose an active threshold currency."
    : issue(draft)
  const patch = (update: Partial<Draft>) => {
    if (!editable) return
    setError("")
    setDiscard(false)
    const next = { ...draft, ...update }
    if (update.steps && !update.layout) next.layout = designLayout(next, layout)
    setHistory({ past: [...past.slice(-49), draft], current: next, future: [] })
  }
  const restore = (redo: boolean) => {
    const current = redo ? future[0] : past.at(-1)
    if (!editable || !current) return
    setError("")
    setDiscard(false)
    setHistory(redo ? { current, past: [...past, draft], future: future.slice(1) }
      : { current, past: past.slice(0, -1), future: [draft, ...future] })
    if (!current.steps.some(s => s.key === selection)) select("start")
  }
  const insert = (kind: StepKind, position?: { x: number; y: number }, source?: Step) => {
    if (!editable || steps.length >= 32 || draft.purchase_gate || draft.sales_shortage) return
    const key = "step_" + crypto.randomUUID().slice(0, 12)
    const step = source ? { ...source, key, name: source.name + " copy" } : makeStep(kind, key)
    const copy = [...steps]
    copy.splice(index === -1 ? steps.length : index + 1, 0, step)
    patch({ steps: copy, layout: position ? [...draft.layout, { key, ...position }] : draft.layout })
    select(key)
  }
  const close = () => {
    if (pending) return
    if (onSave && draft !== initial) setDiscard(true)
    else onClose()
  }
  const save = async () => {
    if (problem || !editable || !onSave) return
    setPending(true)
    setError("")
    try { await onSave(draft) }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save this workflow.") }
    finally { setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent size="document" layout="bounded" className="h-[calc(100dvh-2rem)] gap-0 overflow-hidden p-0"
      onKeyDown={event => {
        if (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable=true]")) return
        if (editable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
          event.preventDefault()
          restore(event.shiftKey)
        }
      }}>
      <DialogHeader className="flex-row items-center gap-3 border-b p-3 sm:px-5">
        <span className="hidden size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary sm:grid"><Workflow className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <DialogTitle className="w-fit focus:outline-none">Workflow builder</DialogTitle>
          <DialogDescription className="mt-1 truncate text-xs">
            {draft.name || "New workflow"} · {models[draft.model].label} · {onSave ? "Draft" : "Read only"}
          </DialogDescription>
        </div>
        {editable && <div className="flex items-center gap-1">
          {draft.versionId === null && <div className="relative grid size-8 place-items-center rounded-lg focus-within:ring-2 focus-within:ring-ring sm:me-2 sm:size-auto">
            <LayoutTemplate aria-hidden className="size-4 sm:hidden" />
            <select aria-label="Apply a template" value="" className="absolute inset-0 w-full cursor-pointer rounded-lg border bg-background px-2 text-xs opacity-0 sm:static sm:h-8 sm:max-w-48 sm:opacity-100"
              onChange={event => {
                patch(applyTemplate(event.target.value, currencies.length === 1 ? currencies[0] : undefined))
                select("start")
              }}>
              <option value="" disabled>Use template</option>
              <option value="purchase" disabled={!canPurchase}>Purchase order approval</option>
              <option value="sales" disabled={!canStock}>Warehouse shortfall</option>
              <option value="collections" disabled={!canSchedule}>Overdue invoices</option>
              <option value="reset">Start over</option>
            </select>
          </div>}
          <Button size="icon-sm" variant="ghost" aria-label="Undo" title="Undo" onClick={() => restore(false)} disabled={!past.length}><Undo2 /></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Redo" title="Redo" onClick={() => restore(true)} disabled={!future.length}><Redo2 /></Button>
        </div>}
      </DialogHeader>
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[45%_55%] md:grid-cols-[minmax(0,1fr)_20rem] md:grid-rows-1 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <WorkflowCanvas key={triggerOf(draft)} draft={draft} roles={roles} selected={selected} select={select} editable={editable}
          reorder={steps => patch({ steps })} path={preview?.path ?? null} outcomes={preview?.outcomes}
          add={insert} layout={layout} currencyScale={currency?.scale ?? -1}
          onLayout={positions => patch({ layout: designLayout(draft, positions) })} />
        <div key={selected + triggerOf(draft) + Boolean(preview)} className="min-h-0 min-w-0 overflow-y-auto border-t p-4 md:border-s md:border-t-0 md:p-5">
          {preview ? <PreviewInspector draft={draft} options={options} preview={preview} update={setPreview} /> :
            <>
              <fieldset disabled={!editable} className="min-w-0 space-y-4">
                {index >= 0 ?
                  <StepInspector draft={draft} index={index} roles={roles} editable={editable} patch={patch}
                    select={select} duplicate={step => insert(step.kind, undefined, step)} /> :
                  <TriggerInspector draft={draft} options={options} editable={editable} patch={patch} />}
              </fieldset>
              {index >= 0 && <Button variant="link" className="mt-3 px-0" onClick={() => select("start")}>Workflow and trigger settings</Button>}
            </>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t p-3 sm:px-5">
        {discard ? <>
          <p className="me-auto text-sm">Discard unsaved changes?</p>
          <Button variant="outline" onClick={() => setDiscard(false)}>Keep editing</Button>
          <Button variant="destructive" onClick={onClose}>Discard</Button>
        </> : <>
          <p role={error ? "alert" : "status"} className={`me-auto flex max-h-14 min-w-0 basis-full items-center gap-2 overflow-auto text-xs sm:flex-1 ${error ? "text-destructive" : "text-muted-foreground"}`}>
            {(error || (onSave && !preview && problem)) ? <CircleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" /> :
              <CircleCheck className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />}
            {error || (preview ? "Preview only" : onSave ? problem ?? "Ready to save. Publish separately from Versions." : "Clone this version to edit it.")}
          </p>
          <Button variant="outline" disabled={!preview && (pending || !!problem)} onClick={() => {
            setError("")
            setPreview(preview ? null : startPreview(draft))
          }}><Play />{preview ? "Exit preview" : "Preview"}</Button>
          {onSave && !preview && <Button disabled={pending || !!problem} onClick={() => void save()}><Save />{pending ? "Saving…" : "Save draft"}</Button>}
        </>}
      </div>
    </DialogContent>
  </Dialog>
}
