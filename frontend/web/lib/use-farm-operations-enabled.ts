"use client"

import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { farmOperationsAccess } from "./farm-operations-access"

export function useFarmOperationsAvailability(companyId: number | null | undefined) {
  const { activeCompanyReady } = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const canRead = permissionsReady === true && checkPermission("farm_batch", "read").allowed
  const status = farmOperationsAccess({
    companyReady: activeCompanyReady === true,
    companyId,
    permissionsReady: permissionsReady === true,
    canRead,
  })
  return { enabled: status === "enabled", status }
}

export function useFarmOperationsEnabled(companyId: number | null | undefined): boolean {
  return useFarmOperationsAvailability(companyId).enabled
}
