import type { ReviewField, ReviewRow } from "./import-review-model"
import {
  buildBulkConfirmationPreview,
  buildBulkReviewPreview,
  confirmedReviewFields,
  observationField,
  reviewValueError,
} from "./import-review-uncertainty"

export type ObservationGroup = {
  key: string
  field: ReviewField
  confidence: "recorded" | "proposed" | "missing"
  value: string | null
  context: string[]
  items: ReviewRow[]
}

function usable(value: string) {
  return (
    !!value.trim() &&
    !/^(?:[=+@-]|(?:unknown|n\/a|null|none|\?+)$)/i.test(value.trim())
  )
}

function sourceCoordinate(item: ReviewRow) {
  const { sha256, sheet, rowBasis, row } = item.source.source
  return JSON.stringify([sha256, sheet, rowBasis ?? "source_line", row])
}

/** Group only the currently selected observations. Repetition never raises confidence. */
export function observationGroups(
  items: ReviewRow[],
  selectedIds: Set<string>,
  fieldKey?: string,
): ObservationGroup[] {
  const groups = new Map<string, ObservationGroup>()
  const selected = items.filter((item) => selectedIds.has(item.id))
  if (
    selected.length !== selectedIds.size ||
    selected.length > 1000 ||
    new Set(selected.map((item) => item.id)).size !== selected.length
  )
    return []

  // A repeated source coordinate is ambiguous, even if only one copy is selected.
  const occurrences = new Map<string, number>()
  for (const item of items) {
    const coordinate = sourceCoordinate(item)
    occurrences.set(coordinate, (occurrences.get(coordinate) ?? 0) + 1)
  }

  for (const item of selected) {
    if (
      item.state !== "needs_review" ||
      occurrences.get(sourceCoordinate(item)) !== 1
    )
      continue
    const { source, fields, proposed, issue, businessDate } = item.source
    const { values } = item
    const confirmed = new Set(confirmedReviewFields(item))
    for (const field of fields) {
      const { key, sourceValue } = field
      const fact = observationField(key)
      if (
        !fact ||
        (fieldKey && key !== fieldKey) ||
        confirmed.has(key) ||
        (field.kind !== "text" && field.kind !== "choice")
      )
        continue

      // Leave manual edits and disagreements between source and proposal alone.
      const value = values[key] ?? null
      if (
        value !== (proposed[key] ?? null) ||
        (sourceValue?.trim() && value !== sourceValue) ||
        (value !== null &&
          (!usable(value) || reviewValueError(field, value))) ||
        (value === null && fact === "classification")
      )
        continue

      const confidence =
        value === null
          ? "missing"
          : sourceValue === value
            ? "recorded"
            : "proposed"
      const product =
        values.product_label ?? values.product ?? values.product_scope
      // An unknown unit requires a common product. A report heading alone cannot supply it.
      if (fact === "unit" && !usable(product ?? "")) continue

      const context = [
        values.shop,
        values.business_location,
        values.location,
        values.observation_kind,
        values.category,
        fact === "unit" ? product : null,
      ]
      // Unclassified free text is too broad to group as a single type.
      const genericNote =
        fact === "classification" &&
        (values.observation_kind === "note" ||
          (values.observation_kind === "expense" && !values.category))
      const scope = JSON.stringify([
        source.file,
        source.sha256,
        source.sheet,
        source.rowBasis,
        issue,
        field,
        value,
        confidence,
        context,
        genericNote
          ? fields
              .filter(
                (f) =>
                  f.key.startsWith("source_text_") || f.key === "source_cells",
              )
              .map((f) => f.sourceValue)
          : null,
        genericNote ? item.source.label : null,
        fact === "location" && !value
          ? [values.report_row, businessDate]
          : null,
      ])
      const group = groups.get(scope) ?? {
        key: scope,
        field,
        confidence,
        value,
        context: context.filter(
          (part): part is string => !!part && part !== value,
        ),
        items: [],
      }
      group.items.push(item)
      groups.set(scope, group)
    }
  }
  return [...groups.values()]
    .filter((group) => group.items.length > 1)
    .sort(
      (a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key),
    )
}

export function previewObservationGroup(
  group: ObservationGroup,
  reason: string,
  enteredValue: string,
) {
  const selectedIds = new Set(group.items.map((item) => item.id))
  if (group.confidence === "missing") {
    if (!usable(enteredValue))
      throw new Error("Provide a known value for this group.")
    return {
      kind: "shared_value" as const,
      data: buildBulkReviewPreview({
        items: group.items,
        selectedIds,
        reason,
        fieldKey: group.field.key,
        value: enteredValue,
        confirm: true,
        replaceConfirmed: false,
      }),
    }
  }
  return {
    kind: "confirmation" as const,
    data: buildBulkConfirmationPreview({
      items: group.items,
      selectedIds,
      reason,
      fieldKeys: [group.field.key],
      mode: "confirm_fields",
    }),
  }
}
