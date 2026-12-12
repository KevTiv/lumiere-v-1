"use client"

import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import { saleOrdersQueryOptions } from "@lumiere/query-hooks/hooks/sales"
import { moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { OperationalFollowups, useOperationalDay } from "../../../components/operational-followups"
import type { CompanyScope } from "../../../components/operational-followups-model"
import { activeContactId, contactFollowups } from "./contact-followups"

export function ContactFollowupPanel({
  contact,
  activities,
  scope,
}: {
  contact: RowValueMap
  activities: readonly RowValueMap[]
  scope: CompanyScope
}) {
  const { t } = useTranslation()
  const { activeCompanyReady, organizationId, identity } = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const today = useOperationalDay()
  const canRead =
    activeCompanyReady &&
    identity &&
    String(organizationId) === String(scope.organizationId) &&
    permissionsReady &&
    checkPermission("contact", "read").allowed &&
    checkPermission("activity", "read").allowed &&
    activeContactId(contact, scope) != null
  const canReadSales =
    canRead &&
    checkPermission("module:sales", "read").allowed &&
    checkPermission("sale_order", "read").allowed
  const sales = moduleCollection(
    useQuery({
      ...saleOrdersQueryOptions(scope.organizationId),
      enabled: !!canReadSales,
    }),
  )
  if (!canRead) return null
  const includeSales = canReadSales && sales.state.status === "ready"
  const work = contactFollowups(contact, scope, activities, includeSales ? sales.rows : [], today)
  if (!work || !(work.overdue.length || work.planned.length || work.history.length)) return null
  return (
    <OperationalFollowups
      title={t("operationalWorkspaces.p3.contact", { defaultValue: "Contact follow-up" })}
      groups={[
        {
          id: "overdue",
          label: t("operationalWorkspaces.p3.overdue", { defaultValue: "Overdue" }),
          rows: work.overdue,
        },
        {
          id: "planned",
          label: t("operationalWorkspaces.p3.planned", { defaultValue: "Scheduled" }),
          rows: work.planned,
        },
        {
          id: "history",
          label: t("operationalWorkspaces.p3.history", { defaultValue: "Timeline" }),
          rows: work.history,
        },
      ]}
      note={
        includeSales
          ? t("operationalWorkspaces.p3.contactOrders", {
              defaultValue: "Loaded contact activities and confirmed orders · UTC",
            })
          : t("operationalWorkspaces.p3.contactOnly", {
              defaultValue: "Loaded contact activities only · UTC",
            })
      }
      renderRow={(row) => (
        <>
          <time dateTime={row.day} className="tabular-nums text-muted-foreground">
            {row.day}
          </time>
          <Link
            href={row.href}
            className="min-w-0 flex-1 basis-36 wrap-anywhere underline-offset-4 hover:underline"
          >
            {row.label}
          </Link>
          {row.kind === "order" && t("operationalWorkspaces.p3.sale", { defaultValue: "Sales order" })}
          {row.kind === "completed" && t("operationalWorkspaces.p3.done", { defaultValue: "Completed" })}
        </>
      )}
    />
  )
}
