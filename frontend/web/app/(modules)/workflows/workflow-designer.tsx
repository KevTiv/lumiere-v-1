"use client"

import { useEffect, useMemo, useState } from "react"
import { CircleAlert, CircleCheck, LayoutTemplate, Play, RotateCw, Save, RotateCcw, TriangleAlert, Workflow } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { draftStorageKey, recoverDraft } from "./workflow-draft-cache"
import { BuilderSelect } from "./builder-select"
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
  canDispatch?: boolean
  actorId?: string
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

export function WorkflowDesigner(props: Props) {
  const storage = props.onSave ? draftStorageKey(props.scope, props.actorId, props.initial) : null
  return <Editor key={storage ?? props.scope} storage={storage} {...props} />
}

function Editor({
  initial, scope, roles, loadRecords, onClose, onSave, canSchedule, storage,
  currencies = [], canPurchase = false, canStock = false, canDispatch = false,
}: Props & { storage: string | null }) {
  const options = { scope, roles, loadRecords, canSchedule, currencies, canPurchase, canStock, canDispatch }
  const [backup, setBackup] = useState(() => {
    try { return storage ? recoverDraft(sessionStorage.getItem(storage), initial) : null }
    catch { return null }
  })
  const [savedLocally, setSavedLocally] = useState(false)
  const clearBackup = () => {
    if (storage) {
      try { sessionStorage.removeItem(storage) } catch { /* Tab storage can be disabled. */ }
    }
    setBackup(null)
    setSavedLocally(false)
  }
  const [history, setHistory] = useState<History>({ past: [], current: initial, future: [] })
  const { current: draft, past, future } = history
  const [selection, select] = useState("start")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [discard, setDiscard] = useState(false)
  useEffect(() => {
    if (!storage || backup) return
    try {
      if (draft === initial) sessionStorage.removeItem(storage)
      else sessionStorage.setItem(storage, JSON.stringify(draft))
      setSavedLocally(draft !== initial)
    } catch { setSavedLocally(false) }
  }, [draft, initial, storage, backup])
  const editable = !!onSave && !pending && !preview && !backup
  const { steps } = draft
  const selected = preview?.selected ?? selection
  const index = steps.findIndex(s => s.key === selected)
  const layout = useMemo(() => Object.fromEntries(draft.layout.map(({ key, x, y }) => [key, { x, y }])), [draft.layout])
  const currency = currencies.find(row => row.code === draft.purchase_gate?.currency)
  const blocked = (draft.purchase_gate && !canPurchase) || (draft.sales_shortage && !canStock) ||
    ((draft.schedule || draft.record_event) && !canSchedule)
  const problem = blocked && !!onSave ? "You do not have permission to configure this trigger."
    : !canDispatch && !!onSave && steps.some(step => step.kind === "External") ? "Sending record data requires workflow delivery permission."
    : draft.purchase_gate && !currency ? "Choose an active threshold currency."
    : steps.some(step => step.kind === "Condition" && step.condition_field !== "state"
      && !currencies.some(row => row.code === step.condition_currency)) ? "Choose an active condition currency."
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
    try { await onSave(draft); clearBackup() }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save this workflow.") }
    finally { setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <ErpModalContent size="document" className="h-[calc(100dvh-2rem)] overflow-hidden"
      onKeyDown={event => {
        if (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable=true]")) return
        if (editable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
          event.preventDefault()
          restore(event.shiftKey)
        }
      }}>
      <ErpModalHeader className="flex-row items-center gap-3 p-3 sm:px-5">
        <span className="hidden size-10 shrink-0 place-items-center rounded-(--panel-radius) bg-primary/10 text-primary sm:grid"><Workflow className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <DialogTitle className="w-fit focus:outline-none">Workflow builder</DialogTitle>
          <DialogDescription className="mt-1 truncate text-xs">
            {draft.name || "New workflow"} · {models[draft.model].label} · {onSave ? savedLocally ? "Backed up in this tab" : "Draft" : "Read only"}
          </DialogDescription>
        </div>
        {editable && <div className="flex items-center gap-1">
          {draft.versionId === null && <div className="relative grid size-8 place-items-center rounded-lg focus-within:ring-2 focus-within:ring-ring sm:me-2 sm:size-auto">
            <LayoutTemplate aria-hidden className="size-4 sm:hidden" />
            <BuilderSelect label="Apply a template" value="" className="absolute inset-0 w-full cursor-pointer rounded-lg border bg-background px-2 text-xs opacity-0 sm:static sm:h-8 sm:max-w-48 sm:opacity-100"
              onChange={value => {
                patch(applyTemplate(value, currencies.length === 1 ? currencies[0] : undefined))
                select("start")
              }}
              options={[
                { value: "", label: "Use template", disabled: true },
                { value: "purchase", label: "Purchase order approval", disabled: !canPurchase },
                { value: "sales", label: "Warehouse shortfall", disabled: !canStock },
                { value: "collections", label: "Overdue invoices", disabled: !canSchedule },
                { value: "reset", label: "Start over" },
              ]} />
          </div>}
          <Button size="icon-sm" variant="ghost" aria-label="Undo" title="Undo" onClick={() => restore(false)} disabled={!past.length}><RotateCcw /></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Redo" title="Redo" onClick={() => restore(true)} disabled={!future.length}><RotateCw /></Button>
        </div>}
      </ErpModalHeader>
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[45%_55%] md:grid-cols-[minmax(0,1fr)_20rem] md:grid-rows-1 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <WorkflowCanvas key={triggerOf(draft)} draft={draft} roles={roles} selected={selected} select={select} editable={editable}
          canDispatch={canDispatch} currencies={currencies}
          reorder={steps => patch({ steps })} path={preview?.path ?? null} outcomes={preview?.outcomes}
          add={insert} layout={layout} currencyScale={currency?.scale ?? -1}
          onLayout={positions => patch({ layout: designLayout(draft, positions) })} />
        <div key={selected + triggerOf(draft) + Boolean(preview)} className="min-h-0 min-w-0 overflow-y-auto border-t p-4 md:border-s md:border-t-0 md:p-5">
          {preview ? <PreviewInspector draft={draft} options={options} preview={preview} update={setPreview} /> :
            <>
              <fieldset disabled={!editable} className="min-w-0 space-y-4">
                {index >= 0 ?
                  <StepInspector draft={draft} index={index} roles={roles} currencies={currencies} editable={editable} patch={patch}
                    select={select} duplicate={step => insert(step.kind, undefined, step)} /> :
                  <TriggerInspector draft={draft} options={options} editable={editable} patch={patch} />}
              </fieldset>
              {index >= 0 && <Button variant="link" className="mt-3 px-0" onClick={() => select("start")}>Workflow and trigger settings</Button>}
            </>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t p-3 sm:px-5">
        {backup ? <>
          <p className="me-auto text-sm">Recover unsaved changes from this tab?</p>
          <Button variant="outline" onClick={clearBackup}>Discard backup</Button>
          <Button onClick={() => {
            setHistory({ past: [initial], current: backup, future: [] })
            setBackup(null)
          }}>Recover changes</Button>
        </> : discard ? <>
          <p className="me-auto text-sm">Discard unsaved changes?</p>
          <Button variant="outline" onClick={() => setDiscard(false)}>Keep editing</Button>
          {savedLocally && <Button variant="outline" onClick={onClose}>Keep in this tab</Button>}
          <Button variant="destructive" onClick={() => { clearBackup(); onClose() }}>Discard</Button>
        </> : <>
          <p role={error ? "alert" : "status"} className={`me-auto flex max-h-14 min-w-0 basis-full items-center gap-2 overflow-auto text-xs sm:flex-1 ${error ? "text-destructive" : "text-muted-foreground"}`}>
            {(error || (onSave && !preview && problem)) ? (error ? <CircleAlert className="size-4 shrink-0 text-destructive" /> : <TriangleAlert className="size-4 shrink-0 text-warning" />) :
              <CircleCheck className="size-4 shrink-0 text-success" />}
            {error || (preview ? "Preview only" : onSave ? problem ?? "Ready to save. Publish separately from Versions." : "Clone this version to edit it.")}
          </p>
          <Button variant="outline" disabled={!preview && (pending || !!problem)} onClick={() => {
            setError("")
            setPreview(preview ? null : startPreview(draft))
          }}><Play />{preview ? "Exit preview" : "Preview"}</Button>
          {onSave && !preview && <Button disabled={pending || !!problem} onClick={() => void save()}><Save />{pending ? "Saving…" : "Save draft"}</Button>}
        </>}
      </div>
    </ErpModalContent>
  </Dialog>
}
