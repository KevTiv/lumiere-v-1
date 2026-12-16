'use client'
import { i18n, useTranslation } from "@lumiere/i18n"
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useErpSession } from '@lumiere/erp-session'
import { DashboardHeader } from '@lumiere/ui/pages/dashboard-header'
import { ComposedCollectionDetailHost } from '@lumiere/ui/composed/ComposedCollectionDetailHost'
import { Button } from '@lumiere/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@lumiere/ui/components/field'
import { Input } from '@lumiere/ui/components/input'
import { decodePreviewOptions, decodePreviewResponse } from '@lumiere/presentation-core/preview-decoder'
import { decodeSavedDraft, decodeSavedDraftList } from '@lumiere/presentation-core/saved-draft-decoder'
import type { ModuleDraft, PageNode } from '@lumiere/presentation-core/module-contract'
import type { PreviewOptions, PreviewRequest, PreviewResponse } from '@lumiere/presentation-core/preview-contract'
import type { SavedDraft, SavedDraftList, SavedDraftSummary } from '@lumiere/presentation-core'
import { createInitialDraft, draftScopeKey, saveRequest, stateAfterConflict, stateAfterSave, stateFromSavedDraft, type DraftEditorState, updateDraft } from './draft-state'

export function PreviewComposer({ organizationId }: { organizationId: number }) {
  const { identity, activeCompanyId, activeCompanyReady } = useErpSession()
  if (!identity || !activeCompanyReady) {
    return <p role="status">Loading preview workspace…</p>
  }
  const companyId = activeCompanyId && activeCompanyId > 0 ? String(activeCompanyId) : undefined
  return <Composer
    key={`${organizationId}:${identity}:${companyId ?? 'no-company'}`}
    organizationId={organizationId}
    identity={identity}
    companyId={companyId}
  />
}

class ResponseError extends Error {
  constructor(readonly status: number, readonly body: unknown) { super(i18n.t("presentation-preview.previewComposer.requestFailed")) }
}

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new ResponseError(response.status, body)
  return body
}

function savedList(value: unknown): SavedDraftList { return decodeSavedDraftList(value) }

function serverRevision(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const revision = (value as { revision?: unknown }).revision
  return typeof revision === 'string' ? revision : null
}

function firstNode(definition: ModuleDraft, kind: PageNode['kind']): PageNode | undefined {
  return definition.pages.flatMap((page) => page.nodes).find((node) => node.kind === kind)
}

function updateNode(definition: ModuleDraft, kind: PageNode['kind'], fields: string[]): ModuleDraft {
  let changed = false
  const pages = definition.pages.map((page) => ({ ...page, nodes: page.nodes.map((node) => {
    if (!changed && node.kind === kind) { changed = true; return { ...node, fields } }
    return node
  }) }))
  return changed ? { ...definition, pages } : definition
}

function fieldsFor(definition: ModuleDraft, kind: PageNode['kind']): string[] {
  const node = firstNode(definition, kind)
  return node && (node.kind === 'collection' || node.kind === 'detail') ? [...node.fields] : []
}

function evidenceIds(value: string): string[] | null {
  const parts = value.split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.some((id) => !/^[1-9][0-9]*$/.test(id))) return null
  return [...new Set(parts)]
}

function Composer({ organizationId, identity, companyId }: { organizationId: number; identity: string | null; companyId: string | undefined }) {
  const { t } = useTranslation()
  const titleInput = useRef<HTMLInputElement>(null)
  const previewHeading = useRef<HTMLHeadingElement>(null)
  const moduleKey = 'collections-preview'
  const scopeKey = draftScopeKey(organizationId, identity, moduleKey)
  const [options, setOptions] = useState<PreviewOptions | null>(null)
  const [draft, setDraft] = useState<DraftEditorState | null>(null)
  const [savedSummary, setSavedSummary] = useState<SavedDraftSummary | null>(null)
  const [pendingSaved, setPendingSaved] = useState<SavedDraft | null>(null)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedRevision, setSavedRevision] = useState<string>()
  const [result, setResult] = useState<{ key: string; value: PreviewResponse } | null>(null)
  const [conflict, setConflict] = useState(false)
  const [decisionIdsInput, setDecisionIdsInput] = useState('')
  const [claimIdsInput, setClaimIdsInput] = useState('')
  const activeRequest = useRef<AbortController | null>(null)
  const scopeRequest = useRef<AbortController | null>(null)
  const saveRequestRef = useRef<AbortController | null>(null)
  const reopenRequestRef = useRef<AbortController | null>(null)
  const scopeKeyRef = useRef(scopeKey)
  const key = JSON.stringify([companyId, draft?.definition, decisionIdsInput, claimIdsInput])
  const currentPreview = result?.key === key ? result.value : null
  useEffect(() => {
    if (currentPreview) previewHeading.current?.focus()
  }, [currentPreview])
  const binding = draft?.definition.evidenceBinding
  const boundElsewhere = Boolean(binding && binding.companyId !== companyId)
  const visibleDecisions = boundElsewhere ? '' : (binding?.decisionIds.join(', ') ?? '')
  const visibleClaims = boundElsewhere ? '' : (binding?.claimIds.join(', ') ?? '')
  const evidenceDirty = decisionIdsInput.trim() !== visibleDecisions || claimIdsInput.trim() !== visibleClaims

  const dirtyRef = useRef(false)
  dirtyRef.current = Boolean(draft?.dirty || evidenceDirty)

  const loadSavedDraft = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`/api/presentation/drafts/${encodeURIComponent(moduleKey)}`, { signal, cache: 'no-store' })
    const saved = decodeSavedDraft(await readResponse(response))
    if (saved.moduleKey !== moduleKey) throw new Error(i18n.t("presentation-preview.previewComposer.savedDraftModuleKeyMismatch"))
    return saved
  }, [t])

  useEffect(() => {
    const controller = new AbortController()
    scopeRequest.current?.abort()
    scopeRequest.current = controller
    activeRequest.current?.abort()
    saveRequestRef.current?.abort()
    reopenRequestRef.current?.abort()
    scopeKeyRef.current = scopeKey
    setOptions(null); setDraft(null); setSavedSummary(null); setPendingSaved(null); setResult(null); setConflict(false); setError(undefined); setSaving(false)
    void Promise.all([
      fetch('/api/presentation/preview', { signal: controller.signal, cache: 'no-store' }).then(readResponse).then(decodePreviewOptions),
      fetch('/api/presentation/drafts', { signal: controller.signal, cache: 'no-store' }).then(readResponse).then(savedList),
    ]).then(async ([previewOptions, list]) => {
      if (controller.signal.aborted) return
      setOptions(previewOptions)
      const summary = list.drafts.find((entry) => entry.moduleKey === moduleKey) ?? null
      setSavedSummary(summary)
      if (summary) {
        const saved = await loadSavedDraft(controller.signal)
        if (!controller.signal.aborted) setDraft(stateFromSavedDraft(saved))
      } else {
        const initial = createInitialDraft(previewOptions.applicationContract)
        const defaults = ['id', 'name', 'state', 'amount_total'].filter((field) => previewOptions.fields.includes(field))
        setDraft({ definition: updateNode(updateNode(initial, 'collection', defaults), 'detail', defaults), revision: null, dirty: false, conflictRevision: null })
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t("presentation-preview.previewComposer.unableToLoadDrafts"))
    })
    return () => {
      controller.abort()
      activeRequest.current?.abort()
      saveRequestRef.current?.abort()
      reopenRequestRef.current?.abort()
    }
  }, [loadSavedDraft, scopeKey])

  useEffect(() => {
    setDecisionIdsInput(visibleDecisions)
    setClaimIdsInput(visibleClaims)
  }, [visibleDecisions, visibleClaims])

  async function reopen() {
    reopenRequestRef.current?.abort()
    const controller = new AbortController()
    reopenRequestRef.current = controller
    const requestScope = scopeKey
    try {
      const saved = await loadSavedDraft(controller.signal)
      if (controller.signal.aborted || scopeKeyRef.current !== requestScope) return
      if (dirtyRef.current) setPendingSaved(saved)
      else applySavedDraft(saved)
      setError(undefined)
    } catch (reason: unknown) {
      if (!controller.signal.aborted && scopeKeyRef.current === requestScope) setError(reason instanceof Error ? reason.message : t("presentation-preview.previewComposer.unableToReopenSavedDraft"))
    }
  }

  function editDefinition(next: ModuleDraft) {
    setDraft((current) => current ? updateDraft(current, next) : current)
    setSavedRevision(undefined)
  }
  function applySavedDraft(saved: SavedDraft) {
    const next = saved.definition.evidenceBinding
    setDecisionIdsInput(next?.companyId === companyId ? next?.decisionIds.join(', ') ?? '' : '')
    setClaimIdsInput(next?.companyId === companyId ? next?.claimIds.join(', ') ?? '' : '')
    setDraft(stateFromSavedDraft(saved))
    setPendingSaved(null)
    setConflict(false)
    setSavedRevision(undefined)
  }
  function toggle(kind: PageNode['kind'], field: string) {
    if (!draft) return
    const current = fieldsFor(draft.definition, kind)
    const fields = current.includes(field) ? current.filter((value) => value !== field) : [...current, field]
    if (fields.length <= 32) editDefinition(updateNode(draft.definition, kind, fields))
  }

  function editorDefinition(definition: ModuleDraft, companyId: string): ModuleDraft | undefined {
    const decisionIds = evidenceIds(decisionIdsInput)
    const claimIds = evidenceIds(claimIdsInput)
    if (!decisionIds || !claimIds || !/^[1-9][0-9]*$/.test(companyId)) {
      setError(t("presentation-preview.previewComposer.evidenceDecisionAndClaimIDsMustBePositiveCommaSeparatedIntegers")); return
    }
    if (claimIds.length > 0 && decisionIds.length === 0) {
      setError(t("presentation-preview.previewComposer.evidenceClaimsCannotBeBoundWithoutAtLeastOneAcceptedDecision")); return
    }
    return {
      ...definition,
      evidenceBinding: decisionIds.length > 0
        ? { companyId, decisionIds, claimIds }
        : null,
    }
  }

  async function preview() {
    if (!options || !draft || !companyId || boundElsewhere) return
    const definition = editorDefinition(draft.definition, companyId)
    if (!definition) return
    activeRequest.current?.abort()
    const controller = new AbortController(); activeRequest.current = controller
    setLoading(true); setError(undefined); setResult(null)
    try {
      const response = await fetch('/api/presentation/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ companyId, definition } satisfies PreviewRequest), signal: controller.signal, cache: 'no-store' })
      const value = decodePreviewResponse(await readResponse(response))
      if (value.definition.moduleId !== moduleKey || (value.definition.baseRevision ?? null) !== (definition.baseRevision ?? null)) {
        throw new Error(t('specialistTools.previewMismatch'))
      }
      if (!controller.signal.aborted) setResult({ key, value })
    } catch (reason: unknown) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t("presentation-preview.previewComposer.unableToLoadPreview")) }
    finally { if (!controller.signal.aborted) setLoading(false) }
  }

  async function save() {
    if (!draft || !companyId || boundElsewhere || conflict || saving) return
    const submittedDefinition = editorDefinition(draft.definition, companyId)
    if (!submittedDefinition) return
    saveRequestRef.current?.abort()
    const controller = new AbortController()
    saveRequestRef.current = controller
    const requestScope = scopeKey
    setSaving(true); setError(undefined)
    try {
      const response = await fetch('/api/presentation/drafts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(saveRequest({ ...draft, definition: submittedDefinition })), signal: controller.signal })
      const saved = decodeSavedDraft(await readResponse(response))
      if (saved.moduleKey !== moduleKey) throw new Error(i18n.t("presentation-preview.previewComposer.savedDraftModuleKeyMismatch"))
      if (controller.signal.aborted || scopeKeyRef.current !== requestScope) return
      setDraft((current) => current ? stateAfterSave(current, saved, draft.definition) : current)
      setSavedSummary({ moduleKey: saved.moduleKey, title: saved.definition.title, revision: saved.revision })
      setSavedRevision(saved.revision)
      setConflict(false)
    } catch (reason: unknown) {
      if (controller.signal.aborted || scopeKeyRef.current !== requestScope) return
      if (reason instanceof ResponseError && reason.status === 409) {
        setDraft((current) => current ? stateAfterConflict(current, serverRevision(reason.body)) : current); setConflict(true)
      } else setError(reason instanceof Error ? reason.message : t("presentation-preview.previewComposer.unableToSaveDraft"))
    } finally {
      if (!controller.signal.aborted && scopeKeyRef.current === requestScope) setSaving(false)
    }
  }

  const collectionFields = useMemo(() => fieldsFor(draft?.definition ?? createInitialDraft(''), 'collection'), [draft])
  const detailFields = useMemo(() => fieldsFor(draft?.definition ?? createInitialDraft(''), 'detail'), [draft])
  if (!draft) return <div className="space-y-4">
    <DashboardHeader title={t("presentation-preview.previewComposer.modulePreview")} />
    <p role={error ? 'alert' : 'status'}>{error ?? t("presentation-preview.previewComposer.loadingSavedDrafts")}</p>
  </div>

  return <div className="mx-auto max-w-5xl space-y-6">
    <DashboardHeader title={t("presentation-preview.previewComposer.modulePreview")} description="Choose fields for accounting entries in your active company. Saved definitions are private to you in this organization." />
    {!companyId ? <p role="status">{t("presentation-preview.previewComposer.selectAnActiveCompanyToPreviewThisDraft")}</p> : null}
    {boundElsewhere ? <p role="status">Switch to the company that owns this draft’s evidence to preview or update it.</p> : null}
    {savedRevision && !draft.dirty && !evidenceDirty ? <p role="status">Draft saved.</p> : null}
    {conflict ? <div role="alert" className="space-y-2"><p>{t("presentation-preview.previewComposer.thisDraftChangedElsewhereYourEditsArePreserved")}</p><Button type="button" onClick={() => void reopen()}>{t("presentation-preview.previewComposer.reloadSavedDraft")}</Button></div> : null}
    {pendingSaved ? <div role="alert" className="space-y-2"><p>{t("presentation-preview.previewComposer.aNewerSavedDraftIsAvailable")}</p><Button type="button" onClick={() => applySavedDraft(pendingSaved)}>{t("presentation-preview.previewComposer.loadSavedDraft")}</Button><Button type="button" variant="ghost" onClick={() => setPendingSaved(null)}>{t("common.discardChanges.keep")}</Button></div> : null}
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void preview() }}>
      <fieldset className="space-y-4">
        <Field>
          <FieldLabel htmlFor="presentation-module-title">{t("presentation-preview.previewComposer.moduleTitle")}</FieldLabel>
          <Input
            ref={titleInput}
            id="presentation-module-title"
            value={draft.definition.title}
            maxLength={160}
            required
            onChange={(event) => editDefinition({ ...draft.definition, title: event.target.value })}
          />
        </Field>
        {options && <div className="grid gap-4 sm:grid-cols-2">
          <fieldset>
            <legend className="font-semibold">{t("presentation-preview.previewComposer.collectionFields")}</legend>
            {options.fields.map((field) => (
              <label key={field} className="block">
                <input type="checkbox" checked={collectionFields.includes(field)} onChange={() => toggle('collection', field)} />
                {' '}{field.replaceAll('_', ' ')}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend className="font-semibold">{t("presentation-preview.previewComposer.detailFields")}</legend>
            {options.fields.map((field) => (
              <label key={field} className="block">
                <input type="checkbox" checked={detailFields.includes(field)} onChange={() => toggle('detail', field)} />
                {' '}{field.replaceAll('_', ' ')}
              </label>
            ))}
          </fieldset>
        </div>}
        {!boundElsewhere && <FieldGroup className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="presentation-decision-ids">{t("presentation-preview.previewComposer.acceptedDecisionIDs")}</FieldLabel>
            <Input disabled={saving} id="presentation-decision-ids" placeholder="12, 18" value={decisionIdsInput} onChange={(event) => setDecisionIdsInput(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="presentation-claim-ids">{t("presentation-preview.previewComposer.linkedClaimIDsOptional")}</FieldLabel>
            <Input disabled={saving} id="presentation-claim-ids" placeholder="4, 7" value={claimIdsInput} onChange={(event) => setClaimIdsInput(event.target.value)} />
          </Field>
        </FieldGroup>}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!options || !companyId || boundElsewhere || loading || saving}>{t("presentation-preview.previewComposer.previewModule")}</Button>
        <Button type="button" variant="secondary" disabled={!companyId || boundElsewhere || saving || conflict || (!draft.dirty && !evidenceDirty)} onClick={() => void save()}>{t("purchasing.forms.refinement.saveDraft")}</Button>
        {savedSummary ? <Button type="button" variant="ghost" disabled={saving} onClick={() => void reopen()}>{t("presentation-preview.previewComposer.reopenSavedDraft")}</Button> : null}
      </div>
    </form>
    {currentPreview ? <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 ref={previewHeading} tabIndex={-1} className="scroll-mt-20 text-xl font-semibold [overflow-wrap:anywhere]">
          {currentPreview.definition.title}
        </h2>
        <p className="text-sm text-muted-foreground">
          {draft.revision ? t('specialistTools.revision', { revision: draft.revision }) : t('specialistTools.newDraft')}
          {draft.dirty || evidenceDirty ? ' · ' + t('specialistTools.unsaved') : null}
        </p>
      </div>
      <Button type="button" variant="outline" onClick={() => {
        setResult(null)
        titleInput.current?.focus()
      }}>{t('specialistTools.backToEditor')}</Button>
    </div> : null}
    <ComposedCollectionDetailHost preview={currentPreview} loading={loading} error={error} />
  </div>
}
