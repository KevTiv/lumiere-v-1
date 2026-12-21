"use client"

import { useRef, useState } from "react"
import { z } from "zod"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import { Button } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { WhatsAppDispatchAction } from "../app/(modules)/crm/whatsapp-dispatch-action"
import { whatsappRequest } from "../lib/whatsapp-dispatch"

interface Props {
  kind: "warehouse" | "task"
  id: string
  organizationId: string
  companyId: string
}

const receipt = z.object({
  messageId: z.string().regex(/^[1-9]\d*$/),
  companyId: z.string(),
  body: z.string().min(1).max(4000),
})

export function WhatsAppReviewReminder(props: Props) {
  const session = useErpSession()
  const actor = identityHex(session.identity)
  const { checkPermission, permissionsReady } = useRBAC()
  if (
    !actor ||
    !session.activeCompanyReady ||
    String(session.activeCompanyId) !== props.companyId ||
    String(session.organizationId) !== props.organizationId ||
    !permissionsReady ||
    !checkPermission("operational_message", "read").allowed ||
    !checkPermission("operational_message", "write").allowed
  ) {
    return null
  }

  return (
    <ScopedReminder
      key={[actor, props.organizationId, props.companyId, props.kind, props.id].join(":")}
      {...props}
      expectedActor={actor}
    />
  )
}

function ScopedReminder({
  kind,
  id,
  companyId,
  organizationId,
  expectedActor,
}: Props & { expectedActor: string }) {
  const { t } = useTranslation()
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  const [queued, setQueued] = useState<z.infer<typeof receipt>>()

  async function queue() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFailure(false)
    try {
      const row = await whatsappRequest(
        `/api/whatsapp/reminders/${kind}/${encodeURIComponent(id)}`,
        receipt,
        {
          method: "POST",
          body: JSON.stringify({ organizationId, companyId, expectedActor }),
        },
      )
      if (row.companyId !== companyId) throw new Error("Company mismatch")
      setQueued(row)
    } catch {
      setFailure(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <div className="min-w-0 space-y-2">
      {queued ? (
        <WhatsAppDispatchAction
          companyId={companyId}
          messageId={queued.messageId}
          expectedBody={queued.body}
        />
      ) : (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void queue()}>
          {t("crm.whatsapp.queueReminder")}
        </Button>
      )}
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {t("crm.whatsapp.reminderUnavailable")}
        </p>
      )}
    </div>
  )
}
