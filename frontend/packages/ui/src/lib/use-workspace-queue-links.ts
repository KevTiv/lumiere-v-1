"use client"

import { useMemo } from "react"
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

/** Hide company-specific actions while the session, membership or policy is changing. */
export function useWorkspaceScope() {
  const { permissionsReady, currentUser } = useRBAC()
  const { identity, organizationId, activeCompanyReady, activeCompanyId, companyIds } = useErpSession()
  const ready = permissionsReady === true && activeCompanyReady === true &&
    (!currentUser || currentUser.id === identity) && activeCompanyId != null && companyIds?.includes(activeCompanyId)
  return useMemo(() => {
    if (!ready || !identity || identity === "unknown" || !organizationId || !activeCompanyId) return null
    return { identity, organizationId, companyId: activeCompanyId }
  }, [ready, identity, organizationId, activeCompanyId])
}

/** Resolve shortcuts only where the native page, operation and company are available. */
export function useWorkspaceQueueLinks(groups: readonly NavGroup[], enabled = true) {
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const activeCompanyId = useWorkspaceScope()?.companyId
  const parents = new Map(groups.flatMap((group) => group.items.map((item) => [item.surfaceId, item])))
  const links = enabled && activeCompanyId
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
