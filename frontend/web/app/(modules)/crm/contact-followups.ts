import { moduleTabHref, saleOrderRecordPageHref } from "@lumiere/erp-shared/record-links"
import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { entityEnumTag, unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import {
  labelFor,
  operationalDay,
  scopedById,
  type CompanyScope,
} from "../../../components/operational-followups-model"

interface ContactEvent {
  id: string
  label: string
  day: string
  href: string
  kind: "completed" | "order" | "planned"
}

export function activeContactId(contact: RowValueMap, scope: CompanyScope) {
  const contactId = parseStrictU64(contact.id)
  if (
    !contactId ||
    !scopedById([contact], scope).has(String(contactId)) ||
    unwrapEntityValue(getRowField(contact, "deletedAt")) !== null ||
    unwrapEntityValue(getRowField(contact, "mergeTargetId")) !== null
  )
    return null
  return contactId
}

export function contactFollowups(
  contact: RowValueMap,
  scope: CompanyScope,
  activities: readonly RowValueMap[],
  orders: readonly RowValueMap[],
  today: string,
) {
  const contactId = activeContactId(contact, scope)
  if (!contactId) return null
  const history: ContactEvent[] = []
  const pending: ContactEvent[] = []
  const seen = new Set<string>()
  for (const row of activities) {
    // Activities are organisation-owned. The exact contact above establishes company scope.
    if (
      parseStrictU64(getRowField(row, "organizationId")) !== scope.organizationId ||
      unwrapEntityValue(getRowField(row, "resModel")) !== "contact" ||
      parseStrictU64(getRowField(row, "resId")) !== contactId ||
      unwrapEntityValue(getRowField(row, "deletedAt")) !== null
    )
      continue
    const id = parseStrictU64(row.id)?.toString()
    if (!id || id === "0" || seen.has(id)) continue
    seen.add(id)
    const done = getRowField(row, "isDone")
    const state = entityEnumTag(row.state)?.toLowerCase()
    const day = operationalDay(getRowField(row, done ? "dateDone" : "dateDeadline"))
    if (!day || !state) continue
    const base = {
      id: "activity-" + id,
      label: labelFor(row, "summary", id),
      day,
      href: moduleTabHref("crm", "activities", { id }),
    }
    if (done === true && state === "done") history.push({ ...base, kind: "completed" })
    if (done === false && ["planned", "today", "overdue", "open"].includes(state)) {
      pending.push({ ...base, kind: "planned" })
    }
  }
  for (const [id, row] of scopedById(orders, scope)) {
    if (
      parseStrictU64(getRowField(row, "partnerId")) !== contactId ||
      !["sale", "done"].includes(entityEnumTag(row.state)?.toLowerCase() ?? "")
    )
      continue
    const day = operationalDay(getRowField(row, "dateOrder"))
    if (!day) continue
    history.push({
      id: "order-" + id,
      kind: "order",
      label: labelFor(row, "reference", id),
      day,
      href: saleOrderRecordPageHref(id),
    })
  }
  history.sort((a, b) => b.day.localeCompare(a.day))
  pending.sort((a, b) => a.day.localeCompare(b.day))
  return {
    history,
    overdue: pending.filter((row) => row.day < today),
    planned: pending.filter((row) => row.day >= today),
  }
}
