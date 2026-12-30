"use client"

import { useTranslation } from "@lumiere/i18n"
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react"
import { Button } from "@lumiere/ui/components/button"
import { DatePicker } from "@lumiere/ui/components/date-picker"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { Label } from "@lumiere/ui/components/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { NavigationEditorContext } from "@lumiere/ui/forms/navigation-guard-context"
import type { FarmPrefill } from "./farm-assistant-prefill"
import { suggestedReference, usedValues } from "./farm-link-options"
import {
  FarmApiError,
  farmApiPath,
  farmEventLabels,
  farmRequest,
  farmWrite,
  selectedFarmEventKind,
  usesFlockEvents,
  type BatchWorkflow,
  type FarmBatch,
  type FarmBatchInput,
  type FarmEvent,
  type FarmEventInput,
  type FarmEventKind,
} from "./farm-batch-model"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

export function FarmField({
  label,
  name,
  required = true,
  className,
  ...props
}: {
  label: string
  name: string
  required?: boolean
  className?: string
  type?: "date" | "number" | "text"
  defaultValue?: string | number
  min?: number | string
  max?: number | string
  step?: number | "any"
  maxLength?: number
  inputMode?: "numeric"
}) {
  const id = useId()
  const numericClass = props.type === "number" || props.type === "date" ? "tabular-nums" : undefined
  const inputClassName = [numericClass, className].filter(Boolean).join(" ") || undefined
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} name={name} required={required} className={inputClassName} {...props} />
    </div>
  )
}

export const FarmFormChangeContext = createContext<(() => void) | null>(null)

export function FarmDateField({
  label,
  name,
  defaultValue = "",
  min,
}: {
  label: string
  name: string
  defaultValue?: string
  min?: string
}) {
  const id = useId()
  const markChanged = useContext(FarmFormChangeContext)
  const [value, setValue] = useState(defaultValue)

  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <DatePicker
        id={id}
        value={value}
        min={min}
        required
        onChange={(next) => {
          setValue(next)
          markChanged?.()
        }}
        onKeyDown={(event) => {
          // Enter confirms the typed date before the form can submit its ISO value.
          if (event.key === "Enter") event.preventDefault()
        }}
      />
      <input type="hidden" name={name} value={value} />
    </div>
  )
}

export function FarmSelect({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string
  name: string
  value: string
  options: ReadonlyArray<readonly [string, string]>
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select name={name} required value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([key, option]) => (
            <SelectItem key={key} value={key}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** Choose a record by name; the form still submits its ID. */
export function FarmRecordField({
  label, name, value, options, onChange, loading = false, failed = false, onCreateNew, disabled,
}: {
  label: string
  name: string
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (value: string) => void
  loading?: boolean
  failed?: boolean
  onCreateNew?: (value: string) => void
  disabled?: boolean
}) {
  const id = useId()
  const { t } = useTranslation()
  const markChanged = useContext(FarmFormChangeContext)
  const change = (next: string) => {
    onChange(next)
    markChanged?.()
  }
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <RecordPicker
        id={id}
        value={value}
        options={options}
        onChange={change}
        disabled={disabled}
        placeholder={t("farmBatches.chooseRecord")}
        searchPlaceholder={t("farmBatches.searchRecords")}
        emptyText={t("farmBatches.noMatchingRecords")}
        loadingText={loading ? t("batchFlow.loading") : undefined}
        errorText={failed ? t("farmBatches.recordsUnavailable") : undefined}
        createLabel={onCreateNew && t("farmBatches.useNewValue")}
        onCreateNew={onCreateNew && ((next) => { onCreateNew(next); markChanged?.() })}
      />
      <input type="hidden" data-required="" name={name} value={value} />
    </div>
  )
}

/** Free text that starts from values already in use; plain input until there are any. */
function FarmSuggestField({ label, name, suggestions, initial, maxLength }: {
  label: string
  name: string
  suggestions: readonly string[]
  initial: string
  maxLength: number
}) {
  const [value, setValue] = useState(initial)
  if (!suggestions.length) return <FarmField label={label} name={name} defaultValue={initial} maxLength={maxLength} />
  return (
    <FarmRecordField label={label} name={name} value={value} onChange={setValue}
      options={usedValues([value, ...suggestions]).map((text) => ({ value: text, label: text }))}
      onCreateNew={(text) => setValue(text.slice(0, maxLength))} />
  )
}

export function fieldValue(data: FormData, key: string) {
  const value = data.get(key)
  return typeof value === "string" ? value.trim() : ""
}

function numberValue(data: FormData, key: string) {
  const value = fieldValue(data, key)
  return value ? Number(value) : undefined
}

export function FarmForm<T>({
  title,
  description,
  submitLabel,
  saveDisabled = false,
  children,
  onSave,
  onSaved,
  onSaveFailed,
  onClose,
}: {
  title: string
  description?: string
  submitLabel: string
  saveDisabled?: boolean
  children: ReactNode
  onSave: (data: FormData, requestKey: string) => Promise<T>
  onSaved: (result: T) => void
  onSaveFailed?: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const editor = useContext(NavigationEditorContext)
  const state = useRef({ dirty: false, pending: false })
  const request = useRef<{ signature: string; save: () => Promise<T> } | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  useEffect(() => editor?.register(() => state.current), [editor])

  function change() {
    state.current.dirty = true
    editor?.changed()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (state.current.pending || saveDisabled) return
    const data = new FormData(event.currentTarget)
    const signature = JSON.stringify([...data])
    if (request.current?.signature !== signature) {
      const key = crypto.randomUUID()
      request.current = { signature, save: () => onSave(data, key) }
    }
    state.current.pending = true
    setPending(true)
    setError(null)
    editor?.changed()
    try {
      const result = await request.current.save()
      state.current = { dirty: false, pending: false }
      editor?.changed()
      onSaved(result)
    } catch (caught) {
      const unknown = !(caught instanceof FarmApiError) || caught.status >= 500
      setUncertain(unknown)
      if (!unknown) request.current = null
      const message = caught instanceof Error ? caught.message : t("farmBatches.theOperationCouldNotComplete")
      setError(unknown ? t("farmBatches.retrySameOperation", { message }) : message)
      onSaveFailed?.()
    } finally {
      state.current.pending = false
      setPending(false)
      editor?.changed()
    }
  }

  function close() {
    if (state.current.pending) return
    const cancel = () => {
      state.current = { dirty: false, pending: false }
      editor?.changed()
      onClose()
    }
    if (editor) editor.proceed(cancel)
    else cancel()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <ErpModalContent size="form">
        <ErpModalHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </ErpModalHeader>
        <ValidatedForm className="flex min-h-0 min-w-0 flex-auto flex-col" onChange={change} onSubmit={submit}>
          <ErpModalBody>
            <fieldset disabled={pending} className="min-w-0 space-y-4">
              {/* A lost response keeps the original inputs enabled for submission and inert for edits. */}
              <div inert={uncertain} className="space-y-4">
                <FarmFormChangeContext.Provider value={change}>{children}</FarmFormChangeContext.Provider>
              </div>
            </fieldset>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </ErpModalBody>
          <ErpModalFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={close}>
              {t("farmBatches.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={pending || saveDisabled}>
              {pending ? t("farmBatches.saving") : uncertain ? t("farmBatches.checkByRetrying") : submitLabel}
            </Button>
          </ErpModalFooter>
        </ValidatedForm>
      </ErpModalContent>
    </Dialog>
  )
}

export function CreateFarmBatchForm({
  workflows = [],
  companyId,
  batches = [],
  productNames = [],
  today = "",
  onSaved,
  onClose,
}: {
  companyId: string
  /** Recent batches, newest first: the source of the suggested values. */
  batches?: readonly FarmBatch[]
  productNames?: readonly string[]
  /** The server's business date. */
  today?: string
  workflows?: BatchWorkflow[]
  onSaved: (result: FarmBatch) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [workflowId, setWorkflowId] = useState(workflows.length ? "choose" : "classic")
  const workflow = workflows.find(({ id }) => id === workflowId)
  const production = !usesFlockEvents(workflow)
  const service = workflow?.kind === "service"
  const choose = workflowId !== "classic" && !workflow
  const similar = batches.filter((batch) => production ? batch.workflow?.id === workflowId : usesFlockEvents(batch.workflow))
  const locations = usedValues([...similar, ...batches].map((batch) => batch.location))
  const species = usedValues([...similar.map((batch) => batch.species),
    ...["chicken", "broilers", "layers", "turkeys", "ducks"].map((key) => t(`farmBatches.speciesOptions.${key}`))])
  const products = usedValues([...similar.map((batch) => batch.productName), ...(service ? [] : productNames)])
  return (
    <FarmForm<FarmBatch>
      title={t(workflows.length ? "batchFlow.newJob" : "farmBatches.newFarmBatch")}
      saveDisabled={choose}
      description={choose ? t(workflowId === "choose" ? "batchFlow.selectTemplate" : "batchFlow.changed") : workflow ? workflow.steps.map((step) => step.name).join(" → ") : t("farmBatches.addTheBatchFirstThenRecordIts")}
      submitLabel={t(choose || production ? "batchFlow.createJob" : "farmBatches.createBatch")}
      onClose={onClose}
      onSaved={onSaved}
      onSave={(data, requestKey) => {
        if (workflowId !== "classic" && !workflow) throw new FarmApiError(t("batchFlow.changed"), 409)
        const input: FarmBatchInput = {
          reference: fieldValue(data, "reference"),
          ...(production ? { productName: fieldValue(data, "productName") } : { species: fieldValue(data, "species") }),
          startDate: fieldValue(data, "startDate"),
          location: fieldValue(data, "location"),
        }
        return farmRequest(
          farmApiPath(companyId),
          farmWrite("POST", { companyId, requestKey, ...input, workflowId: workflow?.id }),
        )
      }}
    >
      {(!!workflows.length || choose) && (
        <FarmSelect label={t("batchFlow.workflow")} name="workflowId" value={workflowId}
          onChange={setWorkflowId} options={[
            ["choose", t("batchFlow.selectTemplate")],
            ...workflows.map(({ id, name }) => [id, name] as const),
            ["classic", t("batchFlow.classic")],
          ]} />
      )}
      {!choose && <>
      <FarmField label={t(production ? "batchFlow.jobRef" : "farmBatches.batchReference")} name="reference" maxLength={120}
        key={`reference-${production}`} defaultValue={suggestedReference(production ? "J" : "B", today, batches.map((batch) => batch.reference))} />
      <FarmSuggestField key={`subject-${workflowId}`} label={t(service ? "batchFlow.serviceName" : production ? "batchFlow.product" : "farmBatches.species")}
        name={production ? "productName" : "species"} suggestions={production ? products : species}
        initial={production ? similar[0]?.productName ?? "" : similar[0]?.species ?? t("farmBatches.speciesOptions.chicken")} maxLength={80} />
      <FarmDateField label={t("farmBatches.startDate")} name="startDate" defaultValue={today} />
      <FarmSuggestField key={`location-${workflowId}`} label={t(service ? "batchFlow.site" : production ? "batchFlow.location" : "farmBatches.farmOrHouse")}
        name="location" suggestions={locations} initial={locations[0] ?? ""} maxLength={160} />
      </>}
    </FarmForm>
  )
}

function eventInput(data: FormData, kind: FarmEventKind): FarmEventInput {
  const businessDate = fieldValue(data, "businessDate")
  switch (kind) {
    case "weighIn":
      return {
        kind,
        businessDate,
        sampleCount: Number(fieldValue(data, "sampleCount")),
        totalWeightKg: Number(fieldValue(data, "totalWeightKg")),
      }
    case "feedUsage":
      return {
        kind,
        businessDate,
        feedProduct: fieldValue(data, "feedProduct"),
        quantityKg: Number(fieldValue(data, "quantityKg")),
      }
    case "feedCoverage":
      return { kind, businessDate, fromExclusive: fieldValue(data, "fromExclusive") }
    case "processing":
      return {
        kind,
        businessDate,
        count: Number(fieldValue(data, "count")),
        liveWeightKg: numberValue(data, "liveWeightKg"),
        sellableWeightKg: numberValue(data, "sellableWeightKg"),
      }
    default:
      return { kind, businessDate, count: Number(fieldValue(data, "count")) }
  }
}

export function FarmEventForm({
  companyId,
  batch,
  initialKind,
  existing,
  prefill,
  onClose,
  onSaved,
}: {
  companyId: string
  batch: FarmBatch
  initialKind: FarmEventKind
  existing?: FarmEvent
  prefill?: FarmPrefill
  onClose: () => void
  onSaved: (event: FarmEvent) => void
}) {
  const { t } = useTranslation()
  const [kind, setKind] = useState(existing?.kind ?? initialKind)
  const expectedRevision = useRef(batch.revision).current
  const selected = existing?.kind === kind ? existing : undefined
  const suggested = kind === initialKind && !existing ? prefill : undefined
  return (
    <FarmForm<FarmEvent>
      title={existing ? t("farmBatches.correctFarmEvent") : t("farmBatches.recordFarmEvent")}
      description={
        kind === "processing"
          ? t("farmBatches.enterTheMeasuredRunLinkItsCompleted")
          : undefined
      }
      submitLabel={existing ? t("farmBatches.saveCorrection") : t("farmBatches.saveEvent")}
      onClose={onClose}
      onSaved={onSaved}
      onSave={(data, requestKey) =>
        farmRequest(
          farmApiPath(companyId, `/${batch.id}/events${existing ? `/${existing.id}` : ""}`),
          farmWrite(existing ? "PATCH" : "POST", {
            companyId,
            requestKey,
            expectedRevision,
            event: eventInput(data, kind),
            ...(existing ? { reason: fieldValue(data, "reason") } : {}),
          }),
        )
      }
    >
      {existing ? (
        <p className="text-sm font-medium">{t(farmEventLabels[kind])}</p>
      ) : (
        <FarmSelect
          label={t("farmBatches.event")}
          name="kind"
          value={kind}
          options={Object.entries(farmEventLabels).map(([value, label]) => [value, t(label)])}
          onChange={(value) => setKind(selectedFarmEventKind(value))}
        />
      )}
      <FarmDateField
        label={kind === "feedCoverage" ? t("farmBatches.completeThrough") : t("farmBatches.businessDate")}
        name="businessDate"
        min={batch.startDate}
        defaultValue={existing?.businessDate ?? prefill?.businessDate}
      />
      {kind === "weighIn" && (
        <>
          <FarmField
            label={t("farmBatches.animalsWeighed")}
            name="sampleCount"
            type="number"
            min={1}
            step={1}
            defaultValue={selected?.kind === kind ? selected.sampleCount : suggested?.sampleCount}
          />
          <FarmField
            label={t("farmBatches.totalSampledWeightKg")}
            name="totalWeightKg"
            type="number"
            min={0.0001}
            step="any"
            defaultValue={selected?.kind === kind ? selected.totalWeightKg : suggested?.totalWeightKg}
          />
        </>
      )}
      {kind === "feedUsage" && (
        <>
          <FarmField
            label={t("farmBatches.feedProduct")}
            name="feedProduct"
            maxLength={120}
            defaultValue={selected?.kind === kind ? selected.feedProduct : suggested?.feedProduct}
          />
          <FarmField
            label={t("farmBatches.feedConsumedKg")}
            name="quantityKg"
            type="number"
            min={0.0001}
            step="any"
            defaultValue={selected?.kind === kind ? selected.quantityKg : suggested?.quantityKg}
          />
        </>
      )}
      {kind === "feedCoverage" && (
        <FarmDateField
          label={t("farmBatches.completeAfterExclusive")}
          name="fromExclusive"
          defaultValue={selected?.kind === kind ? selected.fromExclusive : undefined}
        />
      )}
      {kind !== "weighIn" && kind !== "feedUsage" && kind !== "feedCoverage" && (
        <FarmField
          label={t("farmBatches.animalCount")}
          name="count"
          type="number"
          min={1}
          step={1}
          defaultValue={selected && "count" in selected ? selected.count : suggested?.count}
        />
      )}
      {kind === "processing" && (
        <>
          <FarmField
            label={t("farmBatches.liveInputWeightKg")}
            name="liveWeightKg"
            required={false}
            type="number"
            min={0.0001}
            step="any"
            defaultValue={selected?.kind === kind ? selected.liveWeightKg : suggested?.liveWeightKg}
          />
          <FarmField
            label={t("farmBatches.sellableOutputWeightKg")}
            name="sellableWeightKg"
            required={false}
            type="number"
            min={0}
            step="any"
            defaultValue={
              selected?.kind === kind ? selected.sellableWeightKg : suggested?.sellableWeightKg
            }
          />
        </>
      )}
      {existing && <FarmField label={t("farmBatches.reasonForCorrection")} name="reason" maxLength={360} />}
    </FarmForm>
  )
}
