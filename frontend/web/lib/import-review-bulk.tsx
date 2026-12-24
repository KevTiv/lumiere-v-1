"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { reviewDecisionDiff, reviewSourceLabel } from "./import-review-decision-diff"
import { observationLabels, ReviewGroupPicker } from "./import-review-group-picker"
import {
  observationGroups,
  previewObservationGroup,
  type ObservationGroup,
} from "./import-review-groups"
import type { ReviewRow } from "./import-review-model"
import {
  buildBulkConfirmationPreview,
  buildBulkReviewPreview,
  confirmedReviewFields,
  type BulkConfirmationMode,
  type BulkConfirmationPreview,
  type BulkReviewPreview,
  type ReviewDecision,
} from "./import-review-uncertainty"
import { ReviewRequestError, ReviewValueInput } from "./import-review-editor"
import type { ProductReviewReferences } from "./import-review-product-references"

type BatchAction = "shared_value" | "grouped" | BulkConfirmationMode

type BatchPreview =
  | { kind: "shared_value"; data: BulkReviewPreview }
  | { kind: "confirmation"; data: BulkConfirmationPreview }

export function ImportReviewBulk({
  items,
  selectedIds,
  initialField,
  sourceObservations = false,
  product,
  organizationId,
  references,
  onSave,
  onClear,
  onLockChange,
}: {
  items: ReviewRow[]
  selectedIds: Set<string>
  initialField?: string
  sourceObservations?: boolean
  product: boolean
  organizationId: number
  references?: ProductReviewReferences
  onSave: (decisions: ReviewDecision[], requestKey: string) => Promise<void>
  onClear: () => void
  onLockChange: (locked: boolean) => void
}) {
  const { t, i18n } = useTranslation()
  const label = observationLabels(i18n?.language)
  const groups = useMemo(
    () => sourceObservations ? observationGroups(items, selectedIds, initialField) : [],
    [items, selectedIds, initialField, sourceObservations],
  )
  const [picked, setPicked] = useState<ObservationGroup>()
  // A changed selection or refreshed batch requires choosing the group again.
  const selectedGroup = picked && groups.includes(picked) ? picked : undefined
  const [groupValue, setGroupValue] = useState("")
  const fields = [
    ...new Map(
      items
        .filter((item) => selectedIds.has(item.id))
        .flatMap((item) => item.source.fields)
        .map((field) => [field.key, field]),
    ).values(),
  ]
  const [action, setAction] = useState<BatchAction>("shared_value")
  const [fieldKey, setFieldKey] = useState(initialField ?? fields[0]?.key ?? "")
  const [fieldKeys, setFieldKeys] = useState<string[]>(
    initialField ? [initialField] : [],
  )
  const field = fields.find((field) => field.key === fieldKey)
  const [value, setValue] = useState("")
  const [reason, setReason] = useState("")
  const [confirm, setConfirm] = useState(true)
  const [replaceConfirmed, setReplaceConfirmed] = useState(false)
  const [preview, setPreview] = useState<BatchPreview | null>(null)
  const [heldIds, setHeldIds] = useState<Set<string>>(() => new Set())
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    onLockChange(busy || uncertain || preview !== null)
    return () => onLockChange(false)
  }, [busy, uncertain, preview, onLockChange])
  const [error, setError] = useState<string | null>(null)
  const pending = useRef<{
    decisions: ReviewDecision[]
    requestKey: string
  } | null>(null)
  const decisions =
    preview?.data.decisions.filter((decision) => !heldIds.has(decision.itemId)) ?? []
  const rows = preview?.data.rows.filter((row) => !heldIds.has(row.item.id)) ?? []
  const skipped = preview
    ? [
        ...preview.data.skipped,
        ...preview.data.rows
          .filter((row) => heldIds.has(row.item.id))
          .map((row) => ({
            item: row.item,
            reason: t("settings.importReview.grouped.rowException"),
          })),
      ]
    : []
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / 50) - 1))
  const sharedPage =
    preview?.kind === "shared_value"
      ? preview.data.rows
          .filter((row) => !heldIds.has(row.item.id))
          .slice(currentPage * 50, currentPage * 50 + 50)
      : []
  const confirmationPage =
    preview?.kind === "confirmation"
      ? preview.data.rows
          .filter((row) => !heldIds.has(row.item.id))
          .slice(currentPage * 50, currentPage * 50 + 50)
      : []
  const prepare = () => {
    setError(null)
    try {
      if (action === "grouped") {
        if (!selectedGroup) return
        const batch = previewObservationGroup(selectedGroup, reason, groupValue)
        const included = new Set(selectedGroup.items.map((row) => row.id))
        for (const item of items) {
          if (selectedIds.has(item.id) && !included.has(item.id))
            batch.data.skipped.push({ item, reason: label("outside") })
        }
        setPreview(batch)
      } else if (action === "shared_value") {
        setPreview({
          kind: "shared_value",
          data: buildBulkReviewPreview({
            items,
            selectedIds,
            fieldKey,
            value,
            reason,
            confirm,
            replaceConfirmed,
          }),
        })
      } else {
        setPreview({
          kind: "confirmation",
          data: buildBulkConfirmationPreview({
            items,
            selectedIds,
            mode: action,
            fieldKeys,
            reason,
          }),
        })
      }
      setHeldIds(new Set())
      setSaved(false)
      setPage(0)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }
  const save = async () => {
    if (!preview || !decisions.length || saved) return
    pending.current ??= {
      decisions,
      requestKey: crypto.randomUUID(),
    }
    setBusy(true)
    setError(null)
    try {
      await onSave(pending.current.decisions, pending.current.requestKey)
      pending.current = null
      setUncertain(false)
      if (preview.kind === "shared_value") {
        setPreview(null)
        onClear()
      } else {
        setSaved(true)
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      const unknown =
        !(failure instanceof ReviewRequestError) || !failure.definitive
      setUncertain(unknown)
      if (!unknown) {
        pending.current = null
        setPreview(null)
      }
    } finally {
      setBusy(false)
    }
  }
  const holdRow = (id: string) =>
    setHeldIds((current) => new Set(current).add(id))
  const decisionsByItem = new Map(decisions.map((decision) => [decision.itemId, decision]))
  const diffForItem = (item: ReviewRow) =>
    reviewDecisionDiff(
      { ...item, confirmedFields: confirmedReviewFields(item) },
      decisionsByItem.get(item.id)!,
      item.source.fields,
      t,
    )
  const afterLabel = t(saved ? "recordChanges.afterThisSave" : "settings.importReview.grouped.proposedAfter")
  return (
    <section
      aria-label={t("settings.importReview.grouped.bulk")}
      className="flex min-w-0 flex-col gap-3 rounded-(--panel-radius) border p-(--panel-padding)"
    >
      <h4 className="font-semibold">
        {t("settings.importReview.grouped.bulkSelected", {
          count: selectedIds.size,
        })}
      </h4>
      {!preview ? (
        <>
          <FieldGroup>
            <Field>
              <FieldLabel>{t("settings.importReview.grouped.batchAction")}</FieldLabel>
              <ToggleGroup
                aria-label={t("settings.importReview.grouped.batchAction")}
                value={[action]}
                onValueChange={(next) => {
                  const candidate = next[0]
                  if (
                    candidate === "grouped" ||
                    candidate === "shared_value" ||
                    candidate === "complete_rows" ||
                    candidate === "confirm_fields"
                  ) {
                    setAction(candidate)
                    setError(null)
                  }
                }}
                variant="outline"
                className="w-full flex-wrap"
              >
                <ToggleGroupItem value="shared_value">
                  {t("settings.importReview.grouped.sharedValue")}
                </ToggleGroupItem>
                <ToggleGroupItem value="complete_rows">
                  {t("settings.importReview.grouped.confirmExisting")}
                </ToggleGroupItem>
                <ToggleGroupItem value="confirm_fields">
                  {t("settings.importReview.grouped.confirmSelected")}
                </ToggleGroupItem>
                {groups.length > 0 || action === "grouped" ? (
                  <ToggleGroupItem value="grouped">
                    {label("title")} ({groups.length})
                  </ToggleGroupItem>
                ) : null}
              </ToggleGroup>
              <FieldDescription>
                {action === "grouped" ? label("hint") : t(
                  action === "shared_value"
                    ? "settings.importReview.grouped.sharedValueHint"
                    : action === "complete_rows"
                      ? "settings.importReview.grouped.confirmExistingHint"
                      : "settings.importReview.grouped.confirmSelectedHint",
                )}
              </FieldDescription>
            </Field>
            {action === "grouped" ? (
              <>
                <ReviewGroupPicker
                  groups={groups}
                  selected={selectedGroup}
                  onSelect={(next) => {
                    setPicked(next)
                    setGroupValue("")
                    setReason("")
                    setError(null)
                  }}
                />
                {selectedGroup?.confidence === "missing" ? (
                  <Field>
                    <FieldLabel>{label("missing")}</FieldLabel>
                    <ReviewValueInput
                      field={selectedGroup.field}
                      label={label("missing")}
                      value={groupValue}
                      onChange={setGroupValue}
                      disabled={false}
                      product={false}
                      organizationId={organizationId}
                    />
                  </Field>
                ) : null}
              </>
            ) : action === "shared_value" ? (
              <>
                <Field>
                  <FieldLabel>{t("settings.importReview.grouped.field")}</FieldLabel>
                  <Select
                    value={field?.key ?? ""}
                    onValueChange={(key) => {
                      setFieldKey(key)
                      setValue("")
                    }}
                  >
                    <SelectTrigger
                      aria-label={t("settings.importReview.grouped.bulkField")}
                    >
                      <SelectValue placeholder={t("settings.importReview.grouped.chooseField")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {fields.map((field) => (
                          <SelectItem key={field.key} value={field.key}>
                            {field.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>{t("settings.importReview.grouped.newValue")}</FieldLabel>
                  {field ? (
                    <ReviewValueInput
                      field={field}
                      label={t("settings.importReview.grouped.newValue")}
                      value={value}
                      onChange={setValue}
                      disabled={false}
                      product={product}
                      organizationId={organizationId}
                      references={references}
                    />
                  ) : null}
                </Field>
                <Field orientation="horizontal">
                  <Checkbox
                    id="bulk-confirm-shared-field"
                    checked={confirm}
                    onCheckedChange={setConfirm}
                  />
                  <FieldLabel htmlFor="bulk-confirm-shared-field">
                    {t("settings.importReview.grouped.confirmOnlyField")}
                  </FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <Checkbox
                    id="bulk-replace-confirmed"
                    checked={replaceConfirmed}
                    onCheckedChange={setReplaceConfirmed}
                  />
                  <FieldLabel htmlFor="bulk-replace-confirmed">
                    {t("settings.importReview.grouped.replaceConfirmed")}
                  </FieldLabel>
                </Field>
              </>
            ) : action === "confirm_fields" ? (
              <FieldSet>
                <FieldLegend variant="label">
                  {t("settings.importReview.grouped.fieldsToConfirm")}
                </FieldLegend>
                <FieldGroup>
                  {fields.map((field) => (
                    <Field key={field.key} orientation="horizontal">
                      <Checkbox
                        id={`bulk-existing-${field.key}`}
                        aria-label={t(
                          "settings.importReview.grouped.confirmExistingField",
                          { field: field.label },
                        )}
                        checked={fieldKeys.includes(field.key)}
                        onCheckedChange={(checked) =>
                          setFieldKeys((current) =>
                            checked
                              ? [...current.filter((key) => key !== field.key), field.key]
                              : current.filter((key) => key !== field.key),
                          )
                        }
                      />
                      <FieldLabel htmlFor={`bulk-existing-${field.key}`}>{field.label}</FieldLabel>
                    </Field>
                  ))}
                </FieldGroup>
              </FieldSet>
            ) : null}
            <Field>
              <FieldLabel htmlFor="bulk-review-reason">{t("settings.importReview.reason")}</FieldLabel>
              <Input
                id="bulk-review-reason"
                aria-label={t("settings.importReview.grouped.bulkReason")}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
          </FieldGroup>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={prepare}
              disabled={
                (action === "shared_value" && !field) ||
                (action === "confirm_fields" && !fieldKeys.length) ||
                (action === "grouped" &&
                  (!selectedGroup || (selectedGroup.confidence === "missing" && !groupValue.trim())))
              }
            >
              {t("settings.importReview.grouped.previewBulk")}
            </Button>
            <Button variant="ghost" onClick={onClear}>
              {t("settings.importReview.grouped.clearSelection")}
            </Button>
          </div>
        </>
      ) : (
        <>
          {!saved ? (
            <p role="status">
              {t("settings.importReview.grouped.previewCount", {
                count: decisions.length,
                skipped: skipped.length,
              })}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {t(preview.kind === "shared_value"
              ? "settings.importReview.grouped.previewBoundary"
              : "settings.importReview.grouped.confirmationBoundary")}
          </p>
          {decisions[0]?.reason && (
            <p className="whitespace-pre-wrap break-words text-sm">
              <span className="font-medium">{t("settings.importReview.reason")}</span>{" · "}{decisions[0].reason}
            </p>
          )}
          {saved ? (
            <Alert role="status">
              <AlertDescription>
                {t("settings.importReview.grouped.savedReviews", { count: decisions.length })}
              </AlertDescription>
            </Alert>
          ) : null}
          {preview.kind === "shared_value" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("settings.importReview.source")}</TableHead>
                  <TableHead>{t("settings.importReview.item")}</TableHead>
                  <TableHead>{t("recordChanges.title")}</TableHead>
                  <TableHead>{t("settings.importReview.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sharedPage.map((row) => (
                  <TableRow key={row.item.id}>
                    <TableCell className="whitespace-normal">{reviewSourceLabel(row.item, t)}</TableCell>
                    <TableCell className="whitespace-normal">{row.item.source.label}</TableCell>
                    <TableCell className="w-full min-w-48 whitespace-normal">
                      <HistoryFieldDiff fields={diffForItem(row.item)} afterLabel={afterLabel} />
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy || uncertain}
                        onClick={() => holdRow(row.item.id)}
                      >
                        {t("settings.importReview.grouped.leaveUnchanged")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <section
              aria-label={t(
                saved
                  ? "settings.importReview.grouped.savedResults"
                  : "settings.importReview.grouped.confirmationPreview",
              )}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("settings.importReview.source")}</TableHead>
                    <TableHead>{t("settings.importReview.item")}</TableHead>
                    <TableHead>{t("recordChanges.title")}</TableHead>
                    <TableHead>{t("settings.importReview.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {confirmationPage.map((row) => (
                    <TableRow key={row.item.id}>
                      <TableCell className="whitespace-normal">
                        <p>{reviewSourceLabel(row.item, t)}</p>
                        <details>
                          <summary>{t("settings.importReview.grouped.sourceHash")}</summary>
                          <p className="max-w-48 break-all">{row.item.source.source.sha256}</p>
                        </details>
                      </TableCell>
                      <TableCell className="whitespace-normal">{row.item.source.label}</TableCell>
                      <TableCell className="w-full min-w-48 space-y-2 whitespace-normal">
                        <HistoryFieldDiff fields={diffForItem(row.item)} afterLabel={afterLabel} />
                        <details>
                          <summary className="cursor-pointer text-muted-foreground">
                            {t("settings.importReview.grouped.reviewValues", {
                              count: row.fields.length,
                            })}
                          </summary>
                          <dl className="mt-2 space-y-2">
                            {row.fields.map((entry) => (
                              <div key={entry.field.key}>
                                <dt className="font-medium">{entry.field.label}</dt>
                                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                                  {t("settings.importReview.grouped.original")} · {entry.sourceValue ?? t("settings.importReview.unknown")}
                                </dd>
                                {entry.value !== entry.sourceValue && (
                                  <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                                    {t("settings.importReview.grouped.proposedValue")} · {entry.value ?? t("settings.importReview.unknown")}
                                  </dd>
                                )}
                              </div>
                            ))}
                          </dl>
                        </details>
                      </TableCell>
                      <TableCell>
                        {saved ? t("settings.importReview.grouped.rowSaved") : (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t("settings.importReview.grouped.holdNamedRow", {
                              name: row.item.source.label,
                            })}
                            disabled={busy || uncertain}
                            onClick={() => holdRow(row.item.id)}
                          >
                            {t("settings.importReview.grouped.holdRow")}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}
          {rows.length > 50 ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!currentPage}
                onClick={() => setPage(currentPage - 1)}
              >
                {t("settings.importReview.grouped.previousPage")}
              </Button>
              <span className="self-center text-sm">
                {t("settings.importReview.grouped.page", {
                  page: currentPage + 1,
                  pages: Math.ceil(rows.length / 50),
                })}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={(currentPage + 1) * 50 >= rows.length}
                onClick={() => setPage(currentPage + 1)}
              >
                {t("settings.importReview.grouped.nextPage")}
              </Button>
            </div>
          ) : null}
          {skipped.length ? (
            <details>
              <summary>{t("settings.importReview.grouped.exceptions", { count: skipped.length })}</summary>
              <ul className="max-h-48 overflow-auto text-sm">
                {skipped.map(({ item, reason }) => (
                  <li key={item.id}>
                    {item.source.label} · {item.source.source.file}:{item.source.source.row} · {reason}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {saved ? (
              <Button onClick={onClear}>{t("settings.importReview.grouped.done")}</Button>
            ) : (
              <>
                <Button disabled={busy || !decisions.length} aria-busy={busy} onClick={() => void save()}>
                  {uncertain
                    ? t("settings.importReview.grouped.retrySave")
                    : t(preview.kind === "shared_value"
                      ? "settings.importReview.grouped.applyBulk"
                      : "settings.importReview.grouped.saveReviews", { count: decisions.length })}
                </Button>
                <Button variant="ghost" disabled={busy || uncertain} onClick={() => setPreview(null)}>
                  {t("settings.importReview.grouped.editPreview")}
                </Button>
              </>
            )}
          </div>
        </>
      )}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {uncertain ? (
        <p role="status" className="text-sm">{t("settings.importReview.grouped.uncertainSave")}</p>
      ) : null}
    </section>
  )
}
