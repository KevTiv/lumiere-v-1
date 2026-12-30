"use client"

import { useId, useLayoutEffect, useRef, useState } from "react"
import { Badge } from "@lumiere/ui/components/badge"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { postPrivateExpense } from "./symbolic-expense-http"
import type { ReviewScope } from "./symbolic-expense-model"
import {
  GRANT_DURATION_OPTIONS,
  buildActivationPayload,
  buildEndpointPayload,
  buildGrantPayload,
  buildRevokePayload,
  computeGrantExpiryUnix,
  draftFromEndpoint,
  emptyEndpointDraft,
  formatUnixUtc,
  isEndpointExpired,
  personalGrantStatus,
  readConsentState,
  type ConsentEndpoint,
  type ConsentState,
  type EndpointFormDraft,
  type GrantDurationDays,
  type PersonalGrantStatus,
} from "./symbolic-expense-consent"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

type Props = {
  scope: ReviewScope
  companyName: string
  consent: ConsentState
  onConsentChange: (consent: ConsentState) => void
  onDenied: () => void
  onUnavailable: () => void
}

type PendingConfirm =
  | { kind: "activation"; endpointId: string; enabled: boolean }
  | { kind: "grant"; endpointId: string; days: GrantDurationDays }
  | { kind: "revoke"; endpointId: string }

type Notice =
  | { kind: "status"; text: string }
  | { kind: "alert"; text: string }

const GRANT_STATUS_COPY: Record<
  PersonalGrantStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  active: { label: "Active", variant: "default" },
  not_granted: { label: "Not granted", variant: "outline" },
  expired: { label: "Expired", variant: "secondary" },
  revoked: { label: "Revoked", variant: "destructive" },
  stale: { label: "Stale (endpoint updated)", variant: "destructive" },
  inactive: { label: "Inactive", variant: "secondary" },
}

// Mounted inside SymbolicExpenseReview's keyed ReviewForm so company, session,
// period, or page-visibility changes immediately unmount and abort in-flight work.
export function SymbolicExpenseConsent({
  scope,
  companyName,
  consent,
  onConsentChange,
  onDenied,
  onUnavailable,
}: Props) {
  const formId = useId()
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)
  const [durationByEndpoint, setDurationByEndpoint] = useState<Record<string, GrantDurationDays>>({})
  const [editor, setEditor] = useState<{ mode: "create" | "edit"; draft: EndpointFormDraft } | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])

  function durationFor(endpointId: string): GrantDurationDays {
    return durationByEndpoint[endpointId] ?? 7
  }

  async function reloadList(signal: AbortSignal): Promise<"ok" | "denied" | "unavailable"> {
    const response = await postPrivateExpense(scope, "consent/list", { companyId: scope.companyId }, signal)
    signal.throwIfAborted()
    if (response.status === 401 || response.status === 403) return "denied"
    if (!response.ok) return "unavailable"
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim()
    if (mime !== "application/json") return "unavailable"
    const next = readConsentState(await response.json(), scope)
    signal.throwIfAborted()
    if (!next) return "unavailable"
    onConsentChange(next)
    return "ok"
  }

  async function refresh() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setNotice(null)
    setPendingConfirm(null)
    try {
      const outcome = await reloadList(controller.signal)
      if (controller.signal.aborted) return
      if (outcome === "denied") {
        onDenied()
      } else if (outcome === "unavailable") {
        setNotice({ kind: "alert", text: "Could not refresh external client consent status. Try again." })
      } else {
        setNotice({ kind: "status", text: "Consent status refreshed." })
      }
    } catch {
      if (!controller.signal.aborted) {
        setNotice({ kind: "alert", text: "Could not refresh external client consent status. Try again." })
      }
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  async function mutate(
    endpoint: "consent/endpoint" | "consent/activation" | "consent/grant",
    body: object,
    successMessage: string,
    closeEditor = false,
  ) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setNotice(null)
    setFormError(null)
    try {
      const response = await postPrivateExpense(scope, endpoint, body, controller.signal)
      controller.signal.throwIfAborted()
      if (response.status === 401 || response.status === 403) {
        onDenied()
        return
      }
      if (response.status === 409) {
        setPendingConfirm(null)
        setEditor(null)
        const outcome = await reloadList(controller.signal)
        if (controller.signal.aborted) return
        if (outcome === "denied") {
          onDenied()
          return
        }
        setNotice({
          kind: "alert",
          text: "This endpoint or grant revision changed. Status was refreshed—review before trying again.",
        })
        return
      }
      if (response.status !== 204 && !response.ok) {
        setNotice({ kind: "alert", text: "The consent change could not be saved. Verify your access and values." })
        return
      }
      setPendingConfirm(null)
      if (closeEditor) setEditor(null)
      const outcome = await reloadList(controller.signal)
      if (controller.signal.aborted) return
      if (outcome === "denied") {
        onDenied()
      } else if (outcome === "unavailable") {
        onUnavailable()
      } else {
        setNotice({ kind: "status", text: successMessage })
      }
    } catch {
      if (!controller.signal.aborted) {
        setNotice({ kind: "alert", text: "The consent change could not be confirmed. Refresh status before trying again." })
      }
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  function handleSaveEndpoint(event: React.FormEvent) {
    event.preventDefault()
    if (!editor || !consent.canConfigureEndpoints) return
    const built = buildEndpointPayload(scope.companyId, editor.draft, consent.nowUnix)
    if (!built.ok) {
      setFormError(built.error)
      return
    }
    const successText = editor.mode === "create"
      ? "External client endpoint registered. Tenant activation is required before grants can be issued."
      : "External client endpoint updated. Tenant activation was reset to disabled and existing grants must be renewed."
    void mutate("consent/endpoint", built.payload, successText, true)
  }

  function handleConfirmActivation(endpoint: ConsentEndpoint, enabled: boolean) {
    if (!consent.canManageTenantActivation) return
    const payload = buildActivationPayload(scope.companyId, endpoint, enabled, consent.nowUnix)
    if (!payload) {
      setNotice({ kind: "alert", text: "Expired endpoints cannot be enabled. Update the validity window first." })
      return
    }
    void mutate(
      "consent/activation",
      payload,
      enabled
        ? "External client enabled for this company. Eligible members can now issue bounded personal grants."
        : "External client disabled for this company. Outstanding grants can no longer submit proposals.",
    )
  }

  function handleConfirmGrant(endpoint: ConsentEndpoint, days: GrantDurationDays) {
    if (!consent.canManagePersonalGrant) return
    const payload = buildGrantPayload(scope.companyId, endpoint, days, consent.nowUnix)
    if (!payload) {
      setNotice({ kind: "alert", text: "Cannot grant consent for a disabled or expired endpoint." })
      return
    }
    void mutate(
      "consent/grant",
      payload,
      "Personal consent grant saved. The client can only propose unbound layouts for your review in Reports.",
    )
  }

  function handleConfirmRevoke(endpoint: ConsentEndpoint) {
    if (!consent.canManagePersonalGrant) return
    const payload = buildRevokePayload(scope.companyId, endpoint)
    if (!payload) return
    void mutate(
      "consent/grant",
      payload,
      "Personal consent grant revoked. Outstanding proposals from this client are invalidated.",
    )
  }

  return (
    <section
      aria-label="External client consent"
      className="ph-no-capture ph-mask min-w-0 space-y-4 border-t pt-4 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h4 className="font-semibold">External client consent · {companyName}</h4>
          <p className="text-muted-foreground">
            External clients require three separate approvals: platform endpoint verification, tenant activation, and your bounded personal grant.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {consent.canConfigureEndpoints && !editor && (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => {
                setFormError(null)
                setPendingConfirm(null)
                setEditor({ mode: "create", draft: emptyEndpointDraft(consent.nowUnix) })
              }}
            >
              Register external endpoint
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>
            Refresh consent status
          </Button>
        </div>
      </div>

      {notice && (
        <p
          role={notice.kind === "alert" ? "alert" : "status"}
          className={notice.kind === "alert" ? "text-destructive" : "text-muted-foreground"}
        >
          {notice.text}
        </p>
      )}

      {consent.canConfigureEndpoints && editor && (
        <ValidatedForm
          aria-labelledby={`${formId}-heading`}
          onSubmit={handleSaveEndpoint}
          className="min-w-0 space-y-3 rounded-(--panel-radius) border bg-muted/30 p-(--panel-padding) sm:p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 id={`${formId}-heading`} className="font-semibold">
              {editor.mode === "create"
                ? "Register external client endpoint"
                : `Update endpoint registration (expected revision ${editor.draft.expectedRevision})`}
            </h5>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditor(null)
                setFormError(null)
              }}
            >
              Cancel
            </Button>
          </div>
          {editor.mode === "edit" && (
            <p className="text-xs text-muted-foreground">
              Saving an endpoint update increments its revision and resets tenant activation to disabled. Tenant re-activation and fresh personal grants will be required.
            </p>
          )}
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 font-medium">
              Endpoint ID
              <Input
                value={editor.draft.endpointId}
                required
                readOnly={editor.mode === "edit"}
                autoComplete="off"
                placeholder="claude-desktop-eu"
                onChange={e => setEditor({ ...editor, draft: { ...editor.draft, endpointId: e.target.value } })}
              />
            </label>
            <label className="grid min-w-0 gap-1 font-medium">
              Client ID
              <Input
                value={editor.draft.clientId}
                required
                autoComplete="off"
                placeholder="client-symbolic-v1"
                onChange={e => setEditor({ ...editor, draft: { ...editor.draft, clientId: e.target.value } })}
              />
            </label>
            <label className="grid min-w-0 gap-1 font-medium">
              OAuth Issuer (HTTPS)
              <Input
                value={editor.draft.issuer}
                required
                autoComplete="off"
                placeholder="https://issuer.example.com"
                onChange={e => setEditor({ ...editor, draft: { ...editor.draft, issuer: e.target.value } })}
              />
            </label>
            <label className="grid min-w-0 gap-1 font-medium">
              OAuth Audience (HTTPS)
              <Input
                value={editor.draft.audience}
                required
                autoComplete="off"
                placeholder="https://api.lumiere.example.com/mcp"
                onChange={e => setEditor({ ...editor, draft: { ...editor.draft, audience: e.target.value } })}
              />
            </label>
            <label className="grid min-w-0 gap-1 font-medium">
              Placement generation
              <Input
                type="number"
                min={1}
                step={1}
                required
                value={editor.draft.placementGeneration}
                onChange={e => setEditor({ ...editor, draft: { ...editor.draft, placementGeneration: e.target.value } })}
              />
            </label>
            <label className="grid min-w-0 gap-1 font-medium">
              Valid until (UTC date)
              <Input
                type="date"
                required
                value={editor.draft.validUntilDate}
                onChange={e => setEditor({ ...editor, draft: { ...editor.draft, validUntilDate: e.target.value } })}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={editor.draft.zeroRetention}
              onChange={e => setEditor({ ...editor, draft: { ...editor.draft, zeroRetention: e.target.checked } })}
            />
            Zero retention verified for this external client
          </label>
          {formError && <p role="alert" className="text-destructive">{formError}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {editor.mode === "create" ? "Save endpoint registration" : "Update endpoint registration"}
            </Button>
          </div>
        </ValidatedForm>
      )}

      {consent.endpoints.length === 0 ? (
        <p role="status" className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-muted-foreground">
          No external client endpoints are registered for this company.
        </p>
      ) : (
        <div className="space-y-3">
          {consent.endpoints.map(endpoint => {
            const expired = isEndpointExpired(endpoint, consent.nowUnix)
            const validUntil = formatUnixUtc(endpoint.validUntilUnix)
            const grantStatus = personalGrantStatus(endpoint, consent.nowUnix)
            const statusCopy = GRANT_STATUS_COPY[grantStatus]
            const selectedDays = durationFor(endpoint.endpointId)
            const previewExpiry = computeGrantExpiryUnix(consent.nowUnix, endpoint.validUntilUnix, selectedDays)
            const grantExpiryDisplay = endpoint.grant ? formatUnixUtc(endpoint.grant.expiresAtUnix) : null
            const isConfirmingActivation =
              pendingConfirm?.kind === "activation" && pendingConfirm.endpointId === endpoint.endpointId
            const isConfirmingGrant =
              pendingConfirm?.kind === "grant" && pendingConfirm.endpointId === endpoint.endpointId
            const isConfirmingRevoke =
              pendingConfirm?.kind === "revoke" && pendingConfirm.endpointId === endpoint.endpointId
            const canGrantNow = consent.canManagePersonalGrant && endpoint.enabled && !expired && previewExpiry !== null
            const canRevokeNow = consent.canManagePersonalGrant && endpoint.grant !== null && !endpoint.grant.revoked

            return (
              <article
                key={endpoint.endpointRowId}
                aria-label={`External client ${endpoint.clientId}`}
                className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding) sm:p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h5 className="break-all font-semibold">
                        Client <bdi>{endpoint.clientId}</bdi>
                      </h5>
                      <Badge variant={endpoint.zeroRetention ? "default" : "destructive"}>
                        {endpoint.zeroRetention ? "Zero retention" : "Retention unverified"}
                      </Badge>
                      <Badge variant={endpoint.enabled && !expired ? "default" : "secondary"}>
                        {endpoint.enabled ? "Tenant enabled" : "Tenant disabled"}
                      </Badge>
                      {expired && <Badge variant="destructive">Endpoint expired</Badge>}
                    </div>
                    <p className="break-all text-xs text-muted-foreground">
                      Endpoint ID <bdi>{endpoint.endpointId}</bdi> · Revision v{endpoint.revision} · Placement #{endpoint.placementGeneration}
                    </p>
                  </div>
                  {consent.canConfigureEndpoints && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setFormError(null)
                        setPendingConfirm(null)
                        setEditor({ mode: "edit", draft: draftFromEndpoint(endpoint) })
                      }}
                    >
                      Edit endpoint registration
                    </Button>
                  )}
                </div>

                <dl className="grid min-w-0 grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Issuer</dt>
                    <dd className="break-all font-mono"><bdi>{endpoint.issuer}</bdi></dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Audience</dt>
                    <dd className="break-all font-mono"><bdi>{endpoint.audience}</bdi></dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Validity window ends</dt>
                    <dd>
                      <time dateTime={validUntil.iso}>{validUntil.display}</time>
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">Personal grant status</dt>
                    <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                      <Badge variant={statusCopy.variant}>{statusCopy.label}</Badge>
                      {grantExpiryDisplay && grantStatus !== "revoked" && (
                        <span className="text-muted-foreground">
                          {grantStatus === "expired" ? "Expired " : "Expires "}
                          <time dateTime={grantExpiryDisplay.iso}>{grantExpiryDisplay.display}</time>
                        </span>
                      )}
                    </dd>
                  </div>
                </dl>

                <div className="grid min-w-0 grid-cols-1 gap-3 rounded-(--panel-radius) bg-muted/40 p-(--panel-padding) sm:grid-cols-2">
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs font-medium">Permitted actions</p>
                    <ul className="list-disc space-y-1 pl-4 text-xs">
                      {endpoint.permittedActions.map(action => (
                        <li key={action} className="break-words">{action}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs font-medium">Denied actions</p>
                    <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                      {endpoint.deniedActions.map(action => (
                        <li key={action} className="break-words">{action}</li>
                      ))}
                    </ul>
                  </div>
                </div>

                {grantStatus === "stale" && endpoint.grant && (
                  <p role="status" className="text-xs text-destructive">
                    Your prior grant targeted endpoint revision v{endpoint.grant.endpointRevision}, but this endpoint is now at v{endpoint.revision}. Review the updated details and grant consent again to resume proposals.
                  </p>
                )}

                {consent.canManageTenantActivation && (
                  <div className="space-y-2 border-t pt-3">
                    <p className="text-xs font-medium text-muted-foreground">Tenant activation</p>
                    {isConfirmingActivation ? (
                      <div className="space-y-2 rounded-(--panel-radius) bg-muted/30 p-2.5 text-xs">
                        <p>
                          {pendingConfirm.enabled
                            ? `Enable ${endpoint.clientId} (revision v${endpoint.revision}) for ${companyName}? Authorized members will still need to issue a personal grant.`
                            : `Disable ${endpoint.clientId} (revision v${endpoint.revision}) for ${companyName}? Existing member grants will stop accepting proposals and must be re-granted after re-enabling.`}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant={pendingConfirm.enabled ? "default" : "destructive"}
                            disabled={busy}
                            onClick={() => handleConfirmActivation(endpoint, pendingConfirm.enabled)}
                          >
                            {pendingConfirm.enabled ? "Confirm enable for tenant" : "Confirm disable for tenant"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => setPendingConfirm(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {endpoint.enabled ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setPendingConfirm({ kind: "activation", endpointId: endpoint.endpointId, enabled: false })}
                          >
                            Disable for tenant
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy || expired}
                            onClick={() => setPendingConfirm({ kind: "activation", endpointId: endpoint.endpointId, enabled: true })}
                          >
                            Enable for tenant
                          </Button>
                        )}
                        {!endpoint.enabled && expired && (
                          <span className="text-xs text-muted-foreground">
                            Extend endpoint validity before enabling.
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {consent.canManagePersonalGrant && (
                  <div className="space-y-2 border-t pt-3">
                    <p className="text-xs font-medium text-muted-foreground">Your personal consent grant</p>

                    {!endpoint.enabled && (
                      <p className="text-xs text-muted-foreground">
                        Tenant activation is disabled for this endpoint. A tenant administrator must enable it before you can grant or renew consent.
                      </p>
                    )}

                    {canGrantNow && previewExpiry && (
                      isConfirmingGrant ? (
                        <div className="space-y-2 rounded-(--panel-radius) bg-muted/30 p-2.5 text-xs">
                          <p>
                            Authorize <bdi className="font-medium">{endpoint.clientId}</bdi> to submit unbound monthly expense layout proposals for your account in {companyName} until{" "}
                            <time dateTime={formatUnixUtc(previewExpiry.expiresAtUnix).iso}>
                              {formatUnixUtc(previewExpiry.expiresAtUnix).display}
                            </time>
                            ? This client receives no ERP values, report execution rights, or PDF bytes.
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy}
                              onClick={() => handleConfirmGrant(endpoint, pendingConfirm.days)}
                            >
                              {grantStatus === "active" ? "Confirm renewal" : "Confirm grant"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setPendingConfirm(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-end gap-3">
                          <div className="grid min-w-0 gap-1 text-xs font-medium">
                            <span>Grant duration</span>
                            <Select
                              value={String(selectedDays)}
                              disabled={busy}
                              onValueChange={value => {
                                const days = Number(value) as GrantDurationDays
                                setDurationByEndpoint(current => ({ ...current, [endpoint.endpointId]: days }))
                              }}
                            >
                              <SelectTrigger
                                aria-label={`Grant duration for ${endpoint.clientId}`}
                                className="h-9 min-w-[7.5rem] text-sm"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {GRANT_DURATION_OPTIONS.map(days => (
                                  <SelectItem key={days} value={String(days)}>
                                    {days === 1 ? "1 day" : `${days} days`}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              setPendingConfirm({ kind: "grant", endpointId: endpoint.endpointId, days: selectedDays })
                            }
                          >
                            {grantStatus === "active" ? "Renew consent" : "Grant consent"}
                          </Button>
                          <span className="text-xs text-muted-foreground">
                            Ends{" "}
                            <time dateTime={formatUnixUtc(previewExpiry.expiresAtUnix).iso}>
                              {formatUnixUtc(previewExpiry.expiresAtUnix).display}
                            </time>
                            {previewExpiry.cappedByEndpoint ? " (capped by endpoint validity)" : ""}
                          </span>
                        </div>
                      )
                    )}

                    {canRevokeNow && (
                      isConfirmingRevoke ? (
                        <div className="space-y-2 rounded-(--panel-radius) bg-destructive/10 p-2.5 text-xs">
                          <p>
                            Revoke your personal grant for <bdi className="font-medium">{endpoint.clientId}</bdi>? Any pending proposals from this client will immediately become invalid.
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => handleConfirmRevoke(endpoint)}
                            >
                              Confirm revoke grant
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setPendingConfirm(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setPendingConfirm({ kind: "revoke", endpointId: endpoint.endpointId })}
                          >
                            Revoke grant
                          </Button>
                        </div>
                      )
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
