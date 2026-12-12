"use client"

import { useErpSession } from "@lumiere/erp-session"
import { workspaceQueueRoutes, type WorkspaceQueue } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { useCompanyVerticalPacks } from "@lumiere/query-hooks/hooks/organization-company"
import type { NavGroup } from "./navigation-catalog"
import { useRBAC } from "./rbac-context"

const queueLabels = {
  proposalReview: ["Review proposals", "pending proposal review"],
  timesheetReview: ["Review timesheets", "validate hours time entries projects"],
  leaveReview: ["Review leave", "approve absence leave requests hr"],
  deliveryExceptions: ["Delivery exceptions", "distributor delivery outstanding shipments"],
  manufacturingOrders: ["Manufacturing orders", "production work orders"],
  posSessions: ["POS sessions", "register reconciliation point of sale"],
  workflowVersions: ["Workflow versions", "workflow simulation versions"],
} satisfies Record<WorkspaceQueue, [string, string]>

const queueKeys = Object.keys(queueLabels) as WorkspaceQueue[]

/** Resolve shortcuts only where the native page, operation and company are available. */
export function useWorkspaceQueueLinks(groups: readonly NavGroup[], enabled = true) {
  const { t } = useTranslation()
  const { checkPermission, permissionsReady } = useRBAC()
  const { identity, organizationId, activeCompanyReady, activeCompanyId, companyIds } = useErpSession()
  const ready =
    enabled &&
    permissionsReady === true &&
    identity &&
    organizationId &&
    activeCompanyReady &&
    activeCompanyId &&
    companyIds?.includes(activeCompanyId)
  const parents = new Map(groups.flatMap((group) => group.items.map((item) => [item.surfaceId, item])))
  const links = ready
    ? queueKeys.flatMap((key) => {
        const { module, permission, href } = workspaceQueueRoutes[key]
        const parent = parents.get(module)
        if (
          !parent ||
          !checkPermission(parent.resource, "read").allowed ||
          !checkPermission(permission.resource, permission.action).allowed ||
          (permission.action !== "read" &&
            checkPermission(permission.resource, "read").rule?.effect === "deny")
        )
          return []
        const [label, keywords] = queueLabels[key]
        return [
          {
            ...parent,
            key,
            href,
            label: t(`workspace.queues.${key}`, { defaultValue: label }),
            keywords,
          },
        ]
      })
    : []
  const packs = useCompanyVerticalPacks(
    activeCompanyId ? BigInt(activeCompanyId) : 0n,
    links.some(({ key }) => key === "deliveryExceptions"),
  )
  const distributorEnabled =
    packs.isSuccess &&
    packs.data.some(
      (pack) =>
        String(pack.companyId) === String(activeCompanyId) &&
        pack.packKey === "distributor_wholesaler" &&
        pack.enabled,
    )
  return links.filter(({ key }) => key !== "deliveryExceptions" || distributorEnabled)
}
