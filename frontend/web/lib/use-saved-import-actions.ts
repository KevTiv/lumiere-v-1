"use client"

import { useCallback } from "react"
import { useRouter } from "next/navigation"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import type { SubmittedRowEntity } from "@lumiere/query-hooks/hooks/csv-import-request"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { savedImportActions } from "./saved-import-intake-navigation"

export function useSavedImportActions(
  organizationId: number,
  companyId: bigint,
) {
  const router = useRouter()
  const session = useErpSession()
  const { t } = useTranslation()
  const { checkPermission, permissionsReady } = useRBAC()
  const ready =
    permissionsReady === true &&
    session.activeCompanyReady === true &&
    session.organizationId === organizationId &&
    companyId > 0n

  return useCallback(
    (entity: SubmittedRowEntity) =>
      savedImportActions(
        entity,
        ready,
        checkPermission,
        t("settings.importTask.start"),
        (href) => router.push(href),
      ),
    [ready, checkPermission, t, router],
  )
}
