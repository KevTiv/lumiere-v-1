"use client"

import { Fragment, useEffect, useState, type FormEvent } from "react"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import {
  radixSelectControlledValue,
  radixSelectItemValue,
  storedValueFromRadixSelect,
} from "@lumiere/ui/forms/utils/radix-select-empty-value"
import { companyRowsToSelectOptions, type CompanyLookupRow } from "@/lib/form-lookup"

const endpoint = "/api/ai/harness/privacy-policy"
const presets = {
  lessRestrictive: "Less restrictive",
  balanced: "Balanced",
  strict: "Strict",
} as const
const processingModes = {
  tenantApproved: "Allow tenant-approved external processing",
  approvedZeroRetention: "Allow verified zero-retention endpoints",
  privateOnly: "Private processing only",
} as const

type Preset = keyof typeof presets
type ProviderMode = keyof typeof processingModes
type Operation = { id: string; inputFields: string[]; result: string; release: string }
const marginOperation = "product_discount_comparison_v1"
const operationLabels: Record<string, string> = {
  [marginOperation]: "Compare discount room for selected products",
  expense_posting_review_v1: "Review monthly expense posting evidence",
}
const resultLabels: Record<string, string> = {
  product_winner: "The winning product, a tie, or an unavailable result",
  expense_posting_summary: "Expense totals by status, receipt and posting exceptions, and supporting record references",
}

type Override = {
  operationGrants?: Record<string, boolean>
  fields?: Record<string, boolean>
  allowMarginComparison?: boolean
  providerMode?: ProviderMode
  externalSearch?: boolean
}
type Policy = Required<Omit<Override, "operationGrants">> & Pick<Override, "operationGrants"> & {
  preset: Preset
  roles: Record<string, Override>
  users: Record<string, Override>
}
type PolicyDocument = { organizationId: string; revision: number; policy: Policy; fieldCatalog: string[]; operationCatalog: Operation[] }
type EffectivePreview = {
  privacy: { providerMode: ProviderMode; externalSearch: boolean; sensitiveFields: string[] }
  mayReadBuyingPrice: boolean
  operations: Record<string, { allowed: boolean; externalRelease: boolean }>
  maySeeWinner: boolean
  mayReleaseWinnerToModel: boolean
}

function PrivacySelect({ value, options, onChange, disabled }: {
  value: string
  options: readonly { value: string; label: string }[]
  onChange: (choice: string) => void
  disabled?: boolean
}) {
  return (
    <Select value={radixSelectControlledValue(value, options)} disabled={disabled}
      onValueChange={choice => onChange(storedValueFromRadixSelect(choice))}>
      <SelectTrigger><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map((option, index) => {
          const itemValue = radixSelectItemValue(option, index)
          return <SelectItem key={itemValue} value={itemValue}>{option.label}</SelectItem>
        })}
      </SelectContent>
    </Select>
  )
}

function boolOverride(value: string) {
  return value === "inherit" ? undefined : value === "yes"
}

function fieldOverride(fields: Override["fields"], field: string, value: string) {
  const updated = { ...fields }
  const choice = boolOverride(value)
  if (choice === undefined) delete updated[field]
  else updated[field] = choice
  return updated
}

function BoolSelect({ value, onChange, yes = "Allow", no = "Deny" }: {
  value?: boolean
  onChange: (choice: string) => void
  yes?: string
  no?: string
}) {
  return (
    <PrivacySelect value={value === undefined ? "inherit" : value ? "yes" : "no"} onChange={onChange}
      options={[{ value: "inherit", label: "Inherit" }, { value: "yes", label: yes }, { value: "no", label: no }]} />
  )
}

function FieldRules({ fields, catalog, tightenOnly = false, onChange }: {
  fields?: Override["fields"]
  catalog: readonly string[]
  tightenOnly?: boolean
  onChange: (fields: Record<string, boolean>) => void
}) {
  const [selected, setSelected] = useState("")
  const [filter, setFilter] = useState("")
  const entries = Object.entries(fields ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const available = catalog.filter(field => !Object.hasOwn(fields ?? {}, field))
  const suggestions = available.filter(field => field.includes(filter.trim().toLowerCase())).slice(0, 60)
  return (
    <div className="space-y-2">
      {entries.map(([field, value]) => (
        <label key={field} className="grid gap-1 sm:grid-cols-2 sm:items-center">
          <span className="break-all">{field}</span>
          {tightenOnly ? (
            <PrivacySelect value={value ? "yes" : "inherit"}
              onChange={choice => onChange(fieldOverride(fields, field, choice))}
              options={[{ value: "inherit", label: "Inherit" }, { value: "yes", label: "Sensitive" }]} />
          ) : <BoolSelect value={value} yes="Sensitive" no="Standard" onChange={choice => onChange(fieldOverride(fields, field, choice))} />}
        </label>
      ))}
      <label className="grid gap-1">Filter fields
        <Input value={filter} placeholder="product.standard_price" onChange={event => {
          setFilter(event.target.value)
          setSelected("")
        }} />
      </label>
      <div className="flex items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          <span>Add a field rule</span>
          <PrivacySelect value={selected} onChange={setSelected} options={[
            { value: "", label: "Select a field" },
            ...suggestions.map(field => ({ value: field, label: field })),
          ]} />
        </label>
        <Button type="button" variant="outline" disabled={!selected} onClick={() => {
          onChange(fieldOverride(fields, selected, "yes"))
          setSelected("")
        }}>Add</Button>
      </div>
    </div>
  )
}

export function TenantPrivacyPanel({ organizationId, companies, hideTitle = false }: { organizationId: string; companies: readonly CompanyLookupRow[]; hideTitle?: boolean }) {
  const [document, setDocument] = useState<PolicyDocument>()
  const [draft, setDraft] = useState<Policy>()
  const [group, setGroup] = useState<"roles" | "users">("roles")
  const [subject, setSubject] = useState("")
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ text: string; error?: true }>()
  const [loadVersion, setLoadVersion] = useState(0)
  const [previewCompany, setPreviewCompany] = useState("")
  const [previewActor, setPreviewActor] = useState("")
  const [preview, setPreview] = useState<{ draft: Policy; company: string; actor: string; result: EffectivePreview }>()
  const [previewPending, setPreviewPending] = useState(false)
  const [previewError, setPreviewError] = useState<string>()

  function apply(next: PolicyDocument) {
    if (next.organizationId !== organizationId) throw new Error("Organization changed")
    setDocument(next)
    setDraft(next.policy)
  }

  useEffect(() => {
    const request = new AbortController()
    setMessage(undefined)
    void fetch(endpoint, { cache: "no-store", signal: request.signal })
      .then(async response => {
        if (!response.ok) throw new Error()
        const next = await response.json() as PolicyDocument
        if (!request.signal.aborted) apply(next)
      })
      .catch(() => {
        if (!request.signal.aborted) setMessage({ text: "The organization privacy policy could not be loaded.", error: true })
      })
    return () => request.abort()
  }, [organizationId, loadVersion])

  if (!draft || !document) return (
    message ? (
      <ModuleDataNotice
        state={{
          status: "error",
          message: message.text,
          onRetry: () => setLoadVersion(version => version + 1),
        }}
      />
    ) : (
      <PageSkeleton kind="workspace" aria-label="Loading privacy policy…" />
    )
  )

  const strict = draft.preset === "strict"
  const subjectKey = subject.trim().toLowerCase().replace(/^0x/, "")
  const validSubject = group === "roles" ? /^[1-9][0-9]{0,19}$/.test(subjectKey) : /^[0-9a-f]{64}$/.test(subjectKey)
  const override = validSubject ? draft[group][subjectKey] : undefined
  const currentPreview = preview?.draft === draft && preview.company === previewCompany && preview.actor === previewActor
    ? preview.result
    : undefined
  const updateOverride = (next: Override) => setDraft({ ...draft, [group]: { ...draft[group], [subjectKey]: next } })
  const removeOverride = () => {
    const { [subjectKey]: removed, ...rest } = draft[group]
    if (removed) setDraft({ ...draft, [group]: rest })
  }

  async function previewAccess() {
    if (!draft || previewPending) return
    setPreviewPending(true)
    setPreviewError(undefined)
    setPreview(undefined)
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedOrganizationId: organizationId, companyId: previewCompany, actorIdentity: previewActor.trim(), policy: draft }),
      })
      if (!response.ok) throw new Error()
      setPreview({ draft, company: previewCompany, actor: previewActor, result: await response.json() as EffectivePreview })
    } catch {
      setPreviewError("Access could not be checked for that user and company.")
    } finally {
      setPreviewPending(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !draft || !document) return
    setSaving(true)
    setMessage(undefined)
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedOrganizationId: organizationId, expectedRevision: document.revision, policy: draft }),
      })
      if (response.status === 409) {
        setMessage({ text: "The organization or policy changed. Reload the settings page before saving.", error: true })
        return
      }
      if (!response.ok) throw new Error()
      apply(await response.json() as PolicyDocument)
      setMessage({ text: "Privacy policy saved." })
    } catch {
      setMessage({ text: "The privacy policy could not be saved.", error: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} className="max-w-3xl space-y-4 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      {!hideTitle && <h2 className="text-base font-semibold">Tenant AI privacy</h2>}
      <fieldset disabled={saving || previewPending} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1">Preset
            <PrivacySelect value={draft.preset} options={Object.entries(presets).map(([value, label]) => ({ value, label }))}
              onChange={choice => {
                const preset = choice as Preset
                setDraft({
                  ...draft,
                  preset,
                  providerMode: preset === "strict" ? "privateOnly" : draft.providerMode,
                  externalSearch: preset === "strict" ? false : draft.externalSearch,
                })
              }} />
          </label>
          <label className="grid gap-1">AI processing
            <PrivacySelect value={strict ? "privateOnly" : draft.providerMode} disabled={strict}
              options={Object.entries(processingModes).map(([value, label]) => ({ value, label }))}
              onChange={choice => setDraft({ ...draft, providerMode: choice as ProviderMode })} />
          </label>
        </div>
        <p className="text-muted-foreground">
          {draft.preset === "lessRestrictive" ? "Choose which fields to treat as sensitive."
            : draft.preset === "balanced" ? "Buying prices, supplier prices, and selected contact details start as sensitive."
              : "Strict keeps AI processing private, blocks external search, and starts with the Balanced field rules."}
          {" "}Free-form provider requests are blocked when sensitive fields apply.
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={!strict && draft.externalSearch} disabled={strict}
            onChange={event => setDraft({ ...draft, externalSearch: event.target.checked })} />
          Allow external search
        </label>
        <fieldset className="space-y-3 border-t pt-3">
          <legend className="font-medium">Protected calculations</legend>
          {document.operationCatalog.map(operation => (
            <div className="space-y-1" key={operation.id}>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={draft.operationGrants?.[operation.id] ?? (operation.id === marginOperation && draft.allowMarginComparison)}
                  onChange={event => {
                    const enabled = event.target.checked
                    setDraft({
                      ...draft,
                      operationGrants: { ...draft.operationGrants, [operation.id]: enabled },
                      allowMarginComparison: operation.id === marginOperation ? enabled : draft.allowMarginComparison,
                    })
                  }} />
                {operationLabels[operation.id] ?? operation.id}
              </label>
              <p className="text-muted-foreground">{resultLabels[operation.result] ?? operation.result}. {operation.release === "initiating_actor" ? "Only the requesting user can receive the result." : operation.release}</p>
              <details><summary>Input fields</summary><p className="break-words text-muted-foreground">{operation.inputFields.join(", ")}</p></details>
            </div>
          ))}
        </fieldset>
        <fieldset className="space-y-2 border-t pt-3">
          <legend className="font-medium">Organization field rules</legend>
          <p className="text-muted-foreground">These rules control disclosure to AI processors. ERP field permissions control who can read the buying price, stored as product.standard_price.</p>
          <FieldRules fields={draft.fields} catalog={document.fieldCatalog} onChange={fields => setDraft({ ...draft, fields })} />
        </fieldset>
        <fieldset className="space-y-3 border-t pt-3">
          <legend className="font-medium">Role and user rules</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">Apply to a
              <PrivacySelect value={group} options={[{ value: "roles", label: "Role" }, { value: "users", label: "User" }]}
                onChange={choice => {
                  setGroup(choice === "roles" ? "roles" : "users")
                  setSubject("")
                }} />
            </label>
            <label className="grid gap-1">{group === "roles" ? "Role ID" : "User identity"}
              <Input value={subject} list="tenant-privacy-subjects" maxLength={66} onChange={event => setSubject(event.target.value)} />
              <datalist id="tenant-privacy-subjects">
                {Object.keys(draft[group]).map(key => <option key={key} value={key} />)}
              </datalist>
            </label>
          </div>
          {validSubject ? (
            <div className="space-y-3">
              {document.operationCatalog.map(operation => (
                <label key={operation.id} className="grid gap-1 sm:grid-cols-2 sm:items-center">
                  {operationLabels[operation.id] ?? operation.id}
                  <BoolSelect value={override?.operationGrants?.[operation.id] ?? (operation.id === marginOperation ? override?.allowMarginComparison : undefined)}
                    onChange={choice => updateOverride({
                      ...override,
                      operationGrants: fieldOverride(override?.operationGrants, operation.id, choice),
                      allowMarginComparison: operation.id === marginOperation ? boolOverride(choice) : override?.allowMarginComparison,
                    })} />
                </label>
              ))}
              <label className="grid gap-1 sm:grid-cols-2 sm:items-center">Tighten AI processing
                <PrivacySelect value={override?.providerMode ?? ""} onChange={choice =>
                  updateOverride({ ...override, providerMode: choice ? choice as ProviderMode : undefined })}
                  options={[
                    { value: "", label: "Inherit" },
                    { value: "approvedZeroRetention", label: processingModes.approvedZeroRetention },
                    { value: "privateOnly", label: processingModes.privateOnly },
                  ]} />
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={override?.externalSearch === false}
                  onChange={event => updateOverride({ ...override, externalSearch: event.target.checked ? false : undefined })} />
                Block external search for this subject
              </label>
              <FieldRules key={`${group}:${subjectKey}`} fields={override?.fields} tightenOnly
                catalog={document.fieldCatalog} onChange={fields => updateOverride({ ...override, fields })} />
              {override ? <Button type="button" variant="outline" onClick={removeOverride}>Remove subject rules</Button> : null}
            </div>
          ) : null}
        </fieldset>
        <fieldset className="space-y-2 border-t pt-3">
          <legend className="font-medium">Preview a user's access</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">Company
              <PrivacySelect value={previewCompany} onChange={setPreviewCompany} options={[
                { value: "", label: "Select a company" },
                ...companyRowsToSelectOptions(companies).filter(({ value }) => value !== ""),
              ]} />
            </label>
            <label className="grid gap-1">User identity
              <Input value={previewActor} maxLength={66} onChange={event => setPreviewActor(event.target.value)} />
            </label>
          </div>
          <Button type="button" variant="outline" disabled={!previewCompany || !/^(?:0x)?[0-9a-f]{64}$/i.test(previewActor.trim())}
            onClick={() => void previewAccess()}>{previewPending ? "Checking…" : "Check access"}</Button>
          {previewError ? <p role="alert">{previewError}</p> : null}
          {currentPreview ? (
            <dl className="grid gap-1 sm:grid-cols-2" aria-live="polite">
              <dt>Read buying price</dt><dd>{currentPreview.mayReadBuyingPrice ? "Allowed" : "Denied"}</dd>
              {document.operationCatalog.map(operation => (
                <Fragment key={operation.id}>
                  <dt>{operationLabels[operation.id] ?? operation.id}</dt>
                  <dd>{currentPreview.operations[operation.id]?.allowed ? "Allowed" : "Denied"}</dd>
                </Fragment>
              ))}
              <dt>See the winner</dt><dd>{currentPreview.maySeeWinner ? "Allowed" : "Denied"}</dd>
              <dt>Send the winner to a model</dt><dd>{currentPreview.mayReleaseWinnerToModel ? "Allowed" : "Denied"}</dd>
              <dt>AI processing</dt><dd>{processingModes[currentPreview.privacy.providerMode]}</dd>
              <dt>External search</dt><dd>{currentPreview.privacy.externalSearch ? "Enabled by tenant policy" : "Blocked by tenant policy"}</dd>
            </dl>
          ) : null}
        </fieldset>
        <div className="flex items-center gap-2">
          <Button type="submit">{saving ? "Saving…" : "Save policy"}</Button>
          <Button type="button" variant="outline" onClick={() => {
            setDraft(undefined)
            setLoadVersion(version => version + 1)
          }}>Reload policy</Button>
        </div>
      </fieldset>
      {message ? <p role={message.error ? "alert" : "status"}>{message.text}</p> : null}
    </form>
  )
}
