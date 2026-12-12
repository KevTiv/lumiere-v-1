"use client"

import Link from "next/link"
import { proposalRecordPageHref } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import { OperationalFollowups, useOperationalDay } from "../../../components/operational-followups"
import type { CompanyScope } from "../../../components/operational-followups-model"
import { proposalFollowups } from "./proposal-followups"

export function ProposalFollowupPanel({
  rows,
  scope,
  onConvert,
}: {
  rows: readonly RowValueMap[]
  scope: CompanyScope
  onConvert?: (id: string) => void
}) {
  const { t } = useTranslation()
  const today = useOperationalDay()
  const work = proposalFollowups(rows, scope, today)
  return (
    <OperationalFollowups
      title={t("operationalWorkspaces.p3.proposals", { defaultValue: "Proposal follow-up" })}
      groups={[
        {
          id: "orders",
          label: t("operationalWorkspaces.p3.needsOrder", { defaultValue: "Awaiting order" }),
          rows: work.orders,
        },
        {
          id: "approvals",
          label: t("operationalWorkspaces.p3.approval", { defaultValue: "Awaiting approval" }),
          rows: work.approvals,
        },
        {
          id: "deadlines",
          label: t("operationalWorkspaces.p3.deadlines", { defaultValue: "Overdue or due within 14 days" }),
          rows: work.deadlines,
        },
      ]}
      note={
        work.awards > 0
          ? t("operationalWorkspaces.p3.orderCohort", {
              defaultValue:
                "{{linked}} of {{awards}} visible awards created {{from}} – {{to}} have an order link.",
              linked: work.linked,
              awards: work.awards,
              from: work.since,
              to: today,
            })
          : t("operationalWorkspaces.p3.visible", {
              defaultValue: "Based on loaded records with verified fields.",
            })
      }
      renderRow={(row) => (
        <>
          <Link
            href={proposalRecordPageHref(row.id)}
            className="min-w-0 flex-1 basis-36 wrap-anywhere underline-offset-4 hover:underline"
          >
            {row.title}
          </Link>
          {row.deadline && (
            <time dateTime={row.deadline} className="tabular-nums text-muted-foreground">
              {row.deadline}
            </time>
          )}
          {row.needsOrder && onConvert && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-auto min-h-8 max-w-full py-1 whitespace-normal"
              onClick={() => onConvert(row.id)}
            >
              {t("proposals.actions.convertToSaleOrder")}
            </Button>
          )}
        </>
      )}
    />
  )
}
