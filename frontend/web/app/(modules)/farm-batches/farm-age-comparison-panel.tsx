"use client"

import { useState } from "react"
import { useQueries } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@lumiere/ui/components/table"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import Link from "next/link"
import {
  farmApiPath,
  farmDateLabel,
  farmRecordId,
  farmRequest,
  type FarmBatch,
  type FarmBatchDetail,
  type FarmMetric,
} from "./farm-batch-model"
import { farmAgeCutoff, farmAgeObservation } from "./farm-age-comparison"
import { farmSnapshotHref } from "./farm-pagination"
import { FarmSelect } from "./farm-forms"

interface ComparisonProps {
  batches: readonly FarmBatch[]
  today: string
  locale: string
  companyId: string
  scopeKey: string
  detailHref: (id: string) => string
}

const ages = [7, 14, 21, 28] as const
const linkClass = "font-medium text-primary underline-offset-4 hover:underline"

export function FarmAgeComparison({
  batches,
  today,
  locale,
  companyId,
  scopeKey,
  detailHref,
}: ComparisonProps) {
  const { t } = useTranslation()
  const [first, setFirst] = useState("")
  const [second, setSecond] = useState("")
  const [age, setAge] = useState<number>()
  const choices = batches.filter((batch) => farmRecordId(batch.id) && batch.species?.trim())
  const species = (batch: FarmBatch) => (batch.species ?? "").trim().toLowerCase()
  const counts = new Map<string, number>()
  for (const batch of choices) counts.set(species(batch), (counts.get(species(batch)) ?? 0) + 1)
  const candidates = choices.filter((batch) => counts.get(species(batch))! > 1)
  const left = candidates.find(({ id }) => id === first) ?? candidates[0]
  const others = left
    ? choices.filter((other) => other.id !== left.id && species(left) === species(other))
    : []
  const right = others.find(({ id }) => id === second) ?? others[0]
  const pair = left && right ? [left, right] : []
  const reached = ages.filter(
    (days) => pair.length === 2 && pair.every(({ startDate }) => farmAgeCutoff(startDate, days, today)),
  )
  const days = age != null && reached.some((value) => age === value) ? age : reached.at(-1)
  const queries = useQueries({
    queries:
      days == null
        ? []
        : pair.map((batch) => {
            const asOf = farmAgeCutoff(batch.startDate, days, today)!
            return {
              queryKey: ["farm-batch", scopeKey, batch.id, asOf],
              queryFn: ({ signal }: { signal: AbortSignal }) =>
                farmRequest<FarmBatchDetail>(farmApiPath(companyId, `/${batch.id}`, { asOf }), { signal }),
              retry: false,
              refetchOnMount: "always" as const,
              select: (detail: FarmBatchDetail) => farmAgeObservation(batch, detail, asOf),
            }
          }),
  })
  const title = t("operationalWorkspaces.p1.compareAge", { defaultValue: "Compare batches by age" })
  const options = (rows: FarmBatch[]) =>
    rows.map((row) => [row.id, `${row.reference} · ${farmDateLabel(row.startDate, locale)}`] as const)
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 })
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 })
  const measured = (metric: FarmMetric<number>, format = number) =>
    metric.status === "available" ? format.format(metric.value) : "—"
  const points = queries.flatMap(({ data }) => (data ? [data] : []))
  const loading = queries.some((query) => query.isPending || query.isFetching)
  const columns = points.map(({ sample, recordedFeedKg, metrics, cutoff }, index) => {
    const id = pair[index]!.id
    const cost = metrics.costPerSellableKg
    const cells = [
      sample ? (
        <Link className={linkClass} href={farmSnapshotHref(detailHref(id), cutoff, "history", sample.id)}>
          {number.format(sample.meanKg)} kg ·{" "}
          {t("farmBatches.animals", { countLabel: number.format(sample.count) })}
        </Link>
      ) : (
        <Link
          className={linkClass}
          prefetch={false}
          href={farmSnapshotHref(detailHref(id), cutoff, "history")}
        >
          {t("operationalWorkspaces.p1.reviewWeights", { defaultValue: "Check weigh-ins" })}
        </Link>
      ),
      recordedFeedKg == null ? "—" : `${number.format(recordedFeedKg)} kg`,
      measured(metrics.mortalityRate, percent),
      measured(metrics.feedConversionRatio),
      measured(metrics.processingYield, percent),
      cost.status === "available"
        ? `${number.format(cost.value.amountMinorPerKg / 10 ** cost.value.minorUnitDigits)} ${cost.value.currency}`
        : "—",
    ]
    return { id, cells }
  })
  const headers = [
    t("operationalWorkspaces.p1.weighInMean", { defaultValue: "Mean weight on selected day" }),
    t("operationalWorkspaces.p1.loggedFeed", { defaultValue: "Recorded feed through this age" }),
    t("farmBatches.mortalityRate"),
    t("farmBatches.feedConversionRatio"),
    t("farmBatches.processingYield"),
    t("farmBatches.costPerSellableKilogram"),
  ]
  return (
    <section className={`${workspaceStyles.surface} min-w-0 space-y-3 p-(--panel-padding)`} aria-label={title}>
      <h2 className={workspaceStyles.sectionTitle}>{title}</h2>
      {!left || !right ? (
        <p className={workspaceStyles.sectionDescription}>
          {t("operationalWorkspaces.p1.sameSpecies", {
            defaultValue: "Choose a page with two batches of the same species.",
          })}
        </p>
      ) : (
        <>
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))]">
            <FarmSelect
              label={t("farmBatches.batchReference")}
              name="batch"
              value={left.id}
              options={options(candidates)}
              onChange={setFirst}
            />
            <FarmSelect
              label={t("operationalWorkspaces.p1.compareWith", { defaultValue: "Compare with" })}
              name="peer"
              value={right.id}
              options={options(others)}
              onChange={setSecond}
            />
          </div>
          <div className={workspaceStyles.actions}>
            {ages.map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={value === days ? "default" : "outline"}
                aria-pressed={value === days}
                disabled={!reached.includes(value)}
                onClick={() => setAge(value)}
              >
                {t("operationalWorkspaces.p1.day", { defaultValue: "Day {{age}}", age: value })}
              </Button>
            ))}
          </div>
          {days == null ? (
            <p role="status" className={workspaceStyles.sectionDescription}>
              {t("operationalWorkspaces.p1.tooYoung", {
                defaultValue: "Both batches must be at least seven days old.",
              })}
            </p>
          ) : loading ? (
            <p role="status">{t("farmBatches.loadingFarmBatches")}</p>
          ) : points.length !== 2 || queries.some((query) => !query.isSuccess) ? (
            <p role="status">{t("farmBatches.metricsAreUnavailableForThisBatch")}</p>
          ) : (
            <>
              <Table viewportLabel={title}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("farmBatches.metrics")}</TableHead>
                    {points.map(({ cutoff }, index) => (
                      <TableHead className="text-right" key={pair[index]!.id}>
                        <Link
                          className={linkClass}
                          href={farmSnapshotHref(detailHref(pair[index]!.id), cutoff, "metrics")}
                        >
                          {pair[index]!.reference} · {farmDateLabel(cutoff, locale)}
                        </Link>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {headers.map((header, row) => (
                    <TableRow key={header}>
                      <TableCell className="whitespace-normal">{header}</TableCell>
                      {columns.map(({ id, cells }) => (
                        <TableCell key={id} className="text-right tabular-nums">
                          {cells[row]}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className={workspaceStyles.sectionDescription}>
                {t("operationalWorkspaces.p1.compareBasis", {
                  defaultValue:
                    "Age starts at zero on the start date. Feed totals include recorded entries only. Open a batch for its sources. A dash means evidence is unavailable or ambiguous.",
                })}
              </p>
            </>
          )}
        </>
      )}
    </section>
  )
}
