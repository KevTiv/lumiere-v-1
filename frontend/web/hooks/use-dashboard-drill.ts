"use client"

import { useMemo } from "react"
import { useRouter } from "next/navigation"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import type {
  ChartDrillScope,
  StoredDashboardDrillTarget,
} from "@lumiere/ui/lib/stored-dashboard-drill-target"

/** Reports and saved page placements must use the same authorized destination. */
export function useDashboardDrill(
  identity: string | null | undefined,
  organizationId: string,
  companyId: string | undefined,
) {
  const router = useRouter()
  const { checkPermission, permissionsReady } = useRBAC()
  return useMemo(() => {
    if (!identity || !companyId || permissionsReady === false) return {}
    const drillScope: ChartDrillScope = {
      identity,
      organizationId,
      companyId,
      canRead: (moduleId) => checkPermission(`module:${moduleId}`, "read").allowed,
    }
    return {
      drillScope,
      onDrillTarget: (target: StoredDashboardDrillTarget) => {
        if (drillScope.canRead(target.moduleId)) router.push(target.href)
      },
    }
  }, [identity, organizationId, companyId, permissionsReady, checkPermission, router])
}
