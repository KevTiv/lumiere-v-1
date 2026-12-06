"use client"

import { useId, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { useTranslation } from "@lumiere/i18n"
import { formatImportAmount } from "@lumiere/ui/ai-chat/import-task-status-card"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import {
  isModuleBackfillRecordId,
  moduleBackfillTabs,
  moduleBackfillRecordHref,
  type BackfillModule,
} from "./module-backfill-navigation"
import {
  shopSaleMappingDiff,
  shopSaleSharedMappings,
  type ShopSaleMappingChange,
  type ShopSaleProductCandidate,
} from "./module-backfill-record"
import { apiFetch } from "./api-fetch"
import { chatImportReceiptKey } from "./chat-import-task"
import {
  startDurableImportRun,
  type ShopSaleDuplicateApproval,
} from "./durable-import-request"
import { importAmountUnits } from "./import-workflow"
import { ImportsPausedError, importsPausedFrom } from "./import-write-pause"
import type {
  ReviewDetail,
  ReviewedRecordOperation,
  ReviewRow,
} from "./import-review-model"

type Receipt = {
  catalogAvailable?: boolean
  results: Array<{
    itemId: string
    status: "ready" | "saved" | "matched" | "held" | "conflict"
    reason?: string
    recordId?: string | null
    digest?: string
    periodStart?: string
    periodEnd?: string
    facts?: Record<string, string | null>
    productCandidates?: ShopSaleProductCandidate[]
    mappingChange?: ShopSaleMappingChange
    duplicateReview?: { recordIds: string[]; approvalNote?: string }
  }>
}
type Contact = {
  id: string | number
  name: string
  isCustomer?: boolean
  is_customer?: boolean
}

function previewShopSales(rows: Receipt["results"]) {
  const currencies = new Map<
    string,
    { newAmount: bigint; existingAmount: bigint }
  >()
  let alreadyPresent = 0
  for (const row of rows) {
    const { amount, currency } = row.facts ?? {}
    if (
      typeof amount !== "string" ||
      !/^\d{1,12}(?:\.\d{1,6})?$/.test(amount) ||
      typeof currency !== "string" ||
      !/^[A-Z]{3}$/.test(currency) ||
      (row.recordId != null && !isModuleBackfillRecordId(row.recordId))
    )
      return null
    const totals = currencies.get(currency) ?? {
      newAmount: 0n,
      existingAmount: 0n,
    }
    const units = importAmountUnits(amount)
    if (row.recordId) {
      alreadyPresent += 1
      totals.existingAmount += units
    } else {
      totals.newAmount += units
    }
    currencies.set(currency, totals)
  }
  return { alreadyPresent, currencies }
}

function formatPreviewUnits(units: bigint, locale?: string) {
  const decimals = (units % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "")
  const whole = String(units / 1_000_000n)
  return formatImportAmount(decimals ? `${whole}.${decimals}` : whole, locale)
}

function destinationHref(
  destination: string,
  taskId: string | undefined,
  companyId: number,
) {
  if (!taskId) return destination
  const [path, query] = destination.split("?", 2)
  const params = new URLSearchParams(query)
  params.set("backfillTask", taskId)
  params.set("backfillCompany", String(companyId))
  return `${path}?${params}`
}

export function ModuleBackfillAction({
  detail,
  taskId,
  companyId,
  organizationId,
  actor,
  disabled,
}: {
  detail: ReviewDetail
  taskId?: string
  companyId: number
  organizationId: number
  actor: string | null | undefined
  disabled: boolean
}) {
  return detail.reviewOperations?.map((operation) => {
    const eligible = new Set(operation.itemIds)
    const items = detail.items.filter(
      (item) => item.state !== "excluded" && eligible.has(item.id),
    )
    return items.length ? (
      <BackfillAction
        key={`${organizationId}:${companyId}:${actor}:${detail.id}:${operation.key}:${operation.version}`}
        batchId={detail.id}
        taskId={taskId}
        companyId={companyId}
        organizationId={organizationId}
        actor={actor}
        operation={operation}
        items={items}
        disabled={disabled}
      />
    ) : null
  })
}

function BackfillAction({
  batchId,
  taskId,
  companyId,
  organizationId,
  actor,
  items,
  operation,
  disabled,
}: {
  batchId: string
  taskId?: string
  companyId: number
  organizationId: number
  actor: string | null | undefined
  items: ReviewRow[]
  operation: ReviewedRecordOperation
  disabled: boolean
}) {
  const { t, i18n } = useTranslation()
  const cache = useQueryClient()
  const productMatchId = useId()
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [productOverrides, setProductOverrides] = useState<
    Record<string, { revision: number; choice: ShopSaleProductCandidate }>
  >({})
  const [duplicateApprovals, setDuplicateApprovals] = useState<
    Record<string, { revision: number; approval: ShopSaleDuplicateApproval }>
  >({})
  const [showMatches, setShowMatches] = useState(false)
  const [confirmedSharedMappings, setConfirmedSharedMappings] = useState(false)
  const [scheduledPreview, setScheduledPreview] = useState<string | null>(null)
  const [preview, setPreview] = useState<{
    key: string
    sourceKey: string
    receipt: Receipt
  } | null>(null)
  const canMatchCustomer = operation.reviewedRecord.inputs.includes("customer")
  const dispatch = operation.reviewedRecord.dispatch
  const sourceKey = JSON.stringify(items.map(({ id, revision }) => [id, revision]))
  const itemById = new Map(items.map((item) => [item.id, item]))
  const selectedProduct = (item: ReviewRow) => {
    const selected = productOverrides[item.id]
    return selected?.revision === item.revision ? selected.choice : undefined
  }
  const rowInputs = (item: ReviewRow) => {
    const product = selectedProduct(item)
    const duplicate = duplicateApprovals[item.id]
    const approval = duplicate?.revision === item.revision ? duplicate.approval : undefined
    return {
      itemId: item.id,
      revision: item.revision,
      customerId: overrides[item.id] || undefined,
      productId: product?.productId,
      variantId: product?.variantId,
      duplicateApproval: approval?.note.trim() ? approval : undefined,
    }
  }
  const key = JSON.stringify(items.map(rowInputs))
  const ready =
    preview?.key === key
      ? preview.receipt.results.filter((row) => row.status === "ready")
      : []
  const contacts = useQuery({
    queryKey: ["module-backfill-contacts", organizationId, companyId, actor],
    enabled: showMatches && canMatchCustomer,
    queryFn: async ({ signal }): Promise<Contact[]> => {
      const response = await apiFetch(
        `/api/query/contacts?companyId=${companyId}`,
        { signal },
      )
      if (!response.ok) throw new Error("Customer list unavailable.")
      const result: { data: Contact[] } = await response.json()
      return result.data.filter((row) => row.isCustomer ?? row.is_customer)
    },
  })
  const write = useMutation({
    mutationFn: async (previewOnly: boolean): Promise<Receipt> => {
      const results: Receipt["results"] = []
      let catalogAvailable = true
      const digests = new Map(ready.map((row) => [row.itemId, row.digest]))
      if (!previewOnly && taskId) {
        const adapter = operation.reviewedRecord.dispatch
        if (adapter !== "sales" && adapter !== "shop_sales" && adapter !== "warehouse") {
          throw new Error("This import operation is unavailable.")
        }
        const rows = items.flatMap(item => {
          const expectedDigest = digests.get(item.id)
          return expectedDigest ? [{
            batchId, ...rowInputs(item), expectedDigest,
          }] : []
        })
        await startDurableImportRun(taskId, {
          companyId,
          adapter,
          config: { rows },
          rows: rows.map(({ batchId, itemId, revision }) => ({ batchId, itemId, revision })),
        })
        return { results }
      }
      const selected = previewOnly
        ? items
        : items.filter((item) => digests.has(item.id))
      for (let start = 0; start < selected.length; start += 200) {
        const response = await apiFetch(
          `/api/import-reviews/${batchId}/module-backfill`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              companyId,
              module: operation.reviewedRecord.dispatch,
              preview: previewOnly,
              rows: selected.slice(start, start + 200).map((item) => ({
                ...rowInputs(item),
                expectedDigest: previewOnly ? undefined : digests.get(item.id),
              })),
            }),
          },
        )
        if (!response.ok) {
          const paused = await importsPausedFrom(response)
          if (paused) throw paused
        }
        if (!response.ok)
          throw new Error(
            "Could not verify the backfill. Retry to reconcile saved records.",
          )
        const receipt: Receipt = await response.json()
        results.push(...receipt.results)
        catalogAvailable &&= receipt.catalogAvailable !== false
      }
      return { results, catalogAvailable }
    },
    onSuccess: (receipt, previewOnly) => {
      if (previewOnly) {
        setPreview({ key, sourceKey, receipt })
        setConfirmedSharedMappings(false)
      }
      else if (taskId) setScheduledPreview(key)
    },
    onSettled: (_data, _error, previewOnly) => {
      if (!previewOnly)
        return Promise.all([
          cache.invalidateQueries({ queryKey: ["durable-import-runs"] }),
          cache.invalidateQueries({
            queryKey: ["module-backfill", organizationId, companyId],
          }),
          cache.invalidateQueries({
            predicate: ({ queryKey }) =>
              queryKey[0] === "import-workflow" &&
              queryKey[2] === organizationId &&
              queryKey[3] === companyId,
          }),
          ...(taskId && actor
            ? [
                cache.invalidateQueries({
                  queryKey: chatImportReceiptKey(
                    { identity: actor, organizationId, companyId },
                    taskId,
                  ),
                }),
              ]
            : []),
        ])
    },
  })
  const pendingPreview =
    preview?.key === key
      ? preview.receipt.results.filter(
          (row) => row.status === "held" || row.status === "conflict",
        )
      : []
  const held =
    (write.variables === false
      ? { results: [...pendingPreview, ...(write.data?.results ?? [])] }
      : preview?.key === key
        ? preview.receipt
        : undefined
    )?.results.filter(
      (row) => row.status === "held" || row.status === "conflict",
    ) ?? []
  const results = write.variables === false ? (write.data?.results ?? []) : []
  const matched = results.filter((row) => row.status === "matched").length
  const saved = results.filter((row) => row.status === "saved").length
  const showPreview =
    ready.length > 0 && (!write.isSuccess || write.variables === true)
  const salesPreview =
    dispatch === "shop_sales" && showPreview
      ? previewShopSales(ready)
      : undefined
  const sharedMappings =
    dispatch === "shop_sales" && showPreview ? shopSaleSharedMappings(ready) : []
  const needsMappingConfirmation = sharedMappings.length > 0 && !confirmedSharedMappings
  const productMatches =
    dispatch === "shop_sales" && preview?.sourceKey === sourceKey
      ? preview.receipt.results.flatMap((row) => {
          const item = itemById.get(row.itemId)
          if (!item) return []
          const selected = selectedProduct(item)
          const options = new Map(
            (row.productCandidates ?? []).map((candidate) => [
              productChoiceKey(candidate),
              candidate,
            ]),
          )
          if (selected) options.set(productChoiceKey(selected), selected)
          if (!options.size) return []
          const hasSuggestions = [...options.values()].some(candidate => candidate.reason === "similar_wording")
          const sourceProduct = hasSuggestions
            ? item.source.fields.find(field => field.key === "product_label")?.sourceValue
            : undefined
          return [{ item, options, selected, hasSuggestions, sourceProduct }]
        })
      : []
  const duplicateReviews =
    dispatch === "shop_sales" && preview?.sourceKey === sourceKey
      ? preview.receipt.results.flatMap((row) => {
          const item = itemById.get(row.itemId)
          return item && row.duplicateReview?.recordIds.length
            ? [{ item, recordId: row.recordId, ...row.duplicateReview }]
            : []
        })
      : []
  const recordLinks = results.flatMap((row) => {
    if (
      (row.status !== "saved" && row.status !== "matched") ||
      !isModuleBackfillRecordId(row.recordId) ||
      !Object.hasOwn(moduleBackfillTabs, dispatch)
    )
      return []
    return [
      {
        itemId: row.itemId,
        label: itemById.get(row.itemId)?.source.label,
        // A matched record may have been stored by an earlier import.
        href: moduleBackfillRecordHref(dispatch as BackfillModule, {
          companyId,
          recordId: row.recordId,
          taskId: row.status === "saved" ? taskId : undefined,
        }),
      },
    ]
  })
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={disabled || write.isPending}
          onClick={() => write.mutate(true)}
        >
          Preview {operation.label.toLowerCase()}
        </Button>
        {showPreview ? (
          <Button
            disabled={disabled || write.isPending || salesPreview === null || scheduledPreview === key || needsMappingConfirmation}
            onClick={() => write.mutate(false)}
          >
            {write.isPending
              ? "Working…"
              : `Save and verify ${ready.length} records`}
          </Button>
        ) : null}
        {canMatchCustomer ? (
          <Button
            variant="ghost"
            disabled={disabled || write.isPending}
            onClick={() => setShowMatches(!showMatches)}
          >
            Match customers
          </Button>
        ) : null}
        <a
          className="underline underline-offset-4"
          href={destinationHref(operation.destination, taskId, companyId)}
        >
          Open {operation.label.toLowerCase()}
        </a>
      </div>
      {salesPreview === null ? (
        <p role="alert">
          {t("settings.importTask.shopSalesPreviewUnavailable", {
            defaultValue:
              "Shop Sales totals could not be verified. Refresh the preview before saving.",
          })}
        </p>
      ) : salesPreview ? (
        <div className="space-y-1 rounded-md bg-muted/40 p-2 tabular-nums">
          <p className="font-medium">
            {t("settings.importTask.shopSalesPreviewCounts", {
              defaultValue:
                "Preview · {{newCount}} new · {{existingCount}} already present · {{heldCount}} held",
              newCount: ready.length - salesPreview.alreadyPresent,
              existingCount: salesPreview.alreadyPresent,
              heldCount: held.length,
            })}
          </p>
          {[...salesPreview.currencies]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([currency, totals]) => (
              <p key={currency}>
                {t("settings.importTask.shopSalesPreviewAmounts", {
                  defaultValue:
                    "{{currency}} {{newAmount}} to create · {{currency}} {{existingAmount}} already present",
                  currency,
                  newAmount: formatPreviewUnits(
                    totals.newAmount,
                    i18n?.language,
                  ),
                  existingAmount: formatPreviewUnits(
                    totals.existingAmount,
                    i18n?.language,
                  ),
                })}
              </p>
            ))}
        </div>
      ) : null}
      {preview?.key === key && preview.receipt.catalogAvailable === false ? (
        <p role="status">{t("moduleRecords.catalogUnavailable")}</p>
      ) : null}
      {showMatches && canMatchCustomer ? (
        contacts.isPending ? (
          <p>Loading customers…</p>
        ) : contacts.isError ? (
          <p role="alert">Customer list unavailable.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {items.map((item) => (
              <label className="grid gap-1" key={item.id}>
                {item.source.label}
                <select
                  className="w-full rounded border bg-background p-1"
                  value={overrides[item.id] ?? ""}
                  disabled={disabled || write.isPending}
                  onChange={(event) => {
                    const id = event.currentTarget.value
                    setOverrides((current) => ({ ...current, [item.id]: id }))
                  }}
                >
                  <option value="">Match by source name</option>
                  {contacts.data?.map((contact) => (
                    <option key={contact.id} value={contact.id}>
                      {contact.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )
      ) : null}
      {productMatches.length ? (
        <div className="grid max-h-60 gap-2 overflow-y-auto sm:grid-cols-2">
          {productMatches.map(({ item, options, selected, hasSuggestions, sourceProduct }) => {
            const sourceProductId = `${productMatchId}-${item.id}`
            return (
              <div className="grid min-w-0 gap-1" key={item.id}>
                <label className="grid min-w-0 gap-1">
                  {t("moduleRecords.chooseCatalogProduct", {
                    source: item.source.label,
                  })}
                  <select
                    className="w-full rounded border bg-background p-1"
                    aria-describedby={sourceProduct ? sourceProductId : undefined}
                    value={selected ? productChoiceKey(selected) : ""}
                    disabled={disabled || write.isPending || scheduledPreview === key}
                    onChange={(event) => {
                      const choice = options.get(event.currentTarget.value)
                      setProductOverrides((current) => {
                        const next = { ...current }
                        if (choice) next[item.id] = { revision: item.revision, choice }
                        else delete next[item.id]
                        return next
                      })
                      setConfirmedSharedMappings(false)
                    }}
                  >
                    <option value="">{hasSuggestions ? t("moduleRecords.chooseCatalogMatch") : t("moduleRecords.matchBySource")}</option>
                    {[...options].map(([id, choice]) => {
                      const product = choice.sku ? `${choice.name} · ${choice.sku}` : choice.name
                      return <option key={id} value={id}>
                        {choice.reason === "similar_wording" ? t("moduleRecords.similarCatalogProductWording", { product }) : product}
                      </option>
                    })}
                  </select>
                </label>
                {sourceProduct ? <p id={sourceProductId} className="whitespace-pre-wrap break-words text-muted-foreground">
                  {t("moduleRecords.sourceProduct")}{" · "}{sourceProduct}
                </p> : null}
              </div>
            )
          })}
        </div>
      ) : null}
      {duplicateReviews.length ? (
        <div className="space-y-2">
          {duplicateReviews.map(({ item, recordId, recordIds, approvalNote }) => {
            const localApproval = duplicateApprovals[item.id]
            const draft = localApproval?.revision === item.revision &&
              localApproval.approval.recordIds.join(",") === recordIds.join(",")
              ? localApproval.approval
              : undefined
            return (
              <fieldset className="space-y-2 rounded-md border p-2" key={item.id}>
                <legend className="px-1 font-medium">
                  {t("moduleRecords.possibleDuplicate", { source: item.source.label })}
                </legend>
                <ul className="flex flex-wrap gap-x-3">
                  {[recordId, ...recordIds].filter(isModuleBackfillRecordId).map((id) => (
                    <li key={id}>
                      <a className="underline underline-offset-4" href={moduleBackfillRecordHref("shop_sales", { companyId, recordId: id })}>
                        {t("moduleRecords.compareSavedSale", { id })}
                      </a>
                    </li>
                  ))}
                </ul>
                {approvalNote && !draft ? (
                  <p className="whitespace-pre-wrap break-words">{approvalNote}</p>
                ) : (
                  <label className="grid gap-1">
                    {t("moduleRecords.duplicateApprovalNote")}
                    <input
                      type="text"
                      className="w-full rounded border bg-background p-1"
                      value={draft?.note ?? ""}
                      maxLength={500}
                      disabled={disabled || write.isPending || scheduledPreview === key}
                      onChange={(event) => {
                        const note = event.currentTarget.value
                        setDuplicateApprovals((current) => ({
                          ...current,
                          [item.id]: { revision: item.revision, approval: { recordIds, note } },
                        }))
                      }}
                    />
                  </label>
                )}
              </fieldset>
            )
          })}
        </div>
      ) : null}
      {sharedMappings.length ? (
        <fieldset className="space-y-2 rounded-md border p-2">
          <legend className="px-1 font-medium">
            {t("moduleRecords.sharedCatalogMatch")}
          </legend>
          <ul className="max-h-40 list-disc space-y-1 overflow-y-auto pl-5">
            {sharedMappings.map(({ key, catalogName, sku, sourceLabels }) => (
              <li key={key} className="break-words">
                <strong>{sku ? `${catalogName} · ${sku}` : catalogName}</strong>
                {` — ${sourceLabels.join(", ")}`}
              </li>
            ))}
          </ul>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={confirmedSharedMappings}
              disabled={disabled || write.isPending}
              onChange={(event) => setConfirmedSharedMappings(event.currentTarget.checked)}
            />
            {t("moduleRecords.confirmSharedCatalogMatch")}
          </label>
        </fieldset>
      ) : null}
      {showPreview ? (
        <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5">
          {ready.map(({ itemId, periodStart, periodEnd, facts, recordId }) => (
            <li key={itemId}>
              {periodStart === periodEnd
                ? periodStart
                : `${periodStart} – ${periodEnd}`}
              {recordId && <span> · Already saved</span>}
              {operation.reviewedRecord.previewFields.map(({ key, label }) => {
                const value = facts?.[key]
                return value ? (
                  <span key={key}>
                    {" · "}
                    {label} {value}
                  </span>
                ) : null
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {write.error instanceof ImportsPausedError ? (
        <div role="alert" className="space-y-1">
          <p className="font-medium">
            {t("settings.importTask.importsPaused", {
              defaultValue: "Imports are paused for an update",
            })}
          </p>
          <p>
            {t("settings.importTask.importsPausedResume", {
              defaultValue:
                "Your saved import is kept. Try again when imports resume; rows already saved are matched, not repeated.",
            })}
          </p>
        </div>
      ) : write.isError ? (
        <p role="alert">{write.error.message}</p>
      ) : null}
      {scheduledPreview === key ? (
        <p role="status">{t("settings.importOperator.serverRunning", { defaultValue: "The import is running. Check its saved result later." })}</p>
      ) : null}
      {!taskId && write.data && write.variables === false ? (
        <p role="status">
          {saved} saved · {matched} matched existing records · {held.length}{" "}
          need attention
        </p>
      ) : null}
      {recordLinks.length ? (
        <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5">
          {recordLinks.map(({ itemId, label, href }) => (
            <li key={itemId}>
              <a className="underline underline-offset-4" href={href}>
                {label ?? t("moduleRecords.recordHistory")}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {held.length ? (
        <ul className="list-disc space-y-2 pl-5">
          {held.map((row) => (
            <li key={row.itemId}>
              {itemById.get(row.itemId)?.source.label}:{" "}
              {row.reason ?? "A saved record has different values."}
              {dispatch === "shop_sales" && row.mappingChange ? (
                <details className="mt-1 space-y-2">
                  <summary className="cursor-pointer">
                    {t("moduleRecords.compareProductMapping")}
                  </summary>
                  <HistoryFieldDiff
                    fields={shopSaleMappingDiff(row.mappingChange, t)}
                    beforeLabel={t("moduleRecords.savedProductMapping")}
                    afterLabel={t("moduleRecords.proposedProductMapping")}
                  />
                  {isModuleBackfillRecordId(row.mappingChange.recordId) ? (
                    <a
                      className="underline underline-offset-4"
                      href={moduleBackfillRecordHref("shop_sales", {
                        companyId,
                        recordId: row.mappingChange.recordId,
                      })}
                    >
                      {t("moduleRecords.recordHistory")}
                    </a>
                  ) : null}
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function productChoiceKey({ productId, variantId }: ShopSaleProductCandidate) {
  return variantId == null ? productId : `${productId}:${variantId}`
}
