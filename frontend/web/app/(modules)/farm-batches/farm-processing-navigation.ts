import { manufacturingOrderRecordPageHref } from "@lumiere/erp-shared/record-links"
import { farmBatchPath, farmDate, farmRecordId } from "./farm-batch-model"
import { farmPageCursors } from "./farm-pagination"

type Search = Pick<URLSearchParams, "get" | "getAll">

/** Only copy the originating batch's read context, never a form, arbitrary URL or identity. */
function processingSearch(search: Search, scope: string, before: string | null) {
  const params = new URLSearchParams({ listScope: scope })
  for (const cursor of farmPageCursors(search, scope)) params.append("beforeId", cursor)
  const asOf = farmDate(search.get("asOf"))
  if (asOf) params.set("asOf", asOf)
  if (farmRecordId(before)) params.set("processingBefore", before)
  return params
}

export function processingPosition(search: Search, scope: string) {
  const scoped = search.get("listScope") === scope
  const cursor = search.get("processingBefore")
  const event = search.get("processingEvent")
  return {
    before: scoped && farmRecordId(cursor) ? cursor : null,
    eventId: scoped && farmRecordId(event) ? event : null,
  }
}

export function processingPageHref(
  search: Search,
  scope: string,
  batchId: string,
  before: string | null,
  eventId?: string,
) {
  const params = processingSearch(search, scope, before)
  params.set("view", "processing")
  if (farmRecordId(eventId)) params.set("processingEvent", eventId)
  return `${farmBatchPath}/${batchId}?${params}`
}

export function processingRunLinks(
  search: Search,
  scope: string,
  batchId: string,
  eventId: string,
  orderId: string,
) {
  if (!farmRecordId(batchId) || !farmRecordId(eventId) || !farmRecordId(orderId)) return null
  const { before } = processingPosition(search, scope)
  const event = processingSearch(search, scope, before)
  event.set("view", "history")
  event.set("eventId", eventId)
  event.set("processingEvent", eventId)
  const order = processingSearch(search, scope, before)
  order.set("tab", "materials")
  order.set("farmBatch", batchId)
  order.set("processingEvent", eventId)
  return {
    event: `${farmBatchPath}/${batchId}?${event}`,
    order: `${manufacturingOrderRecordPageHref(orderId)}?${order}`,
    origin: processingPageHref(search, scope, batchId, before, eventId),
  }
}

export function processingReturnHref(search: Search, organizationId: number, companyId: bigint) {
  const scope = JSON.stringify([organizationId, String(companyId)])
  const batch = search.get("farmBatch")
  const position = processingPosition(search, scope)
  return farmRecordId(batch) && position.eventId
    ? processingPageHref(search, scope, batch, position.before, position.eventId)
    : null
}
