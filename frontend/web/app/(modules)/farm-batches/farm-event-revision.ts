import type { HistoryDiffValue, HistoryFieldDiffRow } from "@lumiere/ui/entity-views/history-field-diff"
import { farmDateLabel, farmMeasurementFormatter, farmRecordId, type FarmEvent, type FarmTranslation } from "./farm-batch-model"

/** The API returns newest first. Each kind defines its own units, so a change
 * of kind must stay in the timeline without comparing unrelated measurements. */
export function farmRevisionFields(
  previous: FarmEvent | undefined,
  current: FarmEvent,
  locale: string,
  t: FarmTranslation,
): HistoryFieldDiffRow[] {
  if (
    !previous || !farmRecordId(current.id) || previous.id !== current.id || previous.kind !== current.kind ||
    !Number.isSafeInteger(previous.revision) || previous.revision < 1 || current.revision !== previous.revision + 1
  ) return []

  const fields: HistoryFieldDiffRow[] = []
  const format = farmMeasurementFormatter(locale)
  type Measurement = string | number | null | undefined
  const value = (raw: Measurement): HistoryDiffValue => {
    if (typeof raw === "string") return { kind: "value", value: raw }
    return raw != null && Number.isFinite(raw) ? { kind: "value", value: format(raw) } : { kind: "unavailable" }
  }
  function compare(id: string, label: string, before: Measurement, after: Measurement) {
    if (before === after || (before == null && after == null)) return
    fields.push({ id, label, before: value(before), after: value(after) })
  }

  function compareDate(id: string, label: string, before: string, after: string) {
    if (before !== after) compare(id, label, farmDateLabel(before, locale), farmDateLabel(after, locale))
  }

  compareDate("businessDate", t("farmBatches.businessDate"), previous.businessDate, current.businessDate)
  if ("count" in previous && "count" in current) {
    compare("count", t("farmBatches.animalCount"), previous.count, current.count)
  }
  if (previous.kind === "processing" && current.kind === "processing") {
    compare("liveWeightKg", t("farmBatches.liveInputWeightKg"), previous.liveWeightKg, current.liveWeightKg)
    compare("sellableWeightKg", t("farmBatches.sellableOutputWeightKg"), previous.sellableWeightKg, current.sellableWeightKg)
  } else if (previous.kind === "weighIn" && current.kind === "weighIn") {
    compare("sampleCount", t("farmBatches.animalsWeighed"), previous.sampleCount, current.sampleCount)
    compare("totalWeightKg", t("farmBatches.totalSampledWeightKg"), previous.totalWeightKg, current.totalWeightKg)
  } else if (previous.kind === "feedUsage" && current.kind === "feedUsage") {
    compare("feedProduct", t("farmBatches.feedProduct"), previous.feedProduct, current.feedProduct)
    compare("quantityKg", t("farmBatches.feedConsumedKg"), previous.quantityKg, current.quantityKg)
  } else if (previous.kind === "feedCoverage" && current.kind === "feedCoverage") {
    compareDate("fromExclusive", t("farmBatches.completeAfterExclusive"), previous.fromExclusive, current.fromExclusive)
  }
  return fields
}
