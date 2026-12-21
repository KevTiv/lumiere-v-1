"use client"

import { useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { ArrowDownLeft, ArrowRight, ArrowUpRight, CalendarClock, CheckCheck, ChevronRight, CircleAlert, FilePlus2, FileText, Landmark, ReceiptText } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Badge } from "@lumiere/ui/components/badge"
import { Button } from "@lumiere/ui/components/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { paymentMinorUnitsText } from "@lumiere/erp-shared/payment-allocation-projection"
import { invoiceRecordHref } from "./invoice-record"
import { AccountantInsights } from "./accountant-insights"
import { useHistoryPeriod } from "@/lib/use-history-period"
import { InvalidHistoryPeriod } from "../../../components/invalid-history-period"
import {
  buildAccountantOverview, overviewDate, overviewDueDate, overviewLabel, overviewMoneyTotals,
  overviewNumber, overviewResidual, overviewTag,
  type AccountantOverviewData, type OverviewCollection, type OverviewQueueKey, type OverviewRow,
} from "./accountant-overview-model"

const queueIcons: Partial<Record<OverviewQueueKey, string>> = {
  overdue: "bg-destructive/10 text-destructive",
  "bills-due": "bg-warning/10 text-warning",
  deadlines: "bg-warning/10 text-warning",
  "bank-lines": "bg-info/10 text-info",
}

export interface AccountantOverviewProps {
  data: AccountantOverviewData
  companyName?: string
  onNavigate: (tab: string) => void
  onCreateInvoice?: () => void
  onCreateBill?: () => void
  onCreateJournalEntry?: () => void
  onOpenBankLine: (line: OverviewRow, statement: OverviewRow) => void
  /** Optional fixed clock for previews; normal usage follows the current day. */
  now?: Date
}

export function AccountantOverview({ data, companyName, onNavigate, onCreateInvoice, onCreateBill, onCreateJournalEntry, onOpenBankLine, now }: AccountantOverviewProps) {
  const { t } = useTranslation()
  const tr = (key: string, defaultValue: string) => t(`accounting.overview.${key}`, { defaultValue })
  const [historyPeriod, setHistoryPeriod, invalidPeriod] = useHistoryPeriod()
  const model = useMemo(() => buildAccountantOverview(data, now, historyPeriod), [data, now, historyPeriod])
  const [selectedQueue, setSelectedQueue] = useState<OverviewQueueKey>("overdue")
  const [showAll, setShowAll] = useState(false)
  const queueDefs: Array<{ key: OverviewQueueKey; label: string; hint: string; icon: ReactNode; tab: string }> = [
    { key: "overdue", label: tr("overdue", "Overdue receivables"), hint: tr("overdueHint", "Posted invoices with an outstanding balance"), icon: <CircleAlert />, tab: "invoices" },
    { key: "bills-due", label: tr("billsDue", "Bills due soon"), hint: tr("billsDueHint", "Outstanding vendor bills overdue or due within the next seven days"), icon: <ArrowUpRight />, tab: "bills" },
    { key: "draft-invoices", label: tr("draftInvoices", "Draft customer invoices"), hint: tr("draftInvoicesHint", "Review details before posting"), icon: <FileText />, tab: "invoices" },
    { key: "draft-bills", label: tr("draftBills", "Draft vendor bills"), hint: tr("draftBillsHint", "Check supplier details and line items"), icon: <ReceiptText />, tab: "bills" },
    { key: "bank-lines", label: tr("bankLines", "Unreconciled bank lines"), hint: tr("bankLinesHint", "Match statement activity to your records"), icon: <Landmark />, tab: "bank-statements" },
    { key: "unlinked-payments", label: tr("unallocatedPayments", "Payments with funds to allocate"), hint: tr("unallocatedPaymentsHint", "Remaining funds on posted payments, including partially allocated payments"), icon: <ArrowDownLeft />, tab: "payments" },
    { key: "deadlines", label: tr("deadlines", "Tax deadlines"), hint: tr("deadlinesHint", "Due in the next 30 days or overdue, including organization deadlines"), icon: <CalendarClock />, tab: "tax-deadlines" },
    { key: "periods", label: tr("periods", "Open accounting periods"), hint: tr("periodsHint", "Select a period in the close checklist to check readiness"), icon: <CheckCheck />, tab: "period-close" },
  ]
  const activeDef = queueDefs.find((definition) => definition.key === selectedQueue)!
  const activeQueue = model.queues[selectedQueue]
  const activeRows = selectedQueue === "deadlines" || selectedQueue === "overdue" || selectedQueue === "bills-due"
    ? [...activeQueue.rows].sort((a, b) => (overviewDueDate(a)?.getTime() ?? Infinity) - (overviewDueDate(b)?.getTime() ?? Infinity))
    : activeQueue.rows
  const activityTotal = model.activity.months.reduce((sum, month) => sum + month.invoices + month.bills, 0)
  const activityMax = Math.max(1, ...model.activity.months.flatMap((month) => [month.invoices, month.bills]))

  function selectQueue(key: OverviewQueueKey) {
    setSelectedQueue(key)
    setShowAll(false)
  }
  function stateText(collection: OverviewCollection): string {
    switch (collection.state.status) {
      case "loading": return tr("loading", "Loading…")
      case "denied": return tr("denied", "Access restricted")
      case "partial": return tr("partial", "Complete data unavailable")
      case "error": return tr("error", "Unable to load")
      default: return ""
    }
  }
  function queueStatus(key: OverviewQueueKey) {
    const queue = model.queues[key]
    return queue.state.status === "ready"
      ? <Badge variant={key === "overdue" && queue.rows.length ? "destructive" : "secondary"} className="tabular-nums">
        <span className="sr-only">{t("moduleInsights.records")}: </span>{queue.rows.length}
      </Badge>
      : <span className="max-w-28 text-right text-xs text-muted-foreground">{stateText(queue)}</span>
  }
  function stateNotice(collection: OverviewCollection) {
    if (collection.state.status === "ready") return null
    return <div role={collection.state.status === "error" ? "alert" : "status"} className="space-y-3 rounded-lg border border-dashed p-(--panel-padding) text-sm text-muted-foreground">
      <p>{stateText(collection)}</p>
      {"onRetry" in collection.state && collection.state.onRetry && <Button variant="outline" size="sm" onClick={collection.state.onRetry}>{tr("retry", "Retry")}</Button>}
    </div>
  }
  function money(collection: OverviewCollection, empty: string, large = false) {
    if (collection.state.status !== "ready") return <p className="text-sm text-muted-foreground" role="status">{stateText(collection)}</p>
    const totals = overviewMoneyTotals(collection.rows, data.currencies)
    if (!totals.length) return <p className={large ? "text-xl font-medium tracking-tight" : "text-sm text-muted-foreground"}>{empty}</p>
    return <div className="space-y-1">{totals.map((total) => <p key={total.currencyId} className={large ? `${workspaceStyles.metricValue} flex flex-wrap items-baseline gap-x-2 break-words text-(length:--metric-size) leading-tight` : "text-sm tabular-nums"}>
      {new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(total.amount)}
      <span className={large ? "text-xs font-normal tracking-normal text-muted-foreground" : "ml-1 text-xs text-muted-foreground"}>{currencyLabel(total)}</span>
    </p>)}</div>
  }
  function currencyLabel(total: { currencyId: string; currencyLabel: string }): string {
    if (!total.currencyId) return tr("currencyUnspecified", "Currency unspecified")
    if (total.currencyLabel === `Currency #${total.currencyId}`) return `${tr("currency", "Currency")} #${total.currencyId}`
    return total.currencyLabel
  }
  function recordAmount(row: OverviewRow, residual = false): string {
    if (row.allocationBalance) {
      const balance = row.allocationBalance
      const currency = data.currencies.rows.find((candidate) => String(candidate.id) === balance.currencyId)
      return `${paymentMinorUnitsText(balance.remainingMinor, balance.decimalPlaces)} ${String(currency?.code ?? currency?.name ?? `${tr("currency", "Currency")} #${balance.currencyId}`)}`
    }
    const totals = overviewMoneyTotals([row], data.currencies, residual ? overviewResidual : (record) => overviewNumber(record.amountTotal ?? record.amount_total ?? record.amount))
    return totals.map((total) => `${new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(total.amount)} ${currencyLabel(total)}`).join(" · ")
  }
  function recordLink(row: OverviewRow, key: OverviewQueueKey): string | undefined {
    if (["overdue", "bills-due", "draft-invoices", "draft-bills"].includes(key)) return invoiceRecordHref({ id: row.id, moveType: row.moveType ?? row.move_type })
    if (key === "unlinked-payments" || key === "deadlines") {
      const tab = key === "deadlines" ? "tax-deadlines" : "payments"
      return `/accounting?tab=${tab}&filter=${encodeURIComponent(`id:${String(row.id)}`)}`
    }
    return undefined
  }
  const summaryCards = [
    { label: tr("receivables", "Accounts receivable"), collection: model.receivables, icon: <ArrowDownLeft />, key: "draft-invoices" as OverviewQueueKey, tab: "invoices", empty: tr("noReceivables", "No open receivables"), hint: tr("receivablesHint", "Outstanding on posted customer invoices") },
    { label: tr("payables", "Accounts payable"), collection: model.payables, icon: <ArrowUpRight />, key: "draft-bills" as OverviewQueueKey, tab: "bills", empty: tr("noPayables", "No open payables"), hint: tr("payablesHint", "Outstanding on posted vendor bills") },
    { label: tr("overdue", "Overdue receivables"), collection: model.overdue, icon: <CircleAlert />, key: "overdue" as OverviewQueueKey, empty: tr("noOverdue", "No overdue invoices"), hint: tr("overdueSummaryHint", "Follow up on unpaid balances") },
    { label: tr("bankLines", "Unreconciled bank lines"), collection: model.unmatched, icon: <Landmark />, key: "bank-lines" as OverviewQueueKey, hint: tr("bankSummaryHint", "Review statement matches") },
  ]

  const queueHref = selectedQueue === "overdue" ? "/accounting?tab=invoices&filter=queue%3Aoverdue"
    : selectedQueue === "draft-invoices" ? "/accounting?tab=invoices&filter=status%3ADraft"
    : selectedQueue === "draft-bills" ? "/accounting?tab=bills&filter=status%3ADraft" : undefined

  return <div className="space-y-(--group-gap)" data-testid="accountant-overview">
    <div className="flex flex-col gap-(--section-gap) sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wider text-primary">{companyName || tr("workspace", "Company workspace")}</p>
        <h2 className={`${workspaceStyles.sectionTitle} text-xl`}>{tr("deskTitle", "Your accounting desk")}</h2>
        <p className={workspaceStyles.pageDescription}>{tr("description", "Keep balances in view and the next task within reach.")}</p>
      </div>
      <div className={workspaceStyles.actions}>
        {onCreateJournalEntry && <Button size="sm" variant="ghost" onClick={onCreateJournalEntry} data-testid="quick-action-journal_entry"><FileText />{tr("newJournalEntry", "Journal entry")}</Button>}
        {onCreateBill && <Button size="sm" variant="outline" onClick={onCreateBill} data-testid="quick-action-create_bill"><ReceiptText />{tr("newBill", "New bill")}</Button>}
        {onCreateInvoice && <Button size="sm" variant="outline" onClick={onCreateInvoice} data-testid="quick-action-create_invoice"><FilePlus2 />{tr("newInvoice", "New invoice")}</Button>}
      </div>
    </div>

    <nav aria-label={t("accounting.insights.sections")} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {[
        ["financial-overview-title", t("accounting.insights.title")],
        ["accounting-insights-title", t("accounting.insights.insightsTitle")],
        ["insight-aging", t("operationalWorkspaces.p1.agingShortcut", { defaultValue: "Aging and cash outlook" })],
      ].map(([target, label]) => <a key={target} href={`#${target}`} className="inline-flex min-h-8 items-center rounded-sm text-primary underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11">{label}</a>)}
    </nav>

    <h2 id="accountant-action-queues" className="scroll-mt-24 text-lg font-semibold tracking-tight">{t("accounting.insights.queuesTitle")}</h2>
    <div className={`${workspaceStyles.surface} grid grid-cols-1 overflow-hidden min-[360px]:grid-cols-2`}>
      {summaryCards.slice(2).map((card, index) => {
        const className = `ui-metric flex min-w-0 flex-col gap-(--item-padding) p-(--panel-padding) text-left transition-colors hover:bg-muted/40 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring ${index > 0 ? "border-t min-[360px]:border-t-0" : ""} ${index > 1 ? "min-[360px]:border-t xl:border-t-0" : ""} ${index % 2 === 1 ? "min-[360px]:border-l" : ""} ${index === 2 ? "xl:border-l" : ""}`
        const content = <>
        <div className={`flex items-center justify-between gap-2 text-sm font-semibold ${card.key === "overdue" ? "text-destructive" : "text-info"}`}>
          <span>{card.label}</span>
          <span className={`rounded-lg p-1.5 [&>svg]:size-4 ${queueIcons[card.key]}`}>{card.icon}</span>
        </div>
        <div className="flex-1">{card.key === "bank-lines"
          ? <p className="text-(length:--metric-size) font-semibold tracking-tight tabular-nums">{card.collection.state.status === "ready" ? card.collection.rows.length : <span className="text-sm font-normal text-muted-foreground">{stateText(card.collection)}</span>}</p>
          : money(card.collection, card.empty!, true)}</div>
        <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground"><span>{card.hint}</span><ArrowRight className="size-3.5 shrink-0" /></p>
        </>
        return card.tab
          ? <Link key={card.key} href={`/accounting?tab=${card.tab}&filter=queue%3Aopen`} className={className}>{content}</Link>
          : <button key={card.key} type="button" data-tone={card.key === "overdue" ? "destructive" : "info"} className={className} onClick={() => selectQueue(card.key)}>{content}</button>
      })}
    </div>

    <div className="grid gap-(--section-gap) xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <section className="min-w-0 overflow-hidden rounded-(--panel-radius) border bg-card" aria-labelledby="accountant-attention-title">
        <div className="space-y-3 bg-primary/5 px-4 py-3 xl:space-y-0 xl:border-b xl:px-(--panel-padding) xl:py-(--item-padding)">
          <div className="flex items-center justify-between gap-3">
            <h3 id="accountant-attention-title" className="font-semibold text-primary">{tr("attention", "Needs attention")}</h3>
            <span id="accountant-selected-queue-status" className="flex xl:hidden">{queueStatus(selectedQueue)}</span>
          </div>
          <div className="xl:hidden">
            <Select value={selectedQueue} onValueChange={(value) => {
              const definition = queueDefs.find(({ key }) => key === value)
              if (definition) selectQueue(definition.key)
            }}>
              <SelectTrigger
                aria-labelledby="accountant-attention-title"
                aria-describedby="accountant-selected-queue-status"
                data-testid="accountant-mobile-queue-picker"
                className="min-h-11 font-medium"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="w-[var(--radix-select-trigger-width)] max-h-[var(--radix-select-content-available-height)]">
                {queueDefs.map(({ key, label }) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <p className="hidden text-xs text-muted-foreground xl:mt-1 xl:block">{tr("attentionHint", "Choose a queue to review its records.")}</p>
        </div>
        <div className="hidden divide-y xl:block">{queueDefs.map((definition) => (
          <button key={definition.key} type="button" aria-pressed={selectedQueue === definition.key} data-testid={`accountant-queue-${definition.key}`}
            onClick={() => selectQueue(definition.key)}
            className="flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-muted/40 aria-pressed:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
            <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4 ${queueIcons[definition.key] ?? "bg-primary/10 text-primary"}`}>{definition.icon}</span>
            <span className="min-w-0 flex-1 text-sm font-medium">{definition.label}</span>
            {queueStatus(definition.key)}
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        ))}</div>
      </section>

      <section id="accountant-queue-records" className="flex min-w-0 flex-col rounded-(--panel-radius) border bg-card" aria-labelledby="accountant-queue-title" aria-live="polite">
        <div className="rounded-t-(--panel-radius) border-b bg-primary/5 px-5 py-4"><h3 id="accountant-queue-title" className="font-semibold text-primary">{activeDef.label}</h3><p className="mt-1 text-xs text-muted-foreground">{activeDef.hint}</p></div>
        <div className="flex-1 p-(--panel-padding)">
          {stateNotice(activeQueue)}
          {activeQueue.state.status === "ready" && (activeRows.length === 0
            ? <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 rounded-(--panel-radius) bg-muted/30 p-(--group-gap) text-center"><CheckCheck className="size-7 text-muted-foreground" /><p className="text-sm font-medium">{tr("queueClear", "Nothing waiting in this queue")}</p><p className="max-w-xs text-xs text-muted-foreground">{tr("queueClearHint", "New items appear here as your accounting work progresses.")}</p></div>
            : <div className="divide-y">{(showAll ? activeRows : activeRows.slice(0, 6)).map((row) => {
              const href = recordLink(row, selectedQueue)
              const due = overviewDueDate(row)
              const statement = model.statementsById.get(String(row.statementId ?? row.statement_id))
              const body = <><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{overviewLabel(row)}</span><span className="mt-1 block text-xs text-muted-foreground">{due ? `${tr("due", "Due")} ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(due)}` : overviewTag(row.state) || tr("reviewRecord", "Review record")}</span></span><span className="max-w-[45%] break-words text-right text-xs tabular-nums">{recordAmount(row, selectedQueue === "overdue" || selectedQueue === "bills-due")}</span><ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" /></>
              const className = "flex w-full items-center gap-3 rounded-md py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
              return href ? <Link href={href} key={String(row.id)} className={className}>{body}</Link> : <button type="button" key={String(row.id)} className={className} onClick={() => selectedQueue === "bank-lines" && statement ? onOpenBankLine(row, statement) : onNavigate(activeDef.tab)}>{body}</button>
            })}</div>)}
          {!showAll && activeRows.length > 6 && <Button variant="ghost" size="sm" className="mt-3 w-full" onClick={() => setShowAll(true)}>{tr("showAll", "Show all records")} ({activeRows.length})</Button>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          {selectedQueue === "overdue" && activeQueue.state.status === "ready" ? money(activeQueue, tr("noOutstanding", "No outstanding balance")) : <span className="text-xs text-muted-foreground">{tr("liveWorkspace", "Current company workspace")}</span>}
          {queueHref ? <Link href={queueHref} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">{tr("openQueue", "Open filtered list")}<ArrowRight className="size-4" /></Link>
            : <Button variant="ghost" size="sm" onClick={() => onNavigate(activeDef.tab)}>{selectedQueue === "bills-due" ? tr("allBills", "All vendor bills") : tr("openWorkspace", "Open workspace")}<ArrowRight /></Button>}
        </div>
      </section>
    </div>

    {invalidPeriod ? <InvalidHistoryPeriod onClear={() => setHistoryPeriod("all")} /> : <>
    <AccountantInsights key={`${data.organizationId}:${data.companyId}`} data={data} now={now} historyPeriod={historyPeriod} onHistoryPeriodChange={setHistoryPeriod} />

    <section className={`${workspaceStyles.surface} min-w-0 overflow-hidden`} aria-labelledby="accountant-activity-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div><h3 id="accountant-activity-title" className={workspaceStyles.sectionTitle}>{tr("activityTitle", "Document activity")}</h3><p className={`${workspaceStyles.sectionDescription} mt-1`}>{tr("activityHint", "Posted invoices and vendor bills in the selected analysis period")}</p></div>
        {model.activity.state.status === "ready" && <Badge variant="secondary" className="gap-2 tabular-nums">{tr("activityPosted", "Posted documents")}<span>{activityTotal}</span></Badge>}
      </div>
      <div className="space-y-(--section-gap) p-(--panel-padding)">
        {stateNotice({ rows: [], state: model.activity.state })}
        {model.activity.state.status === "ready" && <>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground"><span className="flex items-center gap-2"><span className="size-2 rounded-sm bg-chart-1" />{tr("activityInvoices", "Customer invoices")}</span><span className="flex items-center gap-2"><span className="size-2 rounded-sm bg-chart-2" />{tr("activityBills", "Vendor bills")}</span></div>
          {activityTotal === 0 ? <p className="flex min-h-36 items-center justify-center rounded-lg border border-dashed px-4 text-center text-sm text-muted-foreground">{tr("activityEmpty", "No posted documents in this period")}</p> : <div role="img" aria-label={tr("activityAccessible", "Posted document counts by period. Expand period counts below for exact values.")}>
            <div className="grid h-40 items-end gap-1 border-b border-dashed px-1" style={{ gridTemplateColumns: `repeat(${model.activity.months.length}, minmax(0, 1fr))` }} aria-hidden="true">
              {model.activity.months.map((month) => <div key={month.startMs} className="flex h-full items-end justify-center gap-1.5 sm:gap-3">
                {[{ count: month.invoices, className: "bg-chart-1" }, { count: month.bills, className: "bg-chart-2" }].map((bar, index) => <div key={index} className="flex h-full w-full max-w-7 flex-col justify-end gap-1">
                  <span className="text-center text-[11px] tabular-nums text-muted-foreground">{bar.count || ""}</span><div className={`rounded-t-sm ${bar.className}`} style={{ height: `${bar.count / activityMax * 82}%` }} />
                </div>)}
              </div>)}
            </div>
            <div className="mt-2 flex flex-wrap justify-between gap-2 text-center text-[11px] text-muted-foreground" aria-hidden="true">{model.activity.months.map((month) => <span key={month.startMs}>{month.label}</span>)}</div>
          </div>}
          <div className="flex flex-wrap items-start justify-between gap-3 text-xs text-muted-foreground">
            <p>{tr("activityPeriodHint", "Adaptive reporting-calendar buckets in the selected analysis period; future postings excluded. Current queues and open balances are unaffected.")}</p>
            <details className="w-full">
              <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring">{tr("activityTable", "View period counts")}</summary>
              <table className="mt-3 w-full text-right tabular-nums">
                <caption className="sr-only">{tr("activityTitle", "Document activity")}</caption>
                <thead><tr className="border-b"><th scope="col" className="py-2 text-left font-medium">{tr("activityMonth", "Period")}</th><th scope="col" className="py-2 font-medium">{tr("activityInvoices", "Customer invoices")}</th><th scope="col" className="py-2 font-medium">{tr("activityBills", "Vendor bills")}</th></tr></thead>
                <tbody>{model.activity.months.map((month) => <tr key={month.startMs} className="border-b last:border-0"><th scope="row" className="py-2 text-left font-normal">{month.label}</th><td className="py-2">{month.invoices}</td><td className="py-2">{month.bills}</td></tr>)}</tbody>
              </table>
            </details>
          </div>
        </>}
      </div>
    </section>

    </>}

    <section className="min-w-0 overflow-hidden rounded-(--panel-radius) border bg-card" aria-labelledby="accountant-recent-title">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-4"><div><h3 id="accountant-recent-title" className="font-semibold">{tr("recent", "Recent invoices and bills")}</h3><p className="mt-1 text-xs text-muted-foreground">{tr("recentHint", "Open a document to review its details and next action.")}</p></div><FileText className="size-4 shrink-0 text-muted-foreground" /></div>
      <div className="px-5">{stateNotice(model.recent)}{model.recent.state.status === "ready" && (model.recent.rows.length === 0
        ? <p className="py-8 text-center text-sm text-muted-foreground">{tr("noRecent", "Your invoices and bills will appear here.")}</p>
        : <div className="divide-y">{model.recent.rows.map((row) => <Link key={String(row.id)} href={invoiceRecordHref({ id: row.id, moveType: row.moveType ?? row.move_type })!} className="flex items-center gap-3 py-4 transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
          <span className="hidden size-9 shrink-0 items-center justify-center rounded-lg border sm:flex"><FileText className="size-4 text-muted-foreground" /></span>
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{overviewLabel(row)}</span><span className="mt-1 block text-xs text-muted-foreground">{overviewDate(row) ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(overviewDate(row)!) : "—"}</span></span>
          <span className="max-w-[40%] break-words text-right text-sm tabular-nums">{recordAmount(row)}</span>
          <Badge variant={overviewTag(row.state) === "posted" ? "outline" : "secondary"} className="hidden capitalize sm:inline-flex">{overviewTag(row.state)}</Badge><ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
        </Link>)}</div>)}</div>
    </section>
  </div>
}
