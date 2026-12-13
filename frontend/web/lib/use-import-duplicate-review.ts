"use client"

import { useCallback, useMemo, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useProducts } from "@lumiere/query-hooks/hooks/inventory"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import type { ImportEntityOption } from "./import-entities"
import {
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
  const contacts = useContacts(orgId)
  const products = useProducts(orgId)
  const kind = entity.duplicateKind ?? entity.tableName
  const catalog =
    kind === "product" ? products : kind === "vendor" || kind === "contact" ? contacts : null
  const records = catalog?.data
  const unavailable = !!preview && !!catalog && (catalog.isError || records == null)
  const admin = useVocabularyAdmin()
  const session = useErpSession()
  const eligible = kind === "product" && preview?.target_entity === "product"
  const { identity, organizationId, activeCompanyId, activeCompanyReady, companyIds } = session
  const scoped =
    eligible &&
    admin &&
    activeCompanyReady &&
    organizationId === Number(orgId) &&
    (!activeCompanyId || activeCompanyId === companyId) &&
    (!companyIds?.length || companyIds.includes(companyId))
  const scope = scoped && identity ? { identity, organizationId, companyId } : null
  const dictionary = useProductVocabulary(scope)
  const vocabularyUnavailable = !!(eligible && admin && (!scope || dictionary.isError))
  const vocabularyLoading = !!(eligible && (admin === undefined || (scope && dictionary.isPending)))
  const blocked = unavailable || vocabularyUnavailable || vocabularyLoading
  const vocabulary = scope && !blocked ? dictionary.data : undefined
  const source = useMemo(() => {
    if (!preview || !records || blocked) return []
    return defaultDuplicateActions(
      detectImportDuplicates({
        entity,
        previewRows: preview.rows,
        mapping,
        ...(kind === "product" ? { products: records, vocabulary } : { contacts: records }),
      }),
    )
  }, [entity, kind, preview, mapping, records, blocked, vocabulary])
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
  const reloadProducts = products.refetch
  const revalidate = useCallback(async () => {
    if (blocked) return false
    if (!vocabulary) return true
    // Recheck even an empty snapshot so a newly published term cannot be missed.
    const latest = await reloadDictionary()
    if (!latest.isSuccess || latest.data.revision !== vocabulary.revision) return false
    if (!vocabulary.entries.length) return true
    const catalog = await reloadProducts()
    return catalog.isSuccess && catalog.data === records
  }, [blocked, vocabulary, reloadDictionary, reloadProducts, records])
  return {
    rows,
    select,
    unavailable,
    vocabularyLoading,
    vocabularyUnavailable,
    revalidate,
    retry: () => (vocabularyUnavailable && scope ? reloadDictionary() : catalog?.refetch()),
    pending: rows.filter((row) => row.action === "review").length,
    skipped: rows.filter((row) => row.action === "skip").length,
  }
}
