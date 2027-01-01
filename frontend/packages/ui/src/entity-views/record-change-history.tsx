"use client";

import { useTranslation } from "@lumiere/i18n";
import type { BusinessHistoryCoverage, BusinessHistoryEntry } from "@lumiere/query-hooks/hooks/business-history-model";
import { toCamelCase } from "@lumiere/erp-shared/row-values";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { ActivityTimeline, ActivityTimelineItem, dayHeading } from "../components/activity-timeline";
import { Button } from "../components/button";
import { activityKind } from "../lib/audit-log-model";
import { useEntityLabels } from "../lib/entity-labels-context";
import { humanizeEnumValue } from "../lib/entity-row-values";
import { cn } from "../lib/utils";
import { ChangeReview, type ChangeReviewField } from "./change-review";

export type RecordChangeHistoryState = "loading" | "denied" | "error" | "ready";

export interface RecordChangeHistoryProps {
  state: RecordChangeHistoryState;
  entries: readonly BusinessHistoryEntry[];
  variant?: "accounting" | "record" | "activity";
  coverage?: BusinessHistoryCoverage;
  renderRecordLink?: (entry: BusinessHistoryEntry) => ReactNode;
  renderEventLink?: (entry: BusinessHistoryEntry) => ReactNode;
  selectedEventId?: string;
  renderChangeAction?: (entry: BusinessHistoryEntry, change: FieldChange) => ReactNode;
  hasMore?: boolean;
  loadingMore?: boolean;
  isRefreshing?: boolean;
  onLoadMore?: () => void;
  onRefresh?: () => void;
  className?: string;
  /** The signed-in user, so their own changes read "You" instead of an identity. */
  viewerIdentity?: string | null;
}

function openSelectedEvent(details: HTMLDetailsElement | null) {
  if (!details) return;
  details.open = true;
  details.querySelector("summary")?.focus();
}

type FieldChange = BusinessHistoryEntry["changes"][number];

/** Operations are stored as `verb_record`. Only these verbs have a translated title. */
const OPERATION_VERBS = new Set([
  "add", "approve", "archive", "cancel", "confirm", "create", "delete", "import",
  "post", "receive", "reject", "remove", "restore", "submit", "update", "validate",
]);

function isYesNoChange({ before, after }: FieldChange) {
  const values = [before, after].filter((value) => value !== null);
  return values.length > 0 && values.every((value) => value === "true" || value === "false");
}

/** Only render authorized server-projected deltas, never differences inferred from a current record. */
export function RecordChangeHistory({
  state,
  entries,
  variant = "accounting",
  coverage,
  renderRecordLink,
  renderEventLink,
  selectedEventId,
  renderChangeAction,
  hasMore,
  loadingMore = false,
  isRefreshing = false,
  onLoadMore,
  onRefresh,
  className,
  viewerIdentity,
}: RecordChangeHistoryProps) {
  const { t, i18n } = useTranslation();
  const recordNames = useEntityLabels();
  const locale = i18n?.resolvedLanguage ?? i18n?.language;
  const fieldList = new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  });
  const readPending = isRefreshing || loadingMore;
  const fieldLabels: { [key: string]: string } = {
    name: variant === "accounting" ? t("recordChanges.fields.name") : t("common.name", { defaultValue: "Name" }),
    debit: t("recordChanges.fields.debit"),
    credit: t("recordChanges.fields.credit"),
    partner_id: t("recordChanges.fields.partner"),
    analytic_account_id: t("recordChanges.fields.analyticAccount"),
    balance: t("recordChanges.fields.balance"),
    amount_currency: t("recordChanges.fields.amountCurrency"),
    amount_residual: t("recordChanges.fields.residual"),
    amount_residual_currency: t("recordChanges.fields.residualCurrency"),
    debit_currency: t("recordChanges.fields.debitCurrency"),
    credit_currency: t("recordChanges.fields.creditCurrency"),
    account_id: t("recordChanges.fields.account", { defaultValue: "Account" }),
    currency_id: t("recordChanges.fields.currency", { defaultValue: "Currency" }),
    file_name: t("recordChanges.fields.fileName"),
    file_size: t("recordChanges.fields.fileSize"),
    folder_id: t("recordChanges.fields.folder"),
    mimetype: t("recordChanges.fields.fileType"),
    version_count: t("recordChanges.fields.versions"),
    current_version_id: t("recordChanges.fields.fileVersion"),
    retention_days: t("recordChanges.fields.retentionDays"),
    is_locked: t("recordChanges.fields.locked"),
    is_deleted: t("recordChanges.fields.deleted"),
    is_favorite: t("recordChanges.fields.favorite"),
    res_model: t("recordChanges.fields.recordType"),
    res_id: t("recordChanges.fields.recordId"),
    amount_total: t("recordChanges.fields.total"),
    price_unit: t("recordChanges.fields.unitPrice"),
    product_uom_qty: t("recordChanges.fields.quantity"),
  };

  function label(field: string) {
    return Object.hasOwn(fieldLabels, field)
      ? fieldLabels[field]
      : humanizeEnumValue(field).replace(/\bid\b/gi, "ID");
  }

  function summary(entry: BusinessHistoryEntry) {
    if (entry.operation === "create_document") return t("recordChanges.documentCreated");
    if (entry.operation === "add_document_version") return t("recordChanges.versionAdded");
    if (entry.operation === "restore_document") return t("recordChanges.documentRestored");
    if (entry.operation === "delete_document") return t("recordChanges.documentDeleted");
    if (!entry.changes.length) {
      const verb = entry.operation.split("_", 1)[0] ?? "";
      return OPERATION_VERBS.has(verb)
        ? t(`businessHistory.operations.${verb}`)
        : t("businessHistory.recordedOperation", { operation: humanizeEnumValue(entry.operation) });
    }
    const fields = entry.changes.length > 3
      ? t("recordChanges.fieldCount", { count: entry.changes.length })
      : fieldList.format(entry.changes.map((change) => label(change.field)));
    return entry.operation === "add_account_move_line"
      ? t("recordChanges.lineAdded", { fields })
      : t("recordChanges.fieldsChanged", { fields });
  }

  function display(change: FieldChange, value: string | null) {
    if (value === null) return null;
    if (isYesNoChange(change)) return t(value === "true" ? "common.yes" : "common.no");
    return recordNames?.[toCamelCase(change.field)]?.get(value) ?? value;
  }

  function describeField(entry: BusinessHistoryEntry, change: FieldChange): ChangeReviewField[] {
    // On a check-in the count is the new version number. Only pair fields
    // from this exact authorized event, never infer a revision from today's file.
    const writesVersion = entry.operation === "add_document_version" || entry.operation === "create_document";
    const versionCount = writesVersion && change.field === "current_version_id"
      ? entry.changes.find(({ field }) => field === "version_count")
      : undefined;
    const action = renderChangeAction?.(entry, change);
    if (writesVersion && change.field === "version_count"
      && entry.changes.some(({ field }) => field === "current_version_id") && !action) return [];
    const fileVersion = change.field === "current_version_id";
    const before = fileVersion && change.before !== null
      ? versionCount?.before ?? t("recordChanges.previousVersion") : display(change, change.before);
    const after = fileVersion && change.after !== null
      ? versionCount?.after ?? t("recordChanges.newVersion") : display(change, change.after);
    return [{
      id: change.field,
      label: label(change.field),
      before: entry.operation === "add_account_move_line" ? undefined : before,
      after,
      action,
    }];
  }

  if (state === "loading") {
    return (
      <p role="status" data-testid="record-changes-loading">
        {t("recordChanges.loading")}
      </p>
    );
  }
  if (state === "denied") {
    return (
      <p role="status" data-testid="record-changes-denied">
        {t("recordChanges.denied")}
      </p>
    );
  }
  if (state === "error") {
    return (
      <div
        role="alert"
        aria-busy={readPending}
        className="min-w-0 space-y-3"
        data-testid="record-changes-error"
      >
        <p>{t("recordChanges.error")}</p>
        {onRefresh && (
          <Button
            variant="outline"
            className="max-w-full"
            disabled={readPending}
            onClick={onRefresh}
          >
            {isRefreshing
              ? t("recordChanges.refreshing")
              : t("recordChanges.retry")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <section
      className={cn("min-w-0 space-y-(--section-gap)", className)}
      aria-label={variant === "accounting" ? t("recordChanges.title") : t("businessHistory.title")}
      aria-busy={readPending}
      data-testid="record-changes"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div
          className="min-w-0 max-w-prose space-y-1 text-sm text-muted-foreground"
          data-testid="record-changes-coverage"
        >
          <p>{variant === "accounting" ? t("recordChanges.coverageLead") : t("businessHistory.partial")}</p>
          <details className="min-w-0">
            <summary className="w-fit max-w-full cursor-pointer pointer-coarse:min-h-11 rounded-sm text-xs underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {t("recordChanges.coverageDetails")}
            </summary>
            <p className="mt-2 break-words">{coverage?.message ?? (variant === "accounting" ? t("recordChanges.partialCoverage") : t("businessHistory.coverage"))}</p>
          </details>
        </div>
        {onRefresh && (
          <Button
            variant="outline"
            size="sm"
            className="max-w-full"
            disabled={readPending}
            onClick={onRefresh}
          >
            {isRefreshing
              ? t("recordChanges.refreshing")
              : t("recordChanges.refresh")}
          </Button>
        )}
      </div>
      {readPending && (
        <p role="status" className="sr-only">
          {loadingMore
            ? t("recordChanges.loadingMore")
            : t("recordChanges.refreshing")}
        </p>
      )}
      {entries.length === 0 ? (
        <p role="status" data-testid="record-changes-empty">
          {variant === "accounting" ? (hasMore ? t("recordChanges.emptyPage") : t("recordChanges.empty")) : (hasMore ? t("businessHistory.emptyPage") : t("businessHistory.empty"))}
        </p>
      ) : (
        <ActivityTimeline>
          {entries.map((entry, index) => (
            <ActivityTimelineItem
              key={entry.id}
              kind={activityKind(entry.operation)}
              day={dayHeading(new Date(entry.occurredAt), entries[index - 1] && new Date(entries[index - 1]!.occurredAt), locale)}
              id={`history-event-${variant}-${entry.id}`}
              data-testid={`record-change-${entry.id}`}
            >
              <details
                className="group/event min-w-0 rounded-(--panel-radius) border border-transparent open:border-border open:bg-card"
                ref={entry.id === selectedEventId ? openSelectedEvent : undefined}
              >
                <summary className="flex min-w-0 cursor-pointer list-none items-start gap-2 rounded-(--panel-radius) px-2 py-1 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                  <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
                    <ChevronRight className="size-4 text-muted-foreground transition-transform group-open/event:rotate-90 motion-reduce:transition-none rtl:-scale-x-100 rtl:group-open/event:rotate-90" />
                  </span>
                  <span className="min-w-0 flex-1 space-y-1">
                  <span
                    className="block break-words font-medium"
                    data-testid="record-change-summary"
                  >
                    {summary(entry)}
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {entry.changes.length > 0 && (
                      <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
                        {t("recordChanges.savedChange", { defaultValue: "Saved change" })}
                      </span>
                    )}
                    <span className="min-w-0 break-all">
                      {variant === "accounting" ? t("recordChanges.lineReference", { id: entry.changedRecordId }) : t("businessHistory.recordReference", { resource: humanizeEnumValue(entry.changedResource.replace(/-/g, "_")), id: entry.changedRecordId })}
                    </span>
                    <time dateTime={entry.occurredAt} className="break-words">
                      {new Date(entry.occurredAt).toLocaleString(locale, {
                        timeZoneName: "short",
                      })}
                    </time>
                    <span className="min-w-0 break-all" title={entry.actorIdentity}>
                      {entry.actorIdentity === viewerIdentity
                        ? t("businessHistory.you")
                        : t("recordChanges.user", {
                          identity: `${entry.actorIdentity.slice(0, 8)}…${entry.actorIdentity.slice(-6)}`,
                        })}
                    </span>
                  </span>
                  </span>
                </summary>
                <div className="min-w-0 space-y-3 border-t border-border px-3 py-3">
                  {entry.changes.length === 0 && (
                    <p className="text-sm text-muted-foreground">{t("businessHistory.noComparisons")}</p>
                  )}
                  {renderRecordLink?.(entry)}
                  <ChangeReview
                    fields={entry.changes.flatMap((change) => describeField(entry, change))}
                    valueTestIdPrefix="record-change"
                  />
                  {renderEventLink?.(entry)}
                  <details className="min-w-0 border-t border-border pt-3 text-xs text-muted-foreground">
                    <summary className="w-fit max-w-full cursor-pointer pointer-coarse:min-h-11 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                      {t("recordChanges.userIdentity")}
                    </summary>
                    <code className="mt-2 block whitespace-pre-wrap break-all">
                      {entry.actorIdentity}
                    </code>
                  </details>
                </div>
              </details>
            </ActivityTimelineItem>
          ))}
        </ActivityTimeline>
      )}
      {hasMore && onLoadMore && (
        <Button
          variant="outline"
          className="max-w-full"
          disabled={readPending}
          onClick={onLoadMore}
          data-testid="record-changes-more"
        >
          {loadingMore
            ? t("recordChanges.loadingMore")
            : t("recordChanges.loadMore")}
        </Button>
      )}
    </section>
  );
}
