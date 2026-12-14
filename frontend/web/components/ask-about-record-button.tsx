"use client"

import { Sparkles } from "lucide-react"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { assistantRecordQuestion } from "@lumiere/query-hooks/assistant-actions"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useOpenErpAiChat } from "@/lib/erp-ai-context"

/** A record question uses the same native read policy as its corresponding card. */
export function AskAboutWorkspaceRecord({
  actionKey,
  companyId,
  recordId,
  label,
  activeTab,
  closeRecord,
  distributorEnabled,
}: {
  actionKey: string
  companyId: unknown
  recordId: unknown
  label: string
  activeTab?: string
  closeRecord?: () => void
  distributorEnabled?: boolean
}) {
  const { activeCompanyReady, organizationId } = useErpSession()
  const company = useOperatingCompanyId(organizationId)
  const { checkPermission, permissionsReady } = useRBAC()
  if (!activeCompanyReady || !permissionsReady) return null
  const selection = assistantRecordQuestion(
    actionKey,
    { id: recordId, companyId },
    company,
    (resource, action) => checkPermission(resource, action).allowed,
    distributorEnabled,
  )
  if (!selection) return null
  return (
    <AskAboutRecordButton
      entityType={selection.entityType}
      recordId={selection.entityId}
      label={label}
      activeTab={activeTab ?? selection.activeTab ?? "dashboard"}
      closeRecord={closeRecord}
    />
  )
}

export function AskAboutRecordButton({
  entityType,
  recordId,
  label,
  activeTab,
  closeRecord,
}: {
  entityType: string
  recordId: unknown
  label: string
  activeTab: string
  closeRecord?: () => void
}) {
  const { t } = useTranslation()
  const openChat = useOpenErpAiChat()
  const id = parseStrictU64(recordId)
  if (id == null || id === 0n || id.toString() !== String(recordId)) return null

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => {
        closeRecord?.()
        openChat({
          selection: {
            entityType,
            entityId: id.toString(),
            activeTab,
            selectionSummary: label.trim() || `#${id}`,
          },
        })
      }}
    >
      <Sparkles className="size-4" aria-hidden="true" />
      {t("aiChat.workspace.askAboutRecord", { defaultValue: "Ask Lumière" })}
    </Button>
  )
}
