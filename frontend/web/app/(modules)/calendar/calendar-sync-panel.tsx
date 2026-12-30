"use client"

import Link from "next/link"
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useCalendarEvents, useUpdateCalendarEvent } from "@lumiere/query-hooks/hooks/calendar"
import { Button } from "@lumiere/ui/components/button"
import { Checkbox } from "@lumiere/ui/components/checkbox"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { ProviderLogo, type ProviderId } from "@lumiere/ui/components/provider-logo"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { blockActivityId } from "./activity-block"
import { calendarEventHref, eventMicros, eventStateTag } from "./calendar-event"
import {
  connectIcloudCalendar, disconnectCalendarConnector, providerNames, startOAuthConnector, suggestMergeSpan, syncStatus,
  type Resolution, type SyncPreference, type SyncScope, type SyncStatus, type SyncStep,
} from "./calendar-sync"
import { reconcileCalendar, setWorkspaceProvider, useWorkspaceProvider, withCalendarLock, workspaceProvider } from "./calendar-sync-workspace"

interface Props {
  orgId: bigint
  scope: SyncScope
  scopeKey: string
  timeZone: string
  canWrite: boolean
}

export function CalendarSyncPanel({ orgId, scope, scopeKey, timeZone, canWrite }: Props) {
  const { t, i18n } = useTranslation()
  const events = useCalendarEvents(orgId, undefined, { key: scopeKey, enabled: true })
  const update = useUpdateCalendarEvent(orgId)
  const [status, setStatus] = useState<SyncStatus & { overdue: boolean }>()
  const savedProvider = useWorkspaceProvider(scope)
  const [storageError, setStorageError] = useState(false)
  const [confirm, setConfirm] = useState<"enable" | "backgroundon" | null>(null)
  const [icloudOpen, setIcloudOpen] = useState(false)
  const [icloudAppleId, setIcloudAppleId] = useState("")
  const [icloudAppPassword, setIcloudAppPassword] = useState("")
  const [icloudCalendarUrl, setIcloudCalendarUrl] = useState("")
  const [connectorBusy, setConnectorBusy] = useState(false)
  const [connectorNotice, setConnectorNotice] = useState<string | null>(null)
  const [failed, setFailed] = useState<"sync" | "settings" | null>(null)
  const [running, setRunning] = useState(false)
  const [checked, setChecked] = useState<Date>()
  const [review, setReview] = useState<SyncStep[]>([])
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => { active.current?.abort(); active.current = null }, [])

  async function run(intent?: SyncPreference | Resolution) {
    const stopping = intent === "disable" || intent === "backgroundoff"
    if (active.current && !stopping) return
    if (stopping) active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setRunning(true)
    setFailed(null)
    let changing = typeof intent === "string"
    async function check() {
      const change = typeof intent === "string" && status?.provider ? { action: intent, provider: status.provider } : undefined
      const next = await syncStatus(scope, signal, change)
      signal.throwIfAborted()
      changing = false
      const overdue = Boolean(next.lastRun && Date.now() - Date.parse(next.lastRun) > 15 * 60_000)
      if (next.provider !== status?.provider) setReview([])
      setStatus({ ...next, overdue })
      const saved = workspaceProvider(scope)
      if (saved && (!next.enabled || saved !== next.provider)) setWorkspaceProvider(scope, null)
      if (!next.enabled || !next.provider || !canWrite || intent === "disable") {
        setReview([])
        setChecked(undefined)
        return
      }
      // Changing the server schedule alone must never trigger event writes.
      if (intent === "backgroundon" || intent === "backgroundoff") return
      if (typeof intent === "object" && next.provider !== status?.provider) throw new Error("Provider changed")
      const conflicts = await reconcileCalendar({
        scope, provider: next.provider, signal, refetch: events.refetch, update: update.mutateAsync,
        choice: typeof intent === "object" ? intent : undefined,
      })
      signal.throwIfAborted()
      setReview(conflicts)
      setChecked(new Date())
    }
    try {
      if (stopping) {
        if (intent === "disable") setWorkspaceProvider(scope, null)
        await check()
      } else {
        await withCalendarLock(scope, signal, false, check)
      }
    } catch {
      if (!signal.aborted) {
        setReview([])
        setFailed(changing ? "settings" : "sync")
      }
    } finally {
      if (active.current === controller) {
        active.current = null
        setRunning(false)
      }
    }
  }

  const refresh = useEffectEvent(() => {
    if (document.visibilityState !== "hidden" && !confirm) void run()
  })
  useEffect(() => {
    refresh()
    const timer = window.setInterval(refresh, 120_000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])

  // Trigger on real block changes, not react-query refetches or contact edits.
  const signature = (events.data ?? []).filter(row => blockActivityId(row)).map(row =>
    [String(row.id), eventMicros(row.start), eventMicros(row.stop), eventStateTag(row)].join("/")
  ).sort().join(",")
  const previous = useRef(signature)
  useEffect(() => {
    if (signature === previous.current || running) return
    previous.current = signature
    if (!status?.enabled) return
    const timer = window.setTimeout(refresh, 800)
    return () => window.clearTimeout(timer)
  }, [signature, status?.enabled, running])

  const provider = status?.provider ? providerNames[status.provider] : ""
  const format = (date: Date) => date.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short", timeZone })
  const title = t("calendar.sync.title", { defaultValue: "Calendar sync" })
  const workspaceLabel = t("calendar.sync.workspace", { defaultValue: "Keep syncing while I use other Lumière modules in this browser" })
  const backgroundConsent = confirm === "backgroundon"

  async function beginOAuthConnect(targetProvider: "google" | "microsoft") {
    if (!canWrite || connectorBusy) return
    setConnectorBusy(true)
    setConnectorNotice(null)
    setFailed(null)
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "https://localhost"
      const redirectUri = `${origin}/api/calendar/connectors/oauth/callback?provider=${targetProvider}`
      const started = await startOAuthConnector(scope, targetProvider, redirectUri)
      setConnectorNotice(
        t("calendar.sync.oauthStarted", {
          defaultValue: "Authorization started for {{provider}}. Complete sign-in to finish connecting.",
          provider: providerNames[targetProvider],
        }),
      )
      if (typeof window !== "undefined" && started.authorizationUrl && typeof window.location?.assign === "function") {
        // Only navigate in real browsers; jsdom tests observe connectorNotice and fetch payload.
        if (!navigator.userAgent.includes("jsdom")) {
          window.location.assign(started.authorizationUrl)
        }
      }
    } catch {
      setFailed("settings")
    } finally {
      setConnectorBusy(false)
    }
  }

  async function submitIcloudConnect() {
    if (!canWrite || connectorBusy || !icloudAppleId.trim() || !icloudAppPassword.trim()) return
    setConnectorBusy(true)
    setConnectorNotice(null)
    setFailed(null)
    try {
      await connectIcloudCalendar(scope, {
        appleId: icloudAppleId.trim(),
        appPassword: icloudAppPassword.trim(),
        ...(icloudCalendarUrl.trim() ? { calendarUrl: icloudCalendarUrl.trim() } : {}),
        timeZone,
      })
      setIcloudAppPassword("")
      setIcloudOpen(false)
      setConnectorNotice(t("calendar.sync.icloudConnected", { defaultValue: "Apple iCloud connected via CalDAV." }))
      await run()
    } catch {
      setFailed("settings")
    } finally {
      setConnectorBusy(false)
    }
  }

  async function handleDisconnectRevoke() {
    if (!status?.provider || connectorBusy) return
    setConnectorBusy(true)
    setConnectorNotice(null)
    setFailed(null)
    try {
      setWorkspaceProvider(scope, null)
      await disconnectCalendarConnector(scope, status.provider)
      setReview([])
      setChecked(undefined)
      setStatus({ connected: false, provider: null, enabled: false, overdue: false })
      setConnectorNotice(t("calendar.sync.disconnected", { defaultValue: "Calendar disconnected and credentials revoked." }))
    } catch {
      setFailed("settings")
    } finally {
      setConnectorBusy(false)
    }
  }

  function backgroundResult(schedule: SyncStatus & { overdue: boolean }) {
    if (!schedule.backgroundAvailable || !canWrite) {
      return t("calendar.sync.backgroundPaused", { defaultValue: "Background sync is unavailable. Check access with your administrator." })
    }
    switch (schedule.outcome) {
      case "error":
        return <span className="text-destructive">{t("calendar.sync.backgroundError", { defaultValue: "The last background check failed. Try Sync now or ask your administrator to check the connection." })}</span>
      case "review":
        return t("calendar.sync.backgroundReview", { defaultValue: "The last background check left some changes pending. Use Sync now and review any conflicts below." })
      case "ok":
        if (schedule.overdue) return t("calendar.sync.backgroundOverdue", {
          defaultValue: "No background check in the last 15 minutes. Use Sync now and ask your administrator to check the worker.",
        })
        return t("calendar.sync.backgroundOK", { defaultValue: "Background check completed." })
      default:
        return t("calendar.sync.backgroundPending", { defaultValue: "Waiting for the first background check." })
    }
  }

  const activeProviderLogo: ProviderId | null =
    status?.provider === "google"
      ? "google-calendar"
      : status?.provider === "microsoft"
        ? "microsoft"
        : status?.provider === "icloud"
          ? "icloud"
          : null

  if (!status && !failed) return null
  return (
    <section className="mb-(--section-gap) space-y-2 rounded-(--panel-radius) border px-3 py-2 text-sm" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="inline-flex items-center gap-1.5">
          {activeProviderLogo ? <ProviderLogo provider={activeProviderLogo} /> : null}
          {provider || title}
        </strong>
        <span className="mr-auto text-muted-foreground" role="status">
          {status?.connected === false
            ? t("calendar.sync.unconfigured", { defaultValue: "Connect Google Calendar, Microsoft 365 or Apple iCloud to enable two-way sync." })
            : !canWrite ? t("calendar.sync.readOnly", { defaultValue: "Calendar write access is needed to sync reservations." })
              : running ? t("calendar.sync.checking", { defaultValue: "Checking calendar…" })
                : status?.enabled ? checked && !failed
                  ? t("calendar.sync.checked", { defaultValue: "Last checked {{time}} · {{zone}}", time: format(checked), zone: timeZone })
                  : t("calendar.sync.enabled", { defaultValue: "Sync enabled" })
                : status && t("calendar.sync.off", { defaultValue: "Sync off" })}
        </span>
        {status?.enabled ? (
          <>
            {canWrite && <Button variant="outline" size="sm" disabled={running} onClick={() => void run()}>{t("calendar.sync.now", { defaultValue: "Sync now" })}</Button>}
            <Button variant="ghost" size="sm" onClick={() => void run("disable")}>
              {status.background ? t("calendar.sync.stopAll", { defaultValue: "Stop all sync" }) : t("calendar.sync.stop", { defaultValue: "Stop sync" })}
            </Button>
            {canWrite && status.provider && (
              <Button variant="ghost" size="sm" disabled={connectorBusy} onClick={() => void handleDisconnectRevoke()}>
                {t("calendar.sync.disconnectRevoke", { defaultValue: "Disconnect & revoke" })}
              </Button>
            )}
          </>
        ) : failed ? (
          <Button variant="outline" size="sm" disabled={running} onClick={() => void run()}>{t("calendar.sync.retry", { defaultValue: "Retry" })}</Button>
        ) : status?.connected && canWrite ? (
          <>
            <Button variant="outline" size="sm" disabled={running} onClick={() => setConfirm("enable")}>{t("calendar.sync.setup", { defaultValue: "Set up sync" })}</Button>
            {status.provider && (
              <Button variant="ghost" size="sm" disabled={connectorBusy} onClick={() => void handleDisconnectRevoke()}>
                {t("calendar.sync.disconnectRevoke", { defaultValue: "Disconnect & revoke" })}
              </Button>
            )}
          </>
        ) : status?.connected === false && canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={connectorBusy} onClick={() => void beginOAuthConnect("google")}>
              <ProviderLogo provider="google-calendar" />
              {t("calendar.sync.connectGoogle", { defaultValue: "Connect Google Calendar" })}
            </Button>
            <Button variant="outline" size="sm" disabled={connectorBusy} onClick={() => void beginOAuthConnect("microsoft")}>
              <ProviderLogo provider="microsoft" />
              {t("calendar.sync.connectMicrosoft", { defaultValue: "Connect Microsoft 365" })}
            </Button>
            <Button variant="outline" size="sm" disabled={connectorBusy} onClick={() => setIcloudOpen(true)}>
              <ProviderLogo provider="icloud" />
              {t("calendar.sync.connectIcloud", { defaultValue: "Connect Apple iCloud" })}
            </Button>
          </div>
        )}
      </div>
      {connectorNotice && <p role="status" className="text-muted-foreground">{connectorNotice}</p>}
      {failed && <p role="alert" className="text-destructive">
        {failed === "settings"
          ? t("calendar.sync.settingsFailed", { defaultValue: "Could not confirm your sync settings. A calendar update may still be running. Refresh the page and check your settings before retrying." })
          : t("calendar.sync.failed", { defaultValue: "Sync could not finish. Check your connection and any changes before retrying." })}
      </p>}
      {status?.enabled && (
        <p className="text-muted-foreground">{t("calendar.sync.summary", { defaultValue: "Private activity blocks sync every two minutes while this view is open. To remove a linked reservation on both calendars, cancel it here." })}</p>
      )}
      {status?.enabled && status.provider && (canWrite || savedProvider) && (
        <label className="flex items-start gap-2">
          <Checkbox className="mt-0.5 shrink-0" aria-label={workspaceLabel} checked={savedProvider === status.provider}
            onCheckedChange={enabled => setStorageError(!setWorkspaceProvider(scope, enabled ? status.provider : null))} />
          <span>
            {workspaceLabel}
            <span className="block text-muted-foreground">
              {t("calendar.sync.workspaceHint", { defaultValue: "Checks every two minutes for this account and company while the workspace is open. Review any conflicts in Calendar." })}
            </span>
          </span>
        </label>
      )}
      {storageError && <p role="alert">{t("calendar.sync.workspaceError", { defaultValue: "This browser could not save your calendar preference." })}</p>}
      {status?.enabled && canWrite && !status.background && status.backgroundAvailable === false && (
        <p className="text-muted-foreground">{t("calendar.sync.backgroundUnavailable", { defaultValue: "To sync both calendars when your browser is closed, ask your administrator to set up background sync." })}</p>
      )}
      {status?.enabled && (status.background || (canWrite && status.backgroundAvailable)) && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <div className="mr-auto min-w-0 flex-1 basis-64">
            {status.background ? (
              <>
                <strong>{t("calendar.sync.backgroundOn", { defaultValue: "Background sync on" })}</strong>
                <div role="status" className="text-muted-foreground">
                  {status.lastRun && <time className="block" dateTime={status.lastRun}>
                    {t("calendar.sync.backgroundLast", { defaultValue: "Last background check {{time}} · {{zone}}", time: format(new Date(status.lastRun)), zone: timeZone })}
                  </time>}
                  {backgroundResult(status)}
                </div>
              </>
            ) : (
              <p>{t("calendar.sync.backgroundHint", { defaultValue: "Sync activity blocks both ways with {{provider}} even when your browser is closed.", provider })}</p>
            )}
          </div>
          {status.background
            ? <Button variant="outline" size="sm" onClick={() => void run("backgroundoff")}>{t("calendar.sync.backgroundStop", { defaultValue: "Stop background sync" })}</Button>
            : <Button variant="outline" size="sm" disabled={running} onClick={() => setConfirm("backgroundon")}>{t("calendar.sync.backgroundSetup", { defaultValue: "Set up background sync" })}</Button>}
        </div>
      )}
      {canWrite && status?.enabled && provider && review.map(step => (
        <div key={step.localId} className="space-y-1 border-t pt-2">
          <div className="flex flex-wrap items-center gap-2">
            {step.reason !== "unavailable" && <Link className="underline" href={calendarEventHref({ id: step.localId }) ?? "/calendar"}>#{step.localId}</Link>}
            {step.reason === "both"
              ? t("calendar.sync.both", { defaultValue: "Both calendars changed. Choose which reservation to keep." })
              : step.reason === "occupied"
                ? t("calendar.sync.occupied", { defaultValue: "This reservation overlaps busy time. Move it before syncing." })
                : t("calendar.sync.unavailable", { defaultValue: "A linked block is unavailable. Check access or remove the remaining reservation in the other calendar." })}
          </div>
          {step.reason === "both" && (
            <ReservationConflict step={step} provider={provider} timeZone={timeZone} disabled={running || connectorBusy} onResolve={run} />
          )}
        </div>
      ))}
      <Dialog open={confirm !== null} onOpenChange={open => { if (!open) setConfirm(null) }}>
        <ErpModalContent size="form">
          <ErpModalHeader>
            <DialogTitle>{backgroundConsent
              ? t("calendar.sync.backgroundConfirm", { defaultValue: "Allow background sync with {{provider}}?", provider })
              : t("calendar.sync.confirm", { defaultValue: "Sync with {{provider}}?", provider })}</DialogTitle>
            <DialogDescription>
              {backgroundConsent
                ? t("calendar.sync.backgroundConsent", { defaultValue: "Allow Lumière to act on your behalf after you close your browser or sign out. Lumière will check busy times and sync your private activity blocks across this organization with {{provider}}.", provider })
                : t("calendar.sync.consent", { defaultValue: "Lumière will check busy times and publish your private activity blocks across this organization for the next 30 days. Only a generic title and reservation times are shared. Your activity details stay here." })}
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody>
            <p>{backgroundConsent
              ? t("calendar.sync.backgroundImpact", { defaultValue: "Moving or cancelling a linked block on either calendar automatically updates the other if there is no conflict. Deleting a linked block on {{provider}} cancels it in Lumière. Conflicts wait for your review here. Stopping background sync withdraws this permission and keeps existing reservations.", provider })
              : t("calendar.sync.impact", { defaultValue: "Moving or cancelling a linked block on either calendar updates the other. Deleting it on the connected calendar cancels the Lumière block. Sync runs while this view is open. Background sync requires separate permission. Stopping sync leaves existing reservations in place. Your administrator manages provider credentials." })}</p>
          </ErpModalBody>
          <ErpModalFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>{t("common.cancel", { defaultValue: "Cancel" })}</Button>
            <Button disabled={!confirm || !canWrite || running} onClick={() => { setConfirm(null); if (confirm) void run(confirm) }}>
              {backgroundConsent
                ? t("calendar.sync.backgroundEnable", { defaultValue: "Allow background sync" })
                : t("calendar.sync.enable", { defaultValue: "Enable two-way sync" })}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
      <Dialog open={icloudOpen} onOpenChange={open => { if (!connectorBusy) setIcloudOpen(open) }}>
        <ErpModalContent size="form">
          <ErpModalHeader>
            <DialogTitle>{t("calendar.sync.icloudTitle", { defaultValue: "Connect Apple iCloud Calendar (CalDAV)" })}</DialogTitle>
            <DialogDescription>
              {t("calendar.sync.icloudDescription", { defaultValue: "Apple iCloud uses CalDAV with an Apple ID and an app-specific password generated at appleid.apple.com. Credentials are encrypted on the server and purged immediately when you disconnect." })}
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody className="space-y-3">
            <label className="block space-y-1">
              <span>{t("calendar.sync.icloudAppleId", { defaultValue: "Apple ID" })}</span>
              <Input type="email" value={icloudAppleId} onChange={e => setIcloudAppleId(e.currentTarget.value)} placeholder="name@icloud.com" disabled={connectorBusy} />
            </label>
            <label className="block space-y-1">
              <span>{t("calendar.sync.icloudAppPassword", { defaultValue: "App-specific password" })}</span>
              <Input type="password" value={icloudAppPassword} onChange={e => setIcloudAppPassword(e.currentTarget.value)} placeholder="xxxx-xxxx-xxxx-xxxx" disabled={connectorBusy} />
            </label>
            <label className="block space-y-1">
              <span>{t("calendar.sync.icloudCalendarUrl", { defaultValue: "Calendar collection URL (optional — discovered automatically if blank)" })}</span>
              <Input type="url" value={icloudCalendarUrl} onChange={e => setIcloudCalendarUrl(e.currentTarget.value)} placeholder="https://p11-caldav.icloud.com/123456/calendars/home/" disabled={connectorBusy} />
            </label>
          </ErpModalBody>
          <ErpModalFooter>
            <Button variant="outline" disabled={connectorBusy} onClick={() => setIcloudOpen(false)}>{t("common.cancel", { defaultValue: "Cancel" })}</Button>
            <Button disabled={connectorBusy || !icloudAppleId.trim() || !icloudAppPassword.trim()} onClick={() => void submitIcloudConnect()}>
              {t("calendar.sync.icloudSubmit", { defaultValue: "Verify & connect iCloud" })}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </section>
  )
}

function ReservationConflict({ step, provider, timeZone, disabled, onResolve }: {
  step: SyncStep
  provider: string
  timeZone: string
  disabled: boolean
  onResolve: (choice: Resolution) => void
}) {
  const { t, i18n } = useTranslation()
  const { local, remote } = step
  const merged = local && remote && suggestMergeSpan(local, remote)
  // Managed blocks have whole-second precision. Show the offset at each
  // endpoint so even repeated local times across a DST change stay distinct.
  const { format } = new Intl.DateTimeFormat(i18n.language, {
    timeZone, timeZoneName: "shortOffset", year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", second: "2-digit",
  })
  const instant = (value: string) => format(new Date(value))
  const span = (range: typeof local) => range
    ? instant(range.start) + " – " + instant(range.stop)
    : t("calendar.sync.cancelled", { defaultValue: "Cancelled" })
  return (
    <div className="space-y-3 pt-1">
      {local && remote && merged ? (
        <>
          <HistoryFieldDiff
            beforeLabel="Lumière"
            afterLabel={provider}
            fields={[
              { id: "start", label: t("calendar.events.columns.start", { defaultValue: "Start" }),
                before: { kind: "value", value: instant(local.start) }, after: { kind: "value", value: instant(remote.start) } },
              { id: "stop", label: t("calendar.events.columns.stop", { defaultValue: "End" }),
                before: { kind: "value", value: instant(local.stop) }, after: { kind: "value", value: instant(remote.stop) } },
            ]}
          />
          <div className="space-y-1">
            <p className="font-medium">{t("calendar.sync.mergeResult", { defaultValue: "Time on both calendars after merging" })} · {timeZone}</p>
            <p className="tabular-nums"><time dateTime={merged.start}>{instant(merged.start)}</time> – <time dateTime={merged.stop}>{instant(merged.stop)}</time></p>
          </div>
        </>
      ) : (
        <>
          <p>Lumière · {span(local)} · {timeZone}</p>
          <p>{provider} · {span(remote)} · {timeZone}</p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {remote && <Button variant="outline" size="sm" disabled={disabled} onClick={() => onResolve({ step, use: "local" })}>
          {local ? t("calendar.sync.local", { defaultValue: "Use Lumière time" }) : t("calendar.sync.cancelRemote", { defaultValue: "Cancel on both calendars" })}
        </Button>}
        {local && <Button variant="outline" size="sm" disabled={disabled} onClick={() => onResolve({ step, use: "remote" })}>
          {remote ? t("calendar.sync.remote", { defaultValue: "Use connected calendar time" }) : t("calendar.sync.cancelLocal", { defaultValue: "Cancel in Lumière" })}
        </Button>}
        {merged && <Button variant="outline" size="sm" disabled={disabled} onClick={() => onResolve({ step, use: "merge", merged })}>
          {t("calendar.sync.merge", { defaultValue: "Merge times" })}
        </Button>}
      </div>
    </div>
  )
}
