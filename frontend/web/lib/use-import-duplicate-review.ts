"use client"

import { useMemo, useState } from "react"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useProducts } from "@lumiere/query-hooks/hooks/inventory"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import type { ImportEntityOption } from "./import-entities"
import {
  defaultDuplicateActions,
  detectImportDuplicates,
  type ImportDuplicateRowState,
} from "./import-duplicate-detection"

type Review = {
  source: ImportDuplicateRowState[]
  rows: ImportDuplicateRowState[]
}

/** A decision is valid for one preview and one version of its visible matches. */
export function useImportDuplicateReview(
  orgId: bigint,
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
  const source = useMemo(() => {
    if (!preview || !records || unavailable) return []
    return defaultDuplicateActions(
      detectImportDuplicates({
        entity,
        previewRows: preview.rows,
        mapping,
        ...(kind === "product" ? { products: records } : { contacts: records }),
      }),
    )
  }, [entity, kind, preview, mapping, records, unavailable])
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
  return {
    rows,
    select,
    unavailable,
    retry: () => catalog?.refetch(),
    pending: rows.filter((row) => row.action === "review").length,
    skipped: rows.filter((row) => row.action === "skip").length,
  }
}
