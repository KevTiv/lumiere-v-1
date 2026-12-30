"use client"

import { useEffect, useId, useRef, useState } from "react"
import { WorkflowError } from "@lumiere/erp-workflows"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { DatePicker } from "../components/date-picker"
import { Dialog, DialogDescription, DialogTitle } from "../components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "../components/input"
import { Label } from "../components/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import { calendarDayKey } from "../lib/calendar-dates"
import { formatCurrencyAmount, resolveCurrencyCode } from "../lib/entity-row-utils"
import type { ModuleDataState } from "../lib/module-data-state"
import { cn } from "../lib/utils"
import { ModuleDataNotice } from "../pages/module-data-notice"
import { useUnsavedChangesGuard } from "../forms/use-unsaved-changes-guard"

export interface RecordNewPaymentInput {
  journalId: string
  amount: string
  date: string
  ref: string
  memo: string
}

export interface RecordNewPaymentConfig {
  journalOptions: Array<{ value: string; label: string }>
  journalsState: ModuleDataState
  canRecord: boolean
  defaultJournalId?: string
  defaultAmount?: number
  defaultDate?: string
  defaultRef?: string
  currencyCode?: string
  partnerName?: string
  onRecord: (input: RecordNewPaymentInput) => Promise<void>
}

export interface ApplyPostedPaymentDialogProps {
  options: Array<{ value: string; label: string }>
  sourceState: ModuleDataState
  canApply: boolean
  isPending: boolean
  onApply: (paymentId: string) => Promise<void>
  onClose: () => void
  recordNew?: RecordNewPaymentConfig
}

type PaymentDialogMode = "record" | "link"

function isValidIsoCalendarDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
}

export function ApplyPostedPaymentDialog({
  options,
  sourceState,
  canApply,
  isPending,
  onApply,
  onClose,
  recordNew,
}: ApplyPostedPaymentDialogProps) {
  const { t } = useTranslation()
  const tr = (key: string, defaultValue: string) => t(`accounting.applyPayment.${key}`, { defaultValue })
  const id = useId()
  const journalFieldId = useId()
  const amountFieldId = useId()
  const dateFieldId = useId()
  const refFieldId = useId()
  const memoFieldId = useId()

  const [mode, setMode] = useState<PaymentDialogMode>(() =>
    recordNew ? (recordNew.canRecord ? "record" : "link") : "link",
  )
  const [selected, setSelected] = useState("")
  const [journalId, setJournalId] = useState(() => recordNew?.defaultJournalId ?? recordNew?.journalOptions[0]?.value ?? "")
  const [amount, setAmount] = useState(() =>
    recordNew?.defaultAmount != null && Number.isFinite(recordNew.defaultAmount) && recordNew.defaultAmount > 0
      ? String(recordNew.defaultAmount)
      : "",
  )
  const [paymentDate, setPaymentDate] = useState(() => recordNew?.defaultDate || calendarDayKey(new Date()))
  const [paymentRef, setPaymentRef] = useState(() => recordNew?.defaultRef ?? "")
  const [paymentMemo, setPaymentMemo] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const pending = isPending || submitting

  useEffect(() => {
    if (!recordNew || recordNew.journalsState.status !== "ready" || recordNew.journalOptions.length === 0) return
    setJournalId((current) => {
      if (current && recordNew.journalOptions.some((option) => option.value === current)) return current
      if (recordNew.defaultJournalId && recordNew.journalOptions.some((option) => option.value === recordNew.defaultJournalId)) {
        return recordNew.defaultJournalId
      }
      return recordNew.journalOptions[0]?.value ?? ""
    })
  }, [recordNew])

  const ready = sourceState.status === "ready"
  const linkEligible = !unconfirmed && ready && canApply && options.some((option) => option.value === selected)

  const journalsReady = recordNew?.journalsState.status === "ready"
  const parsedAmount = Number(amount)
  const validAmount = amount.trim() !== "" && Number.isFinite(parsedAmount) && parsedAmount > 0
  const validDate = isValidIsoCalendarDay(paymentDate)
  const validJournal = Boolean(recordNew?.journalOptions.some((option) => option.value === journalId))
  const recordEligible = Boolean(
    recordNew
    && !unconfirmed
    && journalsReady
    && recordNew.canRecord
    && validJournal
    && validAmount
    && validDate,
  )

  const isRecordMode = Boolean(recordNew && mode === "record")
  const eligible = isRecordMode ? recordEligible : linkEligible
  const navigationDialog = useUnsavedChangesGuard(false, pending)

  const resolvedCurrencyCode = resolveCurrencyCode(recordNew?.currencyCode)
  const balanceSummary = recordNew?.defaultAmount != null && Number.isFinite(recordNew.defaultAmount)
    ? formatCurrencyAmount(recordNew.defaultAmount, resolvedCurrencyCode)
    : null

  const submit = async () => {
    if (busy.current || pending || !eligible) return
    busy.current = true
    setSubmitting(true)
    setError(null)
    try {
      if (isRecordMode && recordNew) {
        await recordNew.onRecord({
          journalId,
          amount: amount.trim(),
          date: paymentDate.trim(),
          ref: paymentRef.trim(),
          memo: paymentMemo.trim(),
        })
      } else {
        await onApply(selected)
      }
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      if (failure instanceof WorkflowError && failure.needsReadback) setUnconfirmed(true)
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return <>
    <Dialog open onOpenChange={(open) => { if (!open && !busy.current && !isPending) onClose() }}>
      <ErpModalContent size="form" data-testid="apply-posted-payment-dialog">
        <ErpModalHeader>
          <DialogTitle>
            {recordNew ? tr("dialogTitle", "Register payment") : tr("title", "Apply existing payment")}
          </DialogTitle>
          <DialogDescription>
            {isRecordMode
              ? tr("recordDescription", "Record a new payment in a bank or cash journal, post it, and apply it to this document. This updates the outstanding balance.")
              : tr("description", "Choose a payment already posted in Payments. This links it to this document and updates the outstanding balance. It does not charge a customer or transfer money.")}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {recordNew ? (
            <div
              role="group"
              aria-label={tr("modeLabel", "Payment method")}
              className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
            >
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                aria-pressed={mode === "record"}
                data-testid="payment-mode-record"
                className={cn(
                  "min-h-9",
                  mode === "record" && "bg-background text-foreground shadow-sm hover:bg-background",
                )}
                onClick={() => { setMode("record"); setError(null) }}
              >
                {tr("recordTab", "Record new payment")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                aria-pressed={mode === "link"}
                data-testid="payment-mode-link"
                className={cn(
                  "min-h-9",
                  mode === "link" && "bg-background text-foreground shadow-sm hover:bg-background",
                )}
                onClick={() => { setMode("link"); setError(null) }}
              >
                {tr("linkTab", "Link existing payment")}
              </Button>
            </div>
          ) : null}

          {isRecordMode && recordNew ? (
            <div className="space-y-4" data-testid="record-new-payment-panel">
              <ModuleDataNotice state={recordNew.journalsState} />
              {!journalsReady && recordNew.journalsState.status === "loading" ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {tr("loadingJournals", "Loading payment journals…")}
                </p>
              ) : null}
              {!recordNew.canRecord ? (
                <p role="status" className="text-sm">
                  {tr("recordDenied", "You need permission to create and post payments. Ask your accounting administrator, or link an existing posted payment.")}
                </p>
              ) : null}
              {journalsReady && recordNew.journalOptions.length === 0 ? (
                <div className="space-y-2 rounded-(--panel-radius) border border-dashed p-(--panel-padding)">
                  <p className="text-sm font-medium">{tr("emptyJournals", "No payment journals available")}</p>
                  <p className="text-sm text-muted-foreground">
                    {tr("emptyJournalsHint", "Configure an active bank or cash journal matching this document's company and currency before recording a payment.")}
                  </p>
                </div>
              ) : null}
              {journalsReady && recordNew.journalOptions.length > 0 ? (
                <>
                  {recordNew.partnerName || balanceSummary ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border bg-muted/30 px-3 py-2 text-sm">
                      {recordNew.partnerName ? <span className="font-medium">{recordNew.partnerName}</span> : null}
                      {balanceSummary ? (
                        <span className="text-muted-foreground">
                          {tr("openBalance", "Open balance")}:{" "}
                          <span className="font-medium text-foreground tabular-nums">{balanceSummary}</span>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="space-y-2">
                    <Label htmlFor={journalFieldId}>{tr("journal", "Payment journal")}</Label>
                    <Select
                      value={journalId}
                      onValueChange={setJournalId}
                      disabled={pending || unconfirmed || !recordNew.canRecord}
                    >
                      <SelectTrigger id={journalFieldId} data-testid="record-payment-journal" className="min-h-11 w-full">
                        <SelectValue placeholder={tr("chooseJournal", "Choose a bank or cash journal")} />
                      </SelectTrigger>
                      <SelectContent>
                        {recordNew.journalOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor={amountFieldId}>
                        {resolvedCurrencyCode
                          ? `${tr("amount", "Amount")} (${resolvedCurrencyCode})`
                          : tr("amount", "Amount")}
                      </Label>
                      <Input
                        id={amountFieldId}
                        data-testid="record-payment-amount"
                        type="number"
                        min="0.01"
                        step="any"
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                        disabled={pending || unconfirmed || !recordNew.canRecord}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor={dateFieldId}>{tr("date", "Payment date")}</Label>
                      <DatePicker
                        id={dateFieldId}
                        value={paymentDate}
                        onChange={setPaymentDate}
                        disabled={pending || unconfirmed || !recordNew.canRecord}
                      />
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor={refFieldId}>{tr("ref", "Reference (optional)")}</Label>
                      <Input
                        id={refFieldId}
                        data-testid="record-payment-ref"
                        value={paymentRef}
                        onChange={(event) => setPaymentRef(event.target.value)}
                        placeholder={tr("refPlaceholder", "Bank transfer or receipt reference")}
                        disabled={pending || unconfirmed || !recordNew.canRecord}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor={memoFieldId}>{tr("memo", "Memo (optional)")}</Label>
                      <Input
                        id={memoFieldId}
                        data-testid="record-payment-memo"
                        value={paymentMemo}
                        onChange={(event) => setPaymentMemo(event.target.value)}
                        placeholder={tr("memoPlaceholder", "Optional note")}
                        disabled={pending || unconfirmed || !recordNew.canRecord}
                      />
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          ) : (
            <>
              <ModuleDataNotice state={sourceState} />
              {!ready && sourceState.status === "loading" ? <p role="status" className="text-sm text-muted-foreground">{tr("loading", "Loading posted payments…")}</p> : null}
              {!canApply ? <p role="status" className="text-sm">{tr("denied", "You need permission to apply payments. Ask your accounting administrator.")}</p> : null}
              {ready && options.length === 0 ? <div className="space-y-2 rounded-(--panel-radius) border border-dashed p-(--panel-padding)">
                <p className="text-sm font-medium">{tr("empty", "No posted payments available")}</p>
                <p className="text-sm text-muted-foreground">{tr("emptyHint", "Open Payments to record a payment for this company and complete any required approval and posting, then return to apply it here.")}</p>
              </div> : null}
              {ready && options.length > 0 ? <div className="space-y-2">
                <Label htmlFor={id}>{tr("payment", "Posted payment")}</Label>
                <Select value={selected} onValueChange={setSelected} disabled={pending || unconfirmed || !canApply}>
                  <SelectTrigger id={id} className="min-h-11 w-full"><SelectValue placeholder={tr("choose", "Choose a posted payment")} /></SelectTrigger>
                  <SelectContent>{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
                {selected && !linkEligible && canApply ? <p role="status" className="text-sm">{tr("changed", "The selected payment is no longer available. Choose a current posted payment.")}</p> : null}
              </div> : null}
            </>
          )}

          {unconfirmed ? <p role="status" className="text-sm">{tr("unconfirmed", "The result is unconfirmed. Review the saved payment and document balance in Payments before trying another application.")}</p> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {!pending ? <a href="/accounting?tab=payments" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4">{tr("openPayments", "Open Payments")}</a> : null}
        </ErpModalBody>
        <ErpModalFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={pending || !eligible} onClick={() => void submit()}>
            {isRecordMode
              ? (pending ? tr("recordingPending", "Recording payment…") : tr("recordSubmit", "Record and apply payment"))
              : (pending ? tr("pending", "Confirming payment…") : tr("submit", "Apply payment"))}
          </Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
    {navigationDialog}
  </>
}
