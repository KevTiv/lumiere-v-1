import { resolveAiSourceHref } from "./ai-source-links"
import { parseStrictU64, type ScalarId } from "./u64"
import { saleOrderRecordPageHref } from "./record-links"

const REDUCER_ENTITY_MAP: Record<string, string> = {
  create_task: "project_task",
  create_purchase_order: "purchase_order",
}

/** Deep link to the ERP record created when a draft was approved. */
export function resolveActionDraftRecordHref(
  reducerName: string,
  recordId?: ScalarId | null,
): string | undefined {
  if (recordId == null) return undefined
  if (reducerName.trim() === "create_sale_order") {
    const id = parseStrictU64(recordId)
    return id != null && id > 0n ? saleOrderRecordPageHref(String(id)) : undefined
  }
  const entityType = REDUCER_ENTITY_MAP[reducerName.trim()]
  if (!entityType) return undefined
  return resolveAiSourceHref({
    entity_type: entityType,
    entity_id: recordId,
  })
}
