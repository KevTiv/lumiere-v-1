"use client"

import { useContext, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from "lucide-react"
import { FarmDateField, FarmField, FarmForm, FarmSelect, FarmFormChangeContext, fieldValue } from "./farm-forms"
import {
  automationSources, farmApiPath, farmDateLabel, farmRequest, farmWrite, jobSources, FarmApiError, type JobStep, type JobField,
  type BatchWorkflow, type FarmBatchDetail,
} from "./farm-batch-model"

import { AutomationSetup, AutomationStatus, readAutomation, useAutomationRefresh } from "./job-automation"
import { JobRecordField, JobRecordLink, sourceOptions } from "./job-records"

type Draft = Omit<BatchWorkflow, "id"> & { id?: string }

export function WorkflowSetup({ workflows, companyId, onSaved }: {
  workflows: BatchWorkflow[]
  companyId: string
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<Draft>()
  return (
    <section className="space-y-3 rounded-(--panel-radius) border bg-card p-(--panel-padding) text-sm">
      <h2 className="font-semibold">{t("batchFlow.setup")}</h2>
      <p className="text-muted-foreground">{t("batchFlow.hint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setDraft({
          name: t("batchFlow.farming"), kind: "farming", steps: [
            { name: t("batchFlow.plant"), unit: "", fields: [{ label: t("batchFlow.variety"), kind: "text" }] },
            { name: t("batchFlow.tend"), unit: "" },
            { name: t("batchFlow.harvest"), unit: "kg" },
          ],
        })}>{t("batchFlow.farming")}</Button>
        <Button size="sm" variant="outline" onClick={() => setDraft({
          name: t("batchFlow.manufacturing"), kind: "manufacturing", steps: [
            { name: t("batchFlow.prepare"), unit: "", source: "transfer" },
            { name: t("batchFlow.assemble"), unit: "", source: "manufacturing" },
            { name: t("batchFlow.inspect"), unit: t("batchFlow.pieces"),
              fields: [{ label: t("batchFlow.checked"), kind: "check" }] },
          ],
        })}>{t("batchFlow.manufacturing")}</Button>
        <Button size="sm" variant="outline" onClick={() => setDraft({
          name: t("batchFlow.service"), kind: "service", steps: [
            { name: t("batchFlow.scope"), unit: "", source: "project" },
            { name: t("batchFlow.perform"), unit: "", source: "task" },
            { name: t("batchFlow.handover"), unit: "", fields: [{ label: t("batchFlow.deliverable"), kind: "text" }] },
          ],
        })}>{t("batchFlow.service")}</Button>
        <Button size="sm" onClick={() => setDraft({
          name: "", kind: "production", steps: [
            { name: t("batchFlow.prepare"), unit: "" },
            { name: t("batchFlow.finish"), unit: "" },
          ],
        })}><Plus />{t("batchFlow.new")}</Button>
        <Button size="sm" variant="outline" onClick={() => setDraft({
          name: t("batchFlow.raising"), kind: "poultry", steps: [
            { name: t("farmBatches.intake"), unit: t("batchFlow.birds") },
            { name: t("batchFlow.brood"), unit: "" },
            { name: t("batchFlow.grow"), unit: "" },
            { name: t("farmBatches.processing"), unit: "kg" },
          ],
        })}>{t("batchFlow.preset")}</Button>
      </div>
      {workflows.map((workflow) => (
        <div key={workflow.id} className="flex items-center justify-between gap-3 border-t pt-3">
          <div className="min-w-0 wrap-anywhere">
            <p className="font-medium">{workflow.name}</p>
            <p className="text-muted-foreground">{workflow.steps.map((s) => s.name).join(" → ")}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setDraft(workflow)}>{t("batchFlow.edit")}</Button>
        </div>
      ))}
      {draft && <WorkflowEditor draft={draft} companyId={companyId}
        onClose={() => setDraft(undefined)} onSaved={() => { setDraft(undefined); onSaved() }} />}
    </section>
  )
}

function WorkflowEditor({ draft, companyId, onClose, onSaved }: {
  draft: Draft
  companyId: string
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [steps, setSteps] = useState(() => draft.steps.map((step, index) => ({
    ...step, key: String(index), fields: (step.fields ?? []).map((field, j) => ({ ...field, key: String(j) })),
  })))
  function move(index: number, offset: number) {
    const next = [...steps]
    next.splice(index + offset, 0, ...next.splice(index, 1))
    setSteps(next)
  }
  return (
    <FarmForm title={t(draft.id ? "batchFlow.edit" : "batchFlow.new")}
      description={t(draft.kind === "service" ? "batchFlow.serviceUnits" : "batchFlow.units")} submitLabel={t("batchFlow.save")}
      onClose={onClose} onSaved={onSaved}
      onSave={(data, requestKey) => farmRequest(farmApiPath(companyId, "/workflows"), farmWrite("POST", {
        companyId, requestKey, replaces: draft.id, name: fieldValue(data, "name"), kind: draft.kind,
        steps: steps.map(({ key, fields, source, automation }) => ({
          automation: readAutomation(data, key, automation?.kind, t),
          team: fieldValue(data, "team-" + key) || undefined, source,
          review: data.has("review-" + key),
          fields: fields.map((field) => ({
            label: fieldValue(data, "label-" + key + "-" + field.key), kind: field.kind,
          })),
          name: fieldValue(data, "step-" + key), unit: fieldValue(data, "unit-" + key),
        })),
      }))}>
      <FarmField name="name" label={t("batchFlow.name")} defaultValue={draft.name} maxLength={120} />
      {steps.map((step, i) => (
        <div key={step.key} className="space-y-2">
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] items-end gap-2 border-t pt-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
          <FarmField name={"step-" + step.key} label={t("batchFlow.step", { n: i + 1 })}
            defaultValue={step.name} maxLength={120} />
          <FarmField name={"unit-" + step.key} label={t(i === steps.length - 1 && draft.kind !== "service" ? "batchFlow.output" : "batchFlow.unit")}
            required={i === steps.length - 1 && draft.kind !== "service"} defaultValue={step.unit} maxLength={32} />
          <div className="col-span-2 flex justify-end sm:col-span-1">
            <Button type="button" size="icon" variant="ghost" aria-label={t("batchFlow.up", { n: i + 1 })}
              disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t("batchFlow.down", { n: i + 1 })}
              disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t("batchFlow.remove", { n: i + 1 })}
              disabled={steps.length <= 2} onClick={() => setSteps(steps.filter((s) => s !== step))}><Trash2 /></Button>
          </div>
        </div>
        <StepOptions companyId={companyId} step={step} update={(patch) => setSteps(steps.map((item) => item === step ? { ...step, ...patch } : item))} />
        </div>
      ))}
      <Button type="button" size="sm" variant="outline" disabled={steps.length >= 32}
        onClick={() => setSteps([...steps, { name: "", unit: "", fields: [], key: crypto.randomUUID() }])}>
        <Plus />{t("batchFlow.add")}
      </Button>
    </FarmForm>
  )
}

type EditableStep = Omit<JobStep, "fields"> & { key: string; fields: (JobField & { key: string })[] }

function StepOptions({ step, update, companyId }: { step: EditableStep; companyId: string; update: (patch: Partial<EditableStep>) => void }) {
  const { t } = useTranslation()
  const changed = useContext(FarmFormChangeContext)
  function change(patch: Partial<EditableStep>) {
    update(patch)
    changed?.()
  }
  return (
    <details className="space-y-3 text-sm" open={!!(step.fields.length || step.source || step.automation || step.team || step.review)}>
      <summary className="cursor-pointer py-1 text-primary">{t("batchFlow.options")}</summary>
      <FarmField name={"team-" + step.key} label={t("batchFlow.team")} defaultValue={step.team} required={false} maxLength={100} />
      <AutomationSetup stepKey={step.key} companyId={companyId} action={step.automation}
        onChange={(automation) => change({ automation, source: undefined })} />
      {!step.automation && <FarmSelect label={t("batchFlow.requiredSource")} name={"source-" + step.key} value={step.source ?? "none"}
        options={sourceOptions(t)} onChange={(v) => change({ source: jobSources.find((key) => key === v) })} />}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" name={"review-" + step.key} defaultChecked={step.review} />
        {t("batchFlow.review")}
      </label>
      {step.fields.map((field) => {
        const key = step.key + "-" + field.key
        return (
          <div className="flex flex-wrap items-end gap-2" key={key}>
            <div className="min-w-32 flex-1">
              <FarmField name={"label-" + key} label={t("batchFlow.field")} defaultValue={field.label} maxLength={80} />
            </div>
            <FarmSelect name={"kind-" + key} label={t("batchFlow.type")} value={field.kind}
              options={["text", "number", "check"].map((kind) => [kind, t(`batchFlow.${kind}`)] as const)}
              onChange={(kind) => change({ fields: step.fields.map((item) => item === field ? { ...item, kind: kind as JobField["kind"] } : item) })} />
            <Button type="button" size="icon" variant="ghost" aria-label={t("batchFlow.removeField")}
              onClick={() => change({ fields: step.fields.filter((item) => item !== field) })}><Trash2 /></Button>
          </div>
        )
      })}
      <Button type="button" size="sm" variant="outline" disabled={step.fields.length >= 8}
        onClick={() => change({ fields: [...step.fields, { key: crypto.randomUUID(), label: "", kind: "text" }] })}>
        <Plus />{t("batchFlow.addField")}
      </Button>
    </details>
  )
}

export function BatchProgress({ batch, companyId, locale, canComplete, canReview, onSaved }: {
  canReview?: boolean
  batch: FarmBatchDetail
  companyId: string
  locale: string
  canComplete: boolean
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const refreshERP = useAutomationRefresh()
  const { workflow, completions = [] } = batch
  if (!workflow) return null
  const blocked = completions.some((item) => item.automation && item.automation.status !== "verified")
  const count = completions.length - Number(blocked)
  const next = blocked ? undefined : workflow.steps[count]
  const sourceRequired = next?.automation ? automationSources[next.automation.kind] : next?.source
  const minutes = completions.reduce((sum, item) => sum + (item.details?.minutes ?? 0), 0)
  const reviewAllowed = !next?.review || (canReview && !completions.at(-1)?.mine)
  const canRecord = canComplete && reviewAllowed
  return (
    <section className="space-y-3 rounded-(--panel-radius) border bg-card p-(--panel-padding) text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold wrap-anywhere">{workflow.name} · {count}/{workflow.steps.length}</h2>
        {!next && !blocked && <span className="font-medium">{t("batchFlow.done")}</span>}
      </div>
      <progress className="block h-2 w-full accent-primary" aria-label={workflow.name} max={workflow.steps.length} value={count} />
      {minutes > 0 && <p>{t("batchFlow.totalTime", { minutes })}</p>}
      <ol className="divide-y">
        {workflow.steps.map((step, i) => {
          const saved = completions[i]
          return (
            <li key={i} className="flex flex-wrap items-center gap-3 py-3">
              <span className="flex size-7 items-center justify-center rounded-full bg-muted tabular-nums">
                {i < count ? <Check className="size-4" aria-label={t("batchFlow.done")} /> : i + 1}
              </span>
              <div className="min-w-32 flex-1 wrap-anywhere">
                <p className={step === next ? "font-semibold" : ""}>{step.name}</p>
                {step.team && <p className="text-muted-foreground">{step.team}</p>}
                {step.review && <p>{t("batchFlow.signOff")}</p>}
                {step.automation && <p className="font-medium">{t(`batchFlow.auto_${step.automation.kind}`)}</p>}
                {!saved && step.source && <JobRecordLink source={step.source} />}
                {saved?.details?.record && <JobRecordLink {...saved.details.record} />}
                {saved?.automation && <AutomationStatus action={saved.automation} companyId={companyId}
                  batchId={batch.id} stepNumber={saved.stepNumber} canRetry={canComplete} onSaved={onSaved} />}
                {saved?.recordUnavailable && <p role="status">{t("batchFlow.unavailable")}</p>}
                {saved?.details?.values?.map((value, j) => (
                  <p key={j}>{step.fields?.[j]?.label} · {step.fields?.[j]?.kind === "check" ? "✓" : value}</p>
                ))}
                {saved && <p className="text-muted-foreground">
                  {farmDateLabel(saved.businessDate, locale)}
                  {saved.quantity && ` · ${saved.quantity} ${step.unit}`}
                  {saved.details?.minutes && " · " + t("batchFlow.totalTime", { minutes: saved.details.minutes })}
                  {saved.note && ` · ${saved.note}`}
                </p>}
              </div>
              {step === next && canComplete && !reviewAllowed && <p role="status">{t("batchFlow.needReviewer")}</p>}
              {step === next && canRecord && (
                <Button size="sm" onClick={() => setEditing(true)}>{t("batchFlow.complete")}</Button>
              )}
            </li>
          )
        })}
      </ol>
      {editing && next && canRecord && (
        <FarmForm title={next.name} description={next.automation ? t(`batchFlow.explain_${next.automation.kind}`) : t(workflow.kind === "poultry" ? "batchFlow.poultryNote" : "batchFlow.productionNote")}
          submitLabel={next.automation ? t(`batchFlow.auto_${next.automation.kind}`) : t("batchFlow.complete")} onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); if (next.automation) refreshERP(); onSaved() }}
          onSave={(data, requestKey) => {
            const source = sourceRequired ?? jobSources.find((key) => key === fieldValue(data, "source"))
            const id = fieldValue(data, "recordId")
            if (source && !id) throw new FarmApiError(t("batchFlow.choose"), 400)
            return farmRequest(farmApiPath(companyId, `/${batch.id}/steps`), farmWrite("POST", {
              companyId, requestKey, stepNumber: completions.length + 1, expectedRevision: batch.revision,
              businessDate: fieldValue(data, "businessDate"), quantity: fieldValue(data, "quantity") || undefined,
              note: fieldValue(data, "note") || undefined,
              details: {
                record: source ? { source, id } : undefined,
                values: next.fields?.map((_, i) => fieldValue(data, "value-" + i)),
                minutes: Number(fieldValue(data, "minutes")) || undefined,
              },
            }))
          }}>
          <FarmDateField name="businessDate" label={t("farmBatches.businessDate")}
            defaultValue={batch.asOf} min={completions.at(-1)?.businessDate ?? batch.startDate} />
          {next.unit && <FarmField name="quantity" label={t("batchFlow.quantity", { unit: next.unit })}
            type="number" step={0.000001} min={0.000001} />}
          {next.fields?.map((field, i) => field.kind === "check" ? (
            <label key={i} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name={"value-" + i} value="true" required />{field.label}
            </label>
          ) : <FarmField key={i} name={"value-" + i} label={field.label} type={field.kind}
                 maxLength={240} step={field.kind === "number" ? 0.000001 : undefined} />)}
          <JobRecordField action={next.automation?.kind} required={sourceRequired} companyId={companyId} />
          <FarmField name="minutes" label={t("batchFlow.minutes")} type="number" step={1} min={1} max={1000000} required={false} />
          <FarmField name="note" label={t("batchFlow.note")} required={false} maxLength={500} />
        </FarmForm>
      )}
    </section>
  )
}
