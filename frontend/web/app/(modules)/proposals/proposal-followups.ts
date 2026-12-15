import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { entityEnumTag, unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import {
  labelFor,
  operationalDay,
  plusDays,
  scopedById,
  type CompanyScope,
} from "../../../components/operational-followups-model"

export interface ProposalFollowup {
  id: string
  title: string
  deadline: string | null
  needsOrder: boolean
}

/** A masked order reference is not proof that an award still needs an order. */
export function awardNeedsOrder(row: RowValueMap) {
  return (
    entityEnumTag(row.status)?.toLowerCase() === "awarded" &&
    unwrapEntityValue(getRowField(row, "saleOrderId")) === null
  )
}

export function proposalFollowups(rows: readonly RowValueMap[], scope: CompanyScope, today: string) {
  const orders: ProposalFollowup[] = []
  const approvals: ProposalFollowup[] = []
  const deadlines: ProposalFollowup[] = []
  const since = plusDays(today, -89)
  const through = plusDays(today, 14)
  let awards = 0
  let linked = 0
  for (const [id, row] of scopedById(rows, scope)) {
    const status = entityEnumTag(row.status)?.toLowerCase()
    const deadline = operationalDay(row.deadline)
    const item = { id, title: labelFor(row, "title", id), deadline, needsOrder: awardNeedsOrder(row) }
    if (status === "awarded") {
      if (item.needsOrder) orders.push(item)
      const created = operationalDay(getRowField(row, "createDate"))
      const orderId = parseStrictU64(getRowField(row, "saleOrderId"))
      if (created && created >= since && created <= today && (orderId || item.needsOrder)) {
        awards++
        if (orderId) linked++
      }
    }
    if (status === "submitted" && unwrapEntityValue(getRowField(row, "awardApprovedAt")) === null) {
      approvals.push(item)
    }
    if (
      deadline &&
      deadline <= through &&
      (status === "draft" || status === "review" || status === "submitted")
    ) {
      deadlines.push(item)
    }
  }
  const byDeadline = (a: ProposalFollowup, b: ProposalFollowup) =>
    (a.deadline ?? "~").localeCompare(b.deadline ?? "~") || a.id.localeCompare(b.id)
  return {
    orders: orders.sort(byDeadline),
    approvals: approvals.sort(byDeadline),
    deadlines: deadlines.sort(byDeadline),
    since,
    awards,
    linked,
  }
}
