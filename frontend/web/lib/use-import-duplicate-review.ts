"use client"

import { useCallback, useMemo, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useImportCatalog } from "./use-import-catalog"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import type { ImportEntityOption } from "./import-entities"
import {
  catalogInOrganization,
  defaultDuplicateActions,
  detectImportDuplicates,
  type ImportDuplicateRowState,
} from "./import-duplicate-detection"
import { useProductVocabulary, useVocabularyAdmin } from "./use-product-vocabulary"

type Review = {
  source: ImportDuplicateRowState[]
  rows: ImportDuplicateRowState[]
}

/** A decision is valid for one preview and one version of its visible matches. */
export function useImportDuplicateReview(
  orgId: bigint,
  companyId: number,
  entity: ImportEntityOption,
  preview: ImportPreviewResponse | null,
  mapping: Record<string, string>,
) {
  const kind = entity.duplicateKind ?? entity.tableName
  const resource =
    kind === "product" ? "products" : kind === "vendor" || kind === "contact" ? "contacts" : null
  const admin = useVocabularyAdmin()
  const session = useErpSession()
  const eligible = kind === "product" && preview?.target_entity === "product"
  const { identity, organizationId, activeCompanyId, activeCompanyReady, companyIds } = session
  const sameSession =
    Number.isSafeInteger(companyId) &&
    companyId > 0 &&
    activeCompanyReady &&
    organizationId === Number(orgId) &&
    (!activeCompanyId || activeCompanyId === companyId) &&
    (!companyIds?.length || companyIds.includes(companyId))
  const catalog = useImportCatalog(
    resource,
    preview && sameSession && identity ? { organizationId: orgId, companyId, identity } : null,
  )
  const records = catalog.data
  const scopedRecords = useMemo(
    () => (preview && records && catalogInOrganization(records, orgId) ? records : null),
    [preview, records, orgId],
  )
  const unavailable =
    !!preview &&
    !!resource &&
    (!sameSession ||
      !identity ||
      catalog.isPending ||
      catalog.isPlaceholderData ||
      catalog.isError ||
      !scopedRecords)
  const scope = eligible && admin && sameSession && identity ? { identity, organizationId, companyId } : null
  const dictionary = useProductVocabulary(scope)
  const vocabularyUnavailable = !!(eligible && admin && (!scope || dictionary.isError))
  const vocabularyLoading = !!(eligible && (admin === undefined || (scope && dictionary.isPending)))
  const blocked = unavailable || vocabularyUnavailable || vocabularyLoading
  const vocabulary = scope && !blocked ? dictionary.data : undefined
  const source = useMemo(() => {
    if (!preview || !scopedRecords || blocked) return []
    return defaultDuplicateActions(
      detectImportDuplicates({
        entity,
        previewRows: preview.rows,
        mapping,
        scope: { organizationId: orgId, companyId: BigInt(companyId) },
        ...(kind === "product" ? { products: scopedRecords, vocabulary } : { contacts: scopedRecords }),
      }),
    )
  }, [entity, kind, preview, mapping, scopedRecords, blocked, vocabulary, orgId, companyId, identity])
  const [choices, setChoices] = useState<Review>()
  const rows = choices?.source === source ? choices.rows : source
  function select(rowIndex: number, action: string) {
    if (action !== "skip" && action !== "import" && action !== "review") return
    setChoices((prior) => ({
      source,
      rows: (prior?.source === source ? prior.rows : source).map((row) =>
        row.rowIndex === rowIndex ? { ...row, action } : row,
      ),
    }))
  }
  const reloadDictionary = dictionary.refetch
  const reloadCatalog = catalog.refetch
  const revalidate = useCallback(async () => {
    if (blocked) return false
    if (vocabulary) {
      // Recheck even an empty snapshot so a newly published term cannot be missed.
      const latest = await reloadDictionary()
      if (!latest.isSuccess || latest.data.revision !== vocabulary.revision) return false
    }
    // A product can acquire a new catalog match even when preview found none.
    if (!eligible && !vocabulary?.entries.length && !rows.some((row) => row.action === "skip")) return true
    const latest = await reloadCatalog()
    return latest.isSuccess && latest.data === records
  }, [blocked, eligible, vocabulary, reloadDictionary, reloadCatalog, records, rows])
  return {
    rows,
    select,
    unavailable,
    vocabularyLoading,
    vocabularyUnavailable,
    revalidate,
    retry: () => (vocabularyUnavailable && scope ? reloadDictionary() : reloadCatalog()),
    pending: rows.filter((row) => row.action === "review").length,
    skipped: rows.filter((row) => row.action === "skip").length,
  }
}
