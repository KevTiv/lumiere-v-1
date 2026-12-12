"use client"

import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { sourceReviewHistoryHref } from "@lumiere/query-hooks/hooks/source-review-navigation"
import { Button } from "@lumiere/ui/components/button"
import { RecordGraph, type RecordGraphEdge, type RecordGraphNode } from "./record-graph/record-graph"
import { apiFetch } from "./api-fetch"
import type { ChatImportTask } from "./chat-import-task"
import type { ShopSalesTraceRow } from "./durable-import-contract"
import { readShopSalesTrace } from "./durable-import-request"
import type { ReviewDetail } from "./import-review-model"
import { moduleBackfillRecordHref } from "./module-backfill-navigation"
import type { SavedImportRuns } from "./saved-import-operator"
import type { SavedImportScope } from "./use-saved-import-task"

type Run = SavedImportRuns["runs"][number]
type Outcome = "verified" | "held" | "conflict"
type TraceNode = RecordGraphNode & (
  | { kind: "file"; file: ChatImportTask["files"][number] }
  | { kind: "task" }
  | { kind: "review"; review: ChatImportTask["reviews"][number] }
  | { kind: "run"; run: Run }
  | { kind: "outcome"; run: Run; outcome: Outcome }
)

const rowPageSize = 25

export function SavedImportTrace({
  scope,
  task,
  progress,
  initialHeldRunId,
  onOpenSources,
  onOpenReview,
  onOpenResults,
}: {
  scope: SavedImportScope
  task: ChatImportTask
  progress?: SavedImportRuns
  initialHeldRunId?: string
  onOpenSources: () => void
  onOpenReview: (id: string, filter?: "needs_review") => void
  onOpenResults: () => void
}) {
  const { t, i18n } = useTranslation()
  const [selectedNodeId, setSelectedNodeId] = useState(initialHeldRunId ? `held:${initialHeldRunId}` : undefined)
  const detail = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (initialHeldRunId) detail.current?.focus()
  }, [initialHeldRunId])
  const runs = progress?.runs.filter((run) => run.adapter === "shop_sales") ?? []
  const taskNodeId = `task:${task.requestId}`
  const panels: TraceNode[] = [
    ...task.files.map((file): TraceNode => ({
      id: `file:${file.ordinal}`,
      title: file.fileName,
      column: 0,
      kind: "file",
      file,
    })),
    {
      id: taskNodeId,
      title: t("settings.importTrace.savedImport"),
      column: 1,
      kind: "task",
    },
    ...task.reviews.map((review): TraceNode => ({
      id: `review:${review.id}`,
      title: review.title || t("settings.importTrace.review", { id: review.id }),
      subtitle: t("settings.importTrace.reviewCounts", {
        confirmed: review.confirmed,
        pending: review.pending,
        excluded: review.excluded,
      }),
      tone: review.pending ? "warning" : "neutral",
      column: 2,
      kind: "review",
      review,
    })),
    ...runs.flatMap((run): TraceNode[] => {
      const created = Date.parse(run.createdAt ?? "")
      const date = Number.isFinite(created)
        ? new Intl.DateTimeFormat(formattingLocale(i18n.language), { dateStyle: "medium", timeStyle: "short" }).format(created)
        : null
      const status = t(`settings.importTrace.runStatus.${run.status}`)
      const outcomes: TraceNode[] = []
      const addOutcome = (outcome: Outcome, title: string, tone: RecordGraphNode["tone"]) => {
        outcomes.push({ id: `${outcome}:${run.id}`, title, subtitle: date ?? undefined, column: 4, tone, kind: "outcome", outcome, run })
      }
      if (run.verifiedRowCount > 0) {
        addOutcome("verified", t("settings.importTrace.verified", { count: run.verifiedRowCount }), "positive")
      }
      if (run.heldRows > 0) {
        addOutcome("held", t("settings.importTrace.held", { count: run.heldRows }), "warning")
      }
      if (run.failedRows > 0) {
        addOutcome("conflict", t("settings.importTrace.conflicts", { count: run.failedRows }), "danger")
      }
      return [{
        id: `run:${run.id}`,
        title: t("settings.importTrace.shopSalesRun"),
        subtitle: date ? `${status} · ${date}` : status,
        column: 3,
        kind: "run",
        run,
      }, ...outcomes]
    }),
  ]
  const selected = selectedNodeId
    ? panels.find((node) => node.id === selectedNodeId)
    : panels.find((node) => node.kind === "run") ?? panels.find((node) => node.kind === "review") ?? panels[0]
  const selectedRun = selected?.kind === "run" || selected?.kind === "outcome" ? selected.run : undefined
  const selectedReview = selected?.kind === "review" ? selected.review : undefined
  const trace = useQuery({
    queryKey: [
      "shop-sales-trace", scope.identity, scope.organizationId, scope.companyId, task.requestId,
      selectedRun?.id, selectedRun?.status, selectedRun?.verifiedRowCount, selectedRun?.heldRows, selectedRun?.failedRows,
    ],
    enabled: !!selectedRun,
    queryFn: ({ signal }) => {
      if (!selectedRun) throw new Error("Select an import run.")
      return readShopSalesTrace(task.requestId, selectedRun.id, scope.companyId, signal)
    },
    retry: false,
  })
  const review = useQuery({
    queryKey: [
      "import-trace-review", scope.identity, scope.organizationId, scope.companyId, task.requestId, selectedReview?.id,
    ],
    enabled: !!selectedReview,
    queryFn: async ({ signal }): Promise<ReviewDetail> => {
      if (!selectedReview) throw new Error("Select a source review.")
      const response = await apiFetch(
        `/api/import-reviews/${encodeURIComponent(selectedReview.id)}?companyId=${scope.companyId}`,
        { cache: "no-store", signal },
      )
      if (!response.ok) throw new Error("The source review is unavailable.")
      const result: ReviewDetail = await response.json()
      if (result.id !== selectedReview.id || !Array.isArray(result.items)) {
        throw new Error("The source review does not match this group.")
      }
      return result
    },
    retry: false,
  })
  const verifiedReviewIds = new Set(task.reviews.map(({ id }) => id))
  const rows = trace.isSuccess ? trace.data.filter(({ batchId }) => verifiedReviewIds.has(batchId)) : []
  const runSourceIds = new Set(rows.map(({ batchId }) => batchId))
  const worksheets = new Map<string, { confirmed: number; pending: number; excluded: number }>()
  const selectedReviewFiles = new Set<string>()
  if (review.isSuccess) {
    for (const item of review.data.items) {
      const file = item?.source?.source
      if (!file?.file || !file.sha256) continue
      if (file.sheet) {
        const counts = worksheets.get(file.sheet) ?? { confirmed: 0, pending: 0, excluded: 0 }
        counts.confirmed += Number(item.state === "confirmed")
        counts.pending += Number(item.state === "needs_review")
        counts.excluded += Number(item.state === "excluded")
        worksheets.set(file.sheet, counts)
      }
      selectedReviewFiles.add(JSON.stringify([file.file, file.sha256]))
    }
  }
  const edges: RecordGraphEdge[] = panels.flatMap((node): RecordGraphEdge[] => {
    const edge = (source: string, target: string): RecordGraphEdge => ({
      id: `${source}:${target}`,
      source,
      target,
    })
    switch (node.kind) {
      case "file":
        return [
          edge(node.id, taskNodeId),
          ...(selected?.kind === "review" && selectedReviewFiles.has(JSON.stringify([node.file.fileName, node.file.sha256]))
            ? [edge(node.id, selected.id)] : []),
        ]
      case "review":
        return [edge(taskNodeId, node.id)]
      case "run":
        return [
          edge(taskNodeId, node.id),
          ...(node.run.id === selectedRun?.id ? [...runSourceIds].map((id) => edge(`review:${id}`, node.id)) : []),
        ]
      case "outcome":
        return [edge(`run:${node.run.id}`, node.id)]
      case "task":
        return []
    }
  })

  const selectedRows = selected?.kind === "outcome"
    ? rows.filter((row) => (row.recordId ? "verified" : row.status) === selected.outcome)
    : rows
  return (
    <section className="space-y-(--section-gap)" data-testid="saved-import-trace">
      <RecordGraph
        nodes={panels}
        edges={edges}
        ariaLabel={t("settings.importTrace.title")}
        selectedNodeId={selected?.id}
        onSelectNode={setSelectedNodeId}
      />
      {selected && <section aria-label={selected.title} className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
        <h3 className="break-words font-semibold">{selected.title}</h3>
        {selected.subtitle && <p className="text-muted-foreground">{selected.subtitle}</p>}
        {(selected.kind === "task" || selected.kind === "file") && (
          <>
            {selected.kind === "file" && (
              <>
                <p className="break-all">{t("settings.importTrace.fileFingerprint", { fingerprint: selected.file.sha256 })}</p>
                {task.managedDocument && task.files.length === 1 && (
                  <p>{t("settings.importOperator.sourceVersion", { id: task.managedDocument.versionId })}</p>
                )}
              </>
            )}
            <Button size="sm" variant="outline" type="button" onClick={onOpenSources}>
              {t("settings.importTask.progressOpenSources")}
            </Button>
          </>
        )}
        {selected.kind === "review" && (
          <>
            {review.isPending && <p role="status">{t("common.loading")}</p>}
            {review.isError && <p role="status">{t("settings.importWorkflow.reviewUnavailable")}</p>}
            {worksheets.size > 0 && (
              <ul className="space-y-2" aria-label={t("settings.importTrace.worksheets")}>
                {[...worksheets].map(([sheet, counts]) => (
                  <li key={sheet} className="rounded border px-2 py-1">
                    <span className="block font-medium">{sheet}</span>
                    <span className="text-muted-foreground">{t("settings.importTrace.reviewCounts", counts)}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" type="button" onClick={() => onOpenReview(selected.review.id)}>
                {t("settings.importTask.progressOpenDecisions")}
              </Button>
              {selected.review.pending > 0 && (
                <Button size="sm" variant="outline" type="button" onClick={() => onOpenReview(selected.review.id, "needs_review")}>
                  {t("settings.importWorkflow.openPendingSource", { title: selected.title, rows: selected.review.pending })}
                </Button>
              )}
            </div>
          </>
        )}
        {selectedRun && (
          <div ref={detail} tabIndex={-1} className="space-y-3" role="group" aria-label={selected.title}>
            {trace.isPending && <p role="status">{t("common.loading")}</p>}
            {trace.isError && (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert">{t("settings.importWorkflow.receiptRowsUnavailable")}</p>
                <Button size="sm" variant="outline" type="button" onClick={() => void trace.refetch()}>
                  {t("common.retry")}
                </Button>
              </div>
            )}
            {trace.isSuccess && selectedRows.length > 0 && (
              <TraceReceiptRows key={selected?.id} rows={selectedRows} companyId={scope.companyId} />
            )}
            {trace.isSuccess && selectedRows.length === 0 && (
              <p className="text-muted-foreground">{t("settings.importTrace.noReceiptRows")}</p>
            )}
            <Button size="sm" variant="outline" type="button" onClick={onOpenResults}>
              {t("settings.importOperator.openResults")}
            </Button>
          </div>
        )}
      </section>}
      {selectedNodeId && !selected && <p role="status">{t("settings.importWorkflow.receiptRowsUnavailable")}</p>}
    </section>
  )
}

function TraceReceiptRows({ rows, companyId }: { rows: ShopSalesTraceRow[]; companyId: number }) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(rowPageSize)
  return (
    <>
      <ul className="divide-y" aria-label={t("settings.importWorkflow.receiptRows")}>
        {rows.slice(0, visible).map((row) => (
          <li key={row.itemId} className="space-y-1 py-2">
            <p className="font-medium">
              {t("settings.importTrace.pinnedRow", { id: row.itemId, revision: row.revision })}
              {" · "}{t(`settings.importTrace.outcome.${row.status}`)}
            </p>
            {row.reason && <p>{row.reason}</p>}
            <div className="flex flex-wrap gap-3">
              <a className="underline underline-offset-4" href={sourceReviewHistoryHref(String(companyId), row)}>
                {t("settings.importWorkflow.receiptOpenSource")}
              </a>
              {row.recordId && (
                <a className="underline underline-offset-4" href={moduleBackfillRecordHref("shop_sales", { companyId, recordId: row.recordId })}>
                  {t("settings.importWorkflow.receiptOpenRecord", { id: row.recordId })}
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
      {rows.length > visible && (
        <Button size="sm" variant="outline" type="button" onClick={() => setVisible((count) => count + rowPageSize)}>
          {t("settings.importWorkflow.receiptMoreRows")}
        </Button>
      )}
    </>
  )
}
