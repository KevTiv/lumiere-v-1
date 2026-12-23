"use client"

import { useInfiniteQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { Button } from "@/components/ui/button"
import { apiFetch } from "./api-fetch"
import {
  type DictionaryScope,
  type ProductVocabulary,
  type VocabularyEntry,
  type ProductVocabularyHistory,
  readProductVocabularyHistory,
  findProductTerm,
  productTermKey,
} from "./product-vocabulary"

export function useVocabularyHistory(
  scope: DictionaryScope,
  snapshot: ProductVocabulary,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: ["import-product-vocabulary-history", scope, snapshot.revision],
    initialPageParam: null as number | null,
    queryFn: ({ signal, pageParam }) =>
      readProductVocabularyHistory(apiFetch, scope, snapshot, pageParam, signal),
    getNextPageParam: (page) => page.nextBeforeRevision,
    enabled: enabled && snapshot.revision > 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

type HistoryQuery = ReturnType<typeof useVocabularyHistory>

export function VocabularyImpact({
  query,
  entry,
}: {
  query: HistoryQuery
  entry: VocabularyEntry
}) {
  const { t } = useTranslation()
  const counts = query.data?.pages[0]?.usage.find(
    (row) =>
      row.productId === entry.productId && productTermKey(row.term) === productTermKey(entry.term),
  )
  if (query.isError) return <p role="alert">{t("productVocabulary.historyUnavailable")}</p>
  if (!counts || query.isRefetching) return <p role="status">{t("common.loading")}</p>
  return (
    <p className="text-sm text-muted-foreground" role="status">
      {t("productVocabulary.impact", { reviews: counts.reviewRows, drafts: counts.draftRows })}
    </p>
  )
}

export type VocabularyEdit = ProductVocabularyHistory["changes"][number]

export function VocabularyRestorePreview({ edit }: { edit: VocabularyEdit }) {
  const { t } = useTranslation()
  return (
    <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <p role="status">{t("productVocabulary.restoreDraft", { revision: edit.revision })}</p>
      <HistoryFieldDiff
        fields={[
          {
            id: "product",
            label: edit.term,
            before: { kind: "absent", label: t("common.none") },
            after: { kind: "value", value: `${edit.label} · #${edit.productId}` },
          },
        ]}
        beforeLabel={t("recordChanges.before")}
        afterLabel={t("recordChanges.after")}
      />
      <p>
        <span className="font-medium">
          {t("productVocabulary.revoked", { revision: edit.revision })}
        </span>
        {" · "}
        {edit.reason}
      </p>
      {/* The history endpoint returns usage only for active term/product pairs. */}
      <p className="text-muted-foreground">{t("productVocabulary.restoreImpact")}</p>
    </div>
  )
}

export function VocabularyHistory({
  query,
  data,
  busy,
  onRestore,
  available,
}: {
  query: HistoryQuery
  data: ProductVocabulary
  busy: boolean
  onRestore: (entry: VocabularyEdit) => void
  available: (entry: VocabularyEdit) => boolean
}) {
  const { t, i18n } = useTranslation()
  const format = new Intl.DateTimeFormat(i18n?.resolvedLanguage || i18n?.language, {
    dateStyle: "medium",
    timeStyle: "short",
  })
  if (query.isError)
    return (
      <div role="alert">
        <p>{t("productVocabulary.historyUnavailable")}</p>
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => void query.refetch()}
          disabled={query.isFetching || busy}
        >
          {t("productVocabulary.retryHistory")}
        </Button>
      </div>
    )
  if (!query.data) return <p role="status">{t("common.loading")}</p>
  return (
    <div className="space-y-2">
      <ol className="max-h-80 divide-y overflow-auto">
        {query.data.pages.map((page) =>
          page.changes.map((edit) => {
            const canRestore =
              edit.action === "revoke" &&
              !findProductTerm(data.entries, edit.term) &&
              available(edit)
            return (
              <li
                key={edit.revision}
                className="flex flex-wrap items-start justify-between gap-2 py-3"
              >
                <div className="min-w-0 space-y-1 break-words">
                  <p className="font-medium">
                    {edit.action === "publish"
                      ? t("productVocabulary.published", { revision: edit.revision })
                      : t("productVocabulary.revoked", { revision: edit.revision })}
                  </p>
                  <p>
                    {edit.term} → {edit.label} (#{edit.productId})
                  </p>
                  <p>{edit.reason}</p>
                  <p className="break-all text-xs text-muted-foreground">
                    <time dateTime={edit.createdAt}>{format.format(new Date(edit.createdAt))}</time>{" "}
                    · {edit.actor}
                  </p>
                </div>
                {canRestore && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || query.isFetching}
                    onClick={() => onRestore(edit)}
                  >
                    {t("productVocabulary.prepareRestore")}
                  </Button>
                )}
              </li>
            )
          }),
        )}
      </ol>
      {query.hasNextPage && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {t("productVocabulary.older")}
        </Button>
      )}
    </div>
  )
}
