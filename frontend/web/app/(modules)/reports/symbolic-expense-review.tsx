"use client"

import { useId, useLayoutEffect, useRef, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { downloadPrivatePdf } from "./symbolic-expense-download"
import { postPrivateExpense } from "./symbolic-expense-http"
import { ExpenseProposalInbox } from "./symbolic-expense-inbox"
import { readConsentState, type ConsentState } from "./symbolic-expense-consent"
import { SymbolicExpenseConsent } from "./symbolic-expense-consent-panel"
import { readInbox, type ProposalInbox } from "./symbolic-expense-proposals"
import { Button } from "@lumiere/ui/components/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@lumiere/ui/components/card"
import { Input } from "@lumiere/ui/components/input"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { Download, LockKeyhole } from "lucide-react"
import {
  privateReview, reviewRequest, type PrivateReview, type ReviewPeriod, type ReviewScope,
} from "./symbolic-expense-model"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

type Props = {
  organizationId: bigint
  companyId: number
  companyName?: string
  month: string
  timezone: string
  refreshHistory: (id?: string) => void
}

export function SymbolicExpenseReview(props: Props) {
  const { identity, connected, activeCompanyReady, activeCompanyId, organizationId, companyIds } = useErpSession()
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const allowed = identity && connected && activeCompanyReady && props.companyName &&
    organizationId && String(organizationId) === String(props.organizationId) &&
    companyIds?.includes(props.companyId) && permissionsReady && currentUser?.id === identity &&
    ["report", "hr_expense", "expense_sheet", "account_move"].every(key => checkPermission(key, "read").allowed)
  const scope = allowed && identity && organizationId
    ? { actor: identity, organizationId, companyId: props.companyId }
    : null

  // Dispose of results and pending work even when switching away and back.
  const key = JSON.stringify([scope, activeCompanyId, props.month, props.timezone])
  return <ReviewForm key={key} scope={scope} {...props} />
}

type ReviewState =
  | { kind: "example" | "idle" | "loading" | "denied" | "failed" | "unconfirmed" }
  | { kind: "ready" | "downloading"; review: PrivateReview }
  | { kind: "listing" | "unavailable" | "declined" | "saved" | "stale" }
  | { kind: "inbox"; inbox: ProposalInbox }
  | { kind: "loading_consent" | "consent_unavailable" }
  | { kind: "consent"; consent: ConsentState }

function ReviewForm({ scope, companyName, month, timezone, refreshHistory }: Props & { scope: ReviewScope | null }) {
  const id = useId()
  const [period, setPeriod] = useState<ReviewPeriod>({ month, timezone })
  const [state, setState] = useState<ReviewState>({ kind: "example" })
  const active = useRef<AbortController | null>(null)
  const request = scope && reviewRequest(scope, period)
  const busy = state.kind === "loading" || state.kind === "downloading" || state.kind === "listing" || state.kind === "loading_consent"

  function clear() {
    active.current?.abort()
    active.current = null
    setState({ kind: "idle" })
  }

  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) clear() }
    document.addEventListener("visibilitychange", hide)
    window.addEventListener("pagehide", clear)
    return () => {
      active.current?.abort()
      active.current = null
      document.removeEventListener("visibilitychange", hide)
      window.removeEventListener("pagehide", clear)
    }
  }, [])

  async function load(action: "preview" | "pdf" | "proposals/list" | "consent/list") {
    if (!scope || active.current || state.kind === "inbox" || state.kind === "consent") return
    if (action !== "consent/list" && !request) return
    if (action === "pdf" && state.kind !== "ready") return
    const controller = new AbortController()
    active.current = controller
    setState(action === "pdf" && state.kind === "ready"
      ? { kind: "downloading", review: state.review }
      : { kind: action === "proposals/list" ? "listing" : action === "consent/list" ? "loading_consent" : "loading" })
    try {
      const body = action === "proposals/list" || action === "consent/list" ? { companyId: scope.companyId } : request!
      const response = await postPrivateExpense(scope, action, body, controller.signal)
      if (controller.signal.aborted) return
      if ([401, 403].includes(response.status)) {
        setState({ kind: "denied" })
        refreshHistory()
        return
      }
      if (!response.ok) throw new Error("Report unavailable")
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim()
      if (action === "consent/list" && mime === "application/json") {
        const consent = readConsentState(await response.json(), scope)
        if (!controller.signal.aborted) setState(consent ? { kind: "consent", consent } : { kind: "consent_unavailable" })
      } else if (action === "proposals/list" && mime === "application/json") {
        const inbox = readInbox(await response.json(), scope)
        if (!controller.signal.aborted) setState(inbox ? { kind: "inbox", inbox } : { kind: "unavailable" })
      } else if (action === "preview" && mime === "application/json") {
        const review = privateReview(await response.json(), scope, period)
        if (!controller.signal.aborted) setState(review ? { kind: "ready", review } : { kind: "failed" })
      } else if (action === "pdf" && state.kind === "ready") {
        const id = await downloadPrivatePdf(response, controller.signal)
        if (controller.signal.aborted) return
        refreshHistory(id)
        setState(state)
      } else {
        throw new Error("Unexpected report format")
      }
    } catch {
      if (!controller.signal.aborted) {
        if (action === "pdf") refreshHistory()
        setState({
          kind: action === "pdf"
            ? "unconfirmed"
            : action === "proposals/list"
              ? "unavailable"
              : action === "consent/list"
                ? "consent_unavailable"
                : "failed",
        })
      }
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return (
    <section aria-labelledby={id} className="ph-no-capture ph-mask min-w-0">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <LockKeyhole className="size-4" aria-hidden />
            <h3 id={id}>Private monthly expense summary</h3>
          </CardTitle>
          <CardDescription>
            Lumière fills a fixed template from your expense records. Access is limited to your account. Browser extensions with page access may still see this report.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {state.kind === "example" && (
            <aside className="rounded-(--panel-radius) bg-muted/50 p-(--panel-padding) text-sm">
              <strong>Example with fictional data</strong>
              <p>2 expenses lack posting evidence. 7 expense lines total 192.13. 2 lines lack receipts.</p>
            </aside>
          )}
          {!scope ? (
            <p className="text-sm text-muted-foreground">Select a company with access to reports, expenses and journal entries to view a private summary.</p>
          ) : (
            <ValidatedForm className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto]"
              onSubmit={event => { event.preventDefault(); void load("preview") }}>
              <div className="min-w-0 text-sm">
                <p className="text-muted-foreground">Selected company</p>
                <p className="break-words font-medium">{companyName}</p>
              </div>
              <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                Summary month
                <Input type="month" required value={period.month} autoComplete="off"
                  onChange={event => { clear(); setPeriod({ ...period, month: event.target.value }) }} />
              </label>
              <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                Summary time zone
                <Input value={period.timezone} required autoComplete="off" placeholder="Europe/Paris"
                  aria-invalid={!request && !!period.month}
                  onChange={event => { clear(); setPeriod({ ...period, timezone: event.target.value }) }} />
              </label>
              {state.kind === "inbox" || state.kind === "consent" ? (
                <Button type="button" variant="outline" onClick={clear}>Back to standard summary</Button>
              ) : (
                <Button type="submit" disabled={!request || busy}>{state.kind === "ready" ? "Refresh summary" : "View private summary"}</Button>
              )}
              {!request && <p role="alert" className="text-sm text-destructive sm:col-span-2">Select a valid month and time zone, such as Europe/Paris.</p>}
            </ValidatedForm>
          )}
          {scope && state.kind !== "inbox" && state.kind !== "consent" && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" className="w-fit" disabled={!request || busy} onClick={() => void load("proposals/list")}>
                Review proposed layouts
              </Button>
              <Button type="button" variant="outline" className="w-fit" disabled={busy} onClick={() => void load("consent/list")}>
                Manage external client consent
              </Button>
            </div>
          )}
          {scope && companyName && state.kind === "inbox" && (
            <ExpenseProposalInbox scope={scope} period={period} companyName={companyName} inbox={state.inbox}
              onFinish={(kind, id) => {
                setState({ kind })
                if (kind === "saved" || kind === "denied") refreshHistory(id)
              }} />
          )}
          {scope && companyName && state.kind === "consent" && (
            <SymbolicExpenseConsent
              scope={scope}
              companyName={companyName}
              consent={state.consent}
              onConsentChange={consent => setState({ kind: "consent", consent })}
              onDenied={() => {
                setState({ kind: "denied" })
                refreshHistory()
              }}
              onUnavailable={() => setState({ kind: "consent_unavailable" })}
            />
          )}
          {state.kind === "listing" && <p role="status">Checking proposed layouts…</p>}
          {state.kind === "loading_consent" && <p role="status">Checking external client consent…</p>}
          {state.kind === "unavailable" && <p role="status">Proposed layouts are unavailable. You can still use the standard summary.</p>}
          {state.kind === "consent_unavailable" && <p role="status">External client consent management is unavailable. You can still use the standard summary.</p>}
          {state.kind === "saved" && <p role="status">Private report saved. Reopen the original PDF from report history.</p>}
          {state.kind === "declined" && <p role="status">Layout declined. No report was run.</p>}
          {state.kind === "stale" && <p role="alert">This layout or its authorization changed. Check report history before reviewing layouts again.</p>}
          {(state.kind === "loading" || state.kind === "downloading") && <p role="status" className="text-sm">{state.kind === "loading" ? "Checking access and reading expenses…" : "Preparing a fresh PDF…"}</p>}
          {state.kind === "denied" && <p role="alert" className="text-sm text-destructive">Your current access does not allow this request. Check your account and company.</p>}
          {state.kind === "failed" && <p role="alert" className="text-sm text-destructive">The private report could not be verified. Check your selection and try again.</p>}
          {state.kind === "unconfirmed" && <p role="alert" className="text-sm text-destructive">The download could not be confirmed. Check report history for a saved copy before requesting another.</p>}
          {"review" in state && (
            <div className="flex flex-col gap-4 border-t pt-4">
              <ReviewResult review={state.review} />
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={busy} onClick={() => void load("pdf")}>
                  <Download data-icon="inline-start" />Save and download private PDF
                </Button>
                <Button type="button" variant="ghost" onClick={clear}>Clear summary</Button>
              </div>
              <p className="text-xs text-muted-foreground">Saving checks access again and uses current records, which may have changed. Reopen the exact PDF from report history.</p>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}

const sources = { hr_expense: "Expenses", expense_sheet: "Expense sheets", account_move: "Journal entries" }

function ReviewResult({ review }: { review: PrivateReview }) {
  const { report, sourceWatermark, currency } = review
  return (
    <>
      <div>
        <p className="text-xs font-medium tracking-wide text-muted-foreground">{review.watermark}</p>
        <p className="mt-1 text-base font-semibold" role="status">{review.summary}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Company currency #{currency.currencyId} · {currency.minorUnitScale} decimal places · As of <time dateTime={review.generatedAt}>{review.generatedAt}</time>
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
        {[
          ["On hold", report.holdCount], ["Linked to a posted entry", report.postedEvidenceCount],
          ["Other currencies excluded", report.excludedOtherCurrencyCount], ["Evidence rows omitted", report.evidenceOmittedCount],
        ].map(([label, count]) => (
          <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="text-base font-medium tabular-nums">{count}</dd></div>
        ))}
      </dl>
      <div className="space-y-2 text-sm">
        <h4 className="font-semibold">Source coverage</h4>
        <p className="break-words">{sourceWatermark.cutoffLabel}</p>
        <ul className="flex flex-wrap gap-x-5 gap-y-1">
          {sourceWatermark.sourceRows.map(({ source, rows }) => <li key={source}>{sources[source]} <strong>{rows}</strong></li>)}
        </ul>
        <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
          {review.caveats.map(caveat => <li key={caveat}>{caveat}</li>)}
        </ul>
      </div>
    </>
  )
}
