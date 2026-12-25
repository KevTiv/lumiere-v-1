"use client"

import { MessageSquare } from "lucide-react"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { assistantRecordQuestion } from "@lumiere/query-hooks/assistant-actions"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { assistantAllows, canAskAboutRecord } from "@/lib/assistant-permissions"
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
  const { activeCompanyReady, organizationId, identity } = useErpSession()
  const company = useOperatingCompanyId(organizationId)
  const allows = assistantAllows(useRBAC(), identity)
  if (!activeCompanyReady) return null
  const selection = assistantRecordQuestion(
    actionKey,
    { id: recordId, companyId },
    company,
    allows,
    distributorEnabled,
  )
  if (!selection) return null
  return (
    <RecordQuestionButton
      entityType={selection.entityType}
      recordId={selection.entityId}
      label={label}
      activeTab={activeTab ?? selection.activeTab ?? "dashboard"}
      closeRecord={closeRecord}
    />
  )
}

type RecordQuestionProps = {
  entityType: string
  recordId: unknown
  label: string
  activeTab: string
  closeRecord?: () => void
}

export function AskAboutRecordButton(props: RecordQuestionProps) {
  const { activeCompanyReady, identity } = useErpSession()
  const allows = assistantAllows(useRBAC(), identity)
  if (!activeCompanyReady || !canAskAboutRecord(props.entityType, allows)) return null
  return <RecordQuestionButton {...props} />
}

function RecordQuestionButton({
  entityType, recordId, label, activeTab, closeRecord,
}: RecordQuestionProps) {
  const { t } = useTranslation()
  const openChat = useOpenErpAiChat()
  const id = parseRecordId(recordId)
  if (!id) return null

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
      <MessageSquare className="size-4" aria-hidden="true" />
      {t("aiChat.workspace.askAboutRecord", { defaultValue: "Ask Lumière" })}
    </Button>
  )
}
