"use client"

import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useErpSession } from "@lumiere/erp-session"
import { useAccountMoveLines, useAccountMoves } from "@lumiere/query-hooks/hooks/accounting"
import { useExpenseSheets } from "@lumiere/query-hooks/hooks/expenses"
import { useProductionLots, useProducts, useUoms } from "@lumiere/query-hooks/hooks/inventory"
import { useMrpProductions } from "@lumiere/query-hooks/hooks/manufacturing"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import Link from "next/link"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { accountMoveHref, expenseSheetHref, moduleTabHref } from "@lumiere/erp-shared/record-links"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { Button } from "@lumiere/ui/components/button"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@lumiere/ui/components/table"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { FarmField, FarmForm, FarmRecordField, FarmSelect, fieldValue } from "./farm-forms"
import { costLineOptions, costReportOptions, lotOptions, orderOptions } from "./farm-link-options"
import { processingPageHref, processingPosition, processingRunLinks } from "./farm-processing-navigation"
import {
  FarmApiError,
  farmApiPath,
  farmDateLabel,
  farmRecordId,
  farmRequest,
  farmWrite,
  type FarmBatchDetail,
  type FarmTranslation,
} from "./farm-batch-model"

type ProcessingLink = {
  eventId: string
  manufacturingOrderId: string
  liveLotId: string
  outputLotId: string
  inputMoveId?: string
  outputs: { moveId: string; lotId: string | null; productId: string; quantity: number; uomId: string }[]
  linkedAt: string
  status: "pending" | "verified"
}

type CostKind = "vendor_bill" | "expense_report" | "journal"

type CostProof = {
  journalLineId: string
  journalId: string
  currencyId: string
  amount: string
  kind: CostKind
  allocationBasis: string
  stepNumber?: number
  expenseReportId: string | null
  businessDate: string
}

type CostLink =
  | (CostProof & { status: "verified" })
  | { status: "source_unavailable"; journalLineId: string }

interface NativeLinks {
  processingLinks: ProcessingLink[]
  costLinks: CostLink[]
  nextProcessingBeforeEventId: string | null
  nextCostBeforeJournalLineId: string | null
  processingAccess: "allowed" | "restricted"
  costAccess: "allowed" | "restricted"
}

const costLabels = {
  vendor_bill: "farmBatches.vendorBill",
  expense_report: "farmBatches.expenseReport",
  journal: "farmBatches.journalEntry",
} as const

const linkClass = "font-medium text-primary underline-offset-4 hover:underline"
function inventoryHref(tab: "lots" | "stock-moves", id: string, companyId: string) {
  return `${moduleTabHref(tab === "lots" ? "warehouse" : "inventory", tab, { id })}&companyId=${companyId}`
}

function recordInput(data: FormData, name: string, label: string, t: FarmTranslation) {
  const value = fieldValue(data, name)
  if (!farmRecordId(value)) throw new FarmApiError(t("farmBatches.invalidRecordId", { label }), 400)
  return value
}

export function FarmNativeLinks({
  view,
  listScope,
  batch,
  companyId,
  scopeKey,
  canWrite,
  locale,
}: {
  view: "processing" | "costs"
  listScope: string
  batch: FarmBatchDetail
  companyId: string
  scopeKey: string
  canWrite: boolean
  locale: string
}) {
  const { t } = useTranslation()
  const [form, setForm] = useState<"link" | "run" | null>(null)
  const queryClient = useQueryClient()
  const [resumeLink, setResumeLink] = useState<ProcessingLink | undefined>()
  const search = useSearchParams()
  const [costBefore, setCostBefore] = useState<string | null>(null)
  const processing = view === "processing"
  const before = processing ? processingPosition(search, listScope).before : costBefore
  const setBefore = (cursor: string | null) => {
    if (!processing) return setCostBefore(cursor)
    window.history.replaceState(null, "", processingPageHref(search, listScope, batch.id, cursor))
  }
  const path = farmApiPath(
    companyId,
    `/${batch.id}/native-links`,
    before
      ? { [view === "processing" ? "beforeProcessingEventId" : "beforeCostJournalLineId"]: before }
      : {},
  )
  const result = useQuery({
    queryKey: ["farm-native-links", scopeKey, batch.id, view, before],
    queryFn: ({ signal }) => farmRequest<NativeLinks>(path, { signal }),
    retry: false,
  })
  const rows = result.data
  if (result.isPending) return <Skeleton aria-label={t("farmBatches.loadingLinkedRecords")} className="h-36 w-full" />
  if (result.isError || !rows) {
    return (
      <div role="status" className="space-y-3 text-sm">
        <p>{t("farmBatches.linkedRecordsCouldNotBeLoaded")}</p>
        <Button variant="outline" size="sm" onClick={() => void result.refetch()}>
          {t("farmBatches.tryAgain")}
        </Button>
      </div>
    )
  }
  const access = processing ? rows.processingAccess : rows.costAccess
  if (access !== "allowed") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("farmBatches.yourRoleDoesNotHaveAccessToLabel")}
      </p>
    )
  }
  const nextPage = processing ? rows.nextProcessingBeforeEventId : rows.nextCostBeforeJournalLineId
  const events = batch.events.filter((event) => event.kind === "processing")
  const formSaved = () => {
    setForm(null)
    setResumeLink(undefined)
    if (before) setBefore(null)
    else void result.refetch()
    if (!processing)
      void queryClient.invalidateQueries({
        queryKey: ["farm-linked-posted-costs", scopeKey, companyId, batch.id],
      })
  }
  return (
    <section className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className={workspaceStyles.sectionTitle}>
            {processing ? t("farmBatches.processingRuns") : t("farmBatches.postedCosts")}
          </h2>
          <p className={workspaceStyles.sectionDescription}>
            {processing
              ? t("farmBatches.connectAMeasuredRunWithCompletedStock")
              : t("farmBatches.connectExistingPostedCostsAndRecordHow")}
          </p>
        </div>
        {canWrite && (!processing || events.length > 0) && (
          <div className="flex flex-wrap gap-2">
            {processing && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setResumeLink(undefined)
                  setForm("run")
                }}
              >
                {t("farmBatches.runOrResumeProcessing")}
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => setForm("link")}>
              {processing ? t("farmBatches.linkCompletedRun") : t("farmBatches.linkPostedCost")}
            </Button>
          </div>
        )}
      </div>
      {processing ? (
        <ProcessingRows
          links={rows.processingLinks}
          batch={batch}
          companyId={companyId}
          listScope={listScope}
          locale={locale}
          onResume={
            canWrite
              ? (link) => {
                  setResumeLink(link)
                  setForm("run")
                }
              : undefined
          }
        />
      ) : (
        <CostRows links={rows.costLinks} locale={locale} workflow={batch.workflow} />
      )}
      {(before || nextPage) && (
        <nav aria-label={t("farmBatches.linkedRecordPages")} className="flex flex-wrap gap-2">
          {before && (
            <Button type="button" size="sm" variant="outline" onClick={() => setBefore(null)}>
              {t("farmBatches.firstPage")}
            </Button>
          )}
          {nextPage && (
            <Button type="button" size="sm" variant="outline" onClick={() => setBefore(nextPage)}>
              {t("farmBatches.nextPage")}
            </Button>
          )}
        </nav>
      )}
      {form &&
        canWrite &&
        (processing ? (
          <ProcessingForm
            batch={batch}
            companyId={companyId}
            run={form === "run"}
            resume={form === "run" ? resumeLink : undefined}
            onClose={() => setForm(null)}
            onSaved={formSaved}
            onSaveFailed={() => void result.refetch()}
          />
        ) : (
          <CostForm
            batch={batch}
            companyId={companyId}
            onClose={() => setForm(null)}
            onSaved={formSaved}
          />
        ))}
    </section>
  )
}

function ProcessingRows({
  links, batch, listScope, companyId, locale, onResume,
}: {
  links: ProcessingLink[]
  batch: FarmBatchDetail
  listScope: string
  companyId: string
  locale: string
  onResume?: (item: ProcessingLink) => void
}) {
  const { t } = useTranslation()
  const { organizationId } = useErpSession()
  const { checkPermission, permissionsReady } = useRBAC()
  const canRead = (resource: string) => permissionsReady !== false && checkPermission(resource, "read").allowed
  const canOpenOrder = canRead("module:manufacturing")
  const canOpenStock = canRead("module:inventory")
  const search = useSearchParams()
  const selected = processingPosition(search, listScope).eventId
  const focusRow = useRef<HTMLTableRowElement>(null)
  useEffect(() => { focusRow.current?.focus() }, [selected])
  const orgId = BigInt(organizationId ?? 0)
  const hasOutput = orgId > 0n && links.some((item) => item.status === "verified" && item.outputs.length > 0)
  const productAccess = hasOutput && canRead("product")
  const products = useProducts(orgId, undefined, productAccess)
  const units = useUoms(orgId, undefined, hasOutput)
  const productNames = new Map(productAccess && products.isSuccess
    ? products.data.filter((product) => String(product.organizationId) === String(orgId)).map((product) => [String(product.id), product.name])
    : [])
  const unitNames = new Map(hasOutput && units.isSuccess
    ? units.data.filter((unit) => String(unit.organizationId) === String(orgId)).map((unit) => [String(unit.id), unit.symbol || unit.name])
    : [])
  const events = new Map(batch.events.filter((event) => event.kind === "processing").map((event) => [event.id, event]))
  if (links.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("farmBatches.noCompletedProcessingRunsAreLinkedYet")}</p>
  }
  return (
    <div className={workspaceStyles.surface}>
      {selected && !links.some((item) => item.eventId === selected) && (
        <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
          {t("farmBatches.farmEvent")} #{selected} · {t("farmBatches.unavailable")}
        </p>
      )}
      {(!canOpenOrder || !canOpenStock) && (
        <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">{t("farmBatches.yourRoleDoesNotHaveAccessToLabel")}</p>
      )}
      <Table pagination={false} viewportLabel={t("farmBatches.linkedProcessingRuns")}>
        <TableHeader>
          <TableRow>
            <TableHead>{t("farmBatches.farmEvent")}</TableHead>
            <TableHead>{t("farmBatches.manufacturingOrder")}</TableHead>
            <TableHead>{t("farmBatches.inputLot")}</TableHead>
            <TableHead>{t("farmBatches.outputLots")}</TableHead>
            <TableHead>{t("farmBatches.status")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {links.map((item) => {
            const paths = processingRunLinks(search, listScope, batch.id, item.eventId, item.manufacturingOrderId)
            const event = events.get(item.eventId)
            const verified = item.status === "verified"
            const remember = () => { if (paths) window.history.replaceState(null, "", paths.origin) }
            const stockLink = (tab: "lots" | "stock-moves", id?: string | null) => {
              if (!farmRecordId(id)) return null
              const label = tab === "lots" ? t("farmBatches.lotIdLabel", { id }) : `${t("manufacturing.page.stockMoves.move")} #${id}`
              return canOpenStock ? (
                <Link className={linkClass} href={inventoryHref(tab, id, companyId)} onNavigate={remember}>{label}</Link>
              ) : <span>{label}</span>
            }
            return (
              <TableRow
                key={item.eventId}
                ref={selected === item.eventId ? focusRow : undefined}
                tabIndex={-1}
                data-state={selected === item.eventId ? "selected" : undefined}
                className="focus-visible:outline-primary"
              >
                <TableCell>
                  {paths && event && event.businessDate <= batch.asOf ? (
                    <Link className={linkClass} href={paths.event} onNavigate={remember}>
                      #{event.id} · {farmDateLabel(event.businessDate, locale)}
                    </Link>
                  ) : <>#{item.eventId}</>}
                </TableCell>
                <TableCell>
                  {canOpenOrder && paths ? (
                    <Link className={linkClass} href={paths.order} onNavigate={remember}>#{item.manufacturingOrderId}</Link>
                  ) : <>#{item.manufacturingOrderId}</>}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    {stockLink("lots", item.liveLotId)}
                    {verified && stockLink("stock-moves", item.inputMoveId)}
                  </div>
                </TableCell>
                <TableCell>
                  {!verified ? t("farmBatches.awaitingCompletion") : (
                    <ul className="space-y-2">
                      {item.outputs.map((output) => (
                        <li key={output.moveId}>
                          <div>
                            {productNames.get(output.productId) || `${t("manufacturing.manufacturingOrders.columns.productId")} #${output.productId}`}
                            {" · "}{output.quantity.toLocaleString(locale, { maximumSignificantDigits: 17 })}{" "}
                            {unitNames.get(output.uomId) || `${t("manufacturing.page.stockMoves.unit")} #${output.uomId}`}
                          </div>
                          <div className="flex flex-wrap gap-x-3">
                            {stockLink("lots", output.lotId)}
                            {stockLink("stock-moves", output.moveId)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </TableCell>
                <TableCell>
                  {verified ? t("farmBatches.verified") : onResume && item.status === "pending" ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => onResume(item)}>
                      {t("farmBatches.resume")}
                    </Button>
                  ) : t("farmBatches.pending")}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

function CostRows({ links, locale, workflow }: { links: CostLink[]; locale: string; workflow: FarmBatchDetail["workflow"] }) {
  const { t } = useTranslation()
  const currencies = useCurrencies()
  const currencyById = new Map(currencies.data?.map((row) => [String(row.id), row.code]))
  if (links.length === 0)
    return <p className="text-sm text-muted-foreground">{t("farmBatches.noPostedCostsAreLinkedYet")}</p>
  return (
    <div className={workspaceStyles.surface}>
      <Table viewportLabel={t("farmBatches.linkedCosts")}>
        <TableHeader>
          <TableRow>
            <TableHead>{t("farmBatches.date")}</TableHead>
            <TableHead>{t("farmBatches.source")}</TableHead>
            <TableHead>{t("farmBatches.allocationBasis")}</TableHead>
            <TableHead className="text-right">{t("farmBatches.amount")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {links.map((item) =>
            item.status === "source_unavailable" ? (
              <TableRow key={item.journalLineId}>
                <TableCell colSpan={4} className="whitespace-normal text-muted-foreground">
                  {t("farmBatches.unverifiedJournalLine", { id: item.journalLineId })}
                </TableCell>
              </TableRow>
            ) : (
              <TableRow key={item.journalLineId}>
                <TableCell>{farmDateLabel(item.businessDate, locale)}</TableCell>
                <TableCell>
                  <Link
                    className={linkClass}
                    href={
                      item.expenseReportId
                        ? expenseSheetHref(item.expenseReportId)
                        : accountMoveHref(item.journalId)
                    }
                  >
                    {t(costLabels[item.kind])} #{item.expenseReportId ?? item.journalId}
                  </Link>
                </TableCell>
                <TableCell className="max-w-56 whitespace-normal wrap-anywhere">
                  {item.stepNumber && <p className="font-medium">{workflow?.steps[item.stepNumber - 1]?.name}</p>}
                  {item.allocationBasis}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {item.amount}{" "}
                  {String(currencyById.get(item.currencyId) ?? t("farmBatches.currencyLabel", { id: item.currencyId }))}
                </TableCell>
              </TableRow>
            ),
          )}
        </TableBody>
      </Table>
    </div>
  )
}

type LinkFormProps = {
  batch: FarmBatchDetail
  companyId: string
  onSaved: () => void
  onClose: () => void
}

function ProcessingForm({
  batch,
  companyId,
  run,
  resume,
  onSaved,
  onSaveFailed,
  onClose,
}: LinkFormProps & {
  run: boolean
  resume?: ProcessingLink
  onSaveFailed: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = formattingLocale(i18n.language)
  const events = batch.events.filter((event) => event.kind === "processing")
  const options = events.map(
    (event) => [event.id, `${farmDateLabel(event.businessDate, locale)} · ${t("farmBatches.animals", { countLabel: event.count.toLocaleString(locale) })} · #${event.id}`] as const,
  )
  const [eventId, setEventId] = useState(resume?.eventId ?? options[0]?.[0] ?? "")
  const [orderId, setOrderId] = useState(resume?.manufacturingOrderId ?? "")
  const [liveLotId, setLiveLotId] = useState(resume?.liveLotId ?? "")
  const [outputLotId, setOutputLotId] = useState(resume?.outputLotId ?? "")
  const { organizationId } = useErpSession()
  const orgId = BigInt(organizationId ?? 0)
  const orders = useMrpProductions(orgId)
  const lots = useProductionLots(orgId, undefined, true, BigInt(companyId))
  const productRows = useProducts(orgId)
  const products = new Map(productRows.data?.map((row) => [String(row.id), row.name]))
  const order = orders.data?.find((row) => String(row.id) === orderId)
  const orderProductId = order && String(order.productId)
  return (
    <FarmForm<ProcessingLink>
      title={run ? t("farmBatches.runOrResumeProcessing") : t("farmBatches.linkCompletedProcessing")}
      description={
        run
          ? t("farmBatches.useTheMeasuredRunItsPreparedManufacturing")
          : t("farmBatches.chooseAMeasuredFarmEventAndEnter")
      }
      submitLabel={run ? t("farmBatches.confirmProcessing") : t("farmBatches.linkProcessing")}
      onSaved={onSaved}
      onSaveFailed={onSaveFailed}
      onClose={onClose}
      onSave={(data) => {
        const event = events.find((row) => row.id === fieldValue(data, "eventId"))
        if (!event) throw new FarmApiError(t("farmBatches.chooseARecordedProcessingEvent"), 400)
        return farmRequest(
          farmApiPath(companyId, `/${batch.id}/${run ? "processing-runs" : "processing-links"}`),
          farmWrite("POST", {
            companyId,
            eventId: event.id,
            manufacturingOrderId: recordInput(data, "manufacturingOrderId", t("farmBatches.manufacturingOrderID"), t),
            liveLotId: recordInput(data, "liveLotId", t("farmBatches.liveLotID"), t),
            outputLotId: recordInput(data, "outputLotId", t("farmBatches.primaryOutputLotID"), t),
            ...(run ? { expectedEventRevision: event.revision } : {}),
          }),
        )
      }}
    >
      <FarmSelect
        label={t("farmBatches.processingEvent")}
        name="eventId"
        value={eventId}
        options={options}
        onChange={setEventId}
      />
      <FarmRecordField
        label={t("farmBatches.manufacturingOrderID")}
        name="manufacturingOrderId"
        value={orderId}
        options={orderOptions(orders.data ?? [], companyId, run, products, locale, resume?.manufacturingOrderId)}
        loading={orders.isPending}
        failed={orders.isError}
        onChange={(next) => {
          setOrderId(next)
          // The order already names the lot it produces, and its product decides which lots still fit.
          setOutputLotId(String(orders.data?.find((row) => String(row.id) === next)?.lotProducingId ?? ""))
          setLiveLotId("")
        }}
      />
      <FarmRecordField
        label={t("farmBatches.liveLotID")}
        name="liveLotId"
        value={liveLotId}
        options={lotOptions(lots.data ?? [], companyId, "live", orderProductId, products)}
        loading={lots.isPending}
        failed={lots.isError}
        onChange={setLiveLotId}
      />
      <FarmRecordField
        label={t("farmBatches.primaryOutputLotID")}
        name="outputLotId"
        value={outputLotId}
        options={lotOptions(lots.data ?? [], companyId, "output", orderProductId, products)}
        loading={lots.isPending}
        failed={lots.isError}
        onChange={setOutputLotId}
      />
    </FarmForm>
  )
}

function CostForm({ batch, companyId, onSaved, onClose }: LinkFormProps) {
  const { t, i18n } = useTranslation()
  const locale = formattingLocale(i18n.language)
  const [kind, setKind] = useState<CostKind>("vendor_bill")
  const [lineId, setLineId] = useState("")
  const [reportId, setReportId] = useState("")
  const { organizationId } = useErpSession()
  const orgId = BigInt(organizationId ?? 0)
  const lines = useAccountMoveLines(orgId)
  const moves = useAccountMoves(orgId)
  const reports = useExpenseSheets(orgId)
  const reportMove = reports.data?.find((row) => String(row.id) === reportId)?.accountMoveId
  const reportMoveId = reportMove == null ? undefined : String(reportMove)
  const [step, setStep] = useState("all")
  return (
    <FarmForm<CostProof>
      title={t("farmBatches.linkPostedCost")}
      description={t("farmBatches.useThePostedJournalLineThatCarries")}
      submitLabel={t("farmBatches.linkCost")}
      onSaved={onSaved}
      onClose={onClose}
      onSave={(data) =>
        farmRequest(
          farmApiPath(companyId, `/${batch.id}/cost-links`),
          farmWrite("POST", {
            companyId,
            kind,
            journalLineId: recordInput(data, "journalLineId", t("farmBatches.postedJournalLineID"), t),
            allocationBasis: fieldValue(data, "allocationBasis"),
            stepNumber: step === "all" ? undefined : Number(step),
            ...(kind === "expense_report"
              ? { expenseReportId: recordInput(data, "expenseReportId", t("farmBatches.expenseReportID"), t) }
              : {}),
          }),
        )
      }
    >
      <FarmSelect
        label={t("farmBatches.costSource")}
        name="kind"
        value={kind}
        options={Object.entries(costLabels).map(([value, label]) => [value, t(label)])}
        onChange={(value) => {
          if (value === "vendor_bill" || value === "expense_report" || value === "journal") {
            setKind(value)
            setLineId("")
          }
        }}
      />
      {kind === "expense_report" && (
        <FarmRecordField
          label={t("farmBatches.expenseReportID")}
          name="expenseReportId"
          value={reportId}
          options={costReportOptions(reports.data ?? [], companyId)}
          loading={reports.isPending}
          failed={reports.isError}
          onChange={(next) => {
            setReportId(next)
            setLineId("")
          }}
        />
      )}
      <FarmRecordField
        label={t("farmBatches.postedJournalLineID")}
        name="journalLineId"
        value={lineId}
        options={costLineOptions(lines.data ?? [], moves.data ?? [], companyId, kind, reportMoveId, locale)}
        loading={lines.isPending || moves.isPending}
        failed={lines.isError || moves.isError}
        disabled={kind === "expense_report" && !reportId}
        onChange={setLineId}
      />
      {batch.workflow && <FarmSelect label={t("batchFlow.allocate")} name="stepNumber" value={step} onChange={setStep}
        options={[["all", t("batchFlow.wholeJob")], ...batch.workflow.steps.map((item, i) => [String(i + 1), item.name] as const)]} />}
      <FarmField label={t("farmBatches.allocationBasis")} name="allocationBasis" maxLength={500} />
    </FarmForm>
  )
}
