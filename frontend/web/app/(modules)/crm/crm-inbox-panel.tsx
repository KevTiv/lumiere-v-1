"use client"

import { contactIdentityKind, contactVerificationState, crmConversationChannel } from "@lumiere/erp-shared/state-registry"
import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { MessageCircleIcon } from "lucide-react"

import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import {
  useAppendCrmConversationMessage,
  useOpenCrmConversation,
  useUpdateCrmConversation,
} from "@lumiere/query-hooks/hooks/crm"
import { apiFetch } from "@/lib/api-fetch"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { nullableBigIntU64 as asId, unwrapSome as optionValue } from "@lumiere/erp-shared/form-coercion"
import { mergeModuleStates, moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { crmInboxDelivery, crmInboxRowInScope, crmWhatsAppConversation, type InboxRow } from "./crm-inbox-delivery"
import { CrmInboxDeliveryStatus } from "./crm-inbox-delivery-status"
import { WhatsAppDispatchAction } from "./whatsapp-dispatch-action"
import { WhatsAppTriagePanel } from "./whatsapp-triage-panel"

type Row = InboxRow
type InboxResource = "crm-conversations" | "crm-conversation-messages" | "operational-messages" | "contact-phone-identities"

function useInboxRows(resource: InboxResource, organizationId: number, companyId: bigint, enabled: boolean) {
  const { identity } = useErpSession()
  return useQuery({
    queryKey: [resource, String(organizationId), "crm-inbox", String(companyId), identity],
    enabled: enabled && Boolean(identity),
    queryFn: async ({ signal }): Promise<Row[]> => {
      const response = await apiFetch(`/api/query/${resource}?companyId=${companyId}`, { signal, cache: "no-store" })
      if (!response.ok) throw Object.assign(new Error(resource), { status: response.status })
      const body = await response.json() as { data?: Row[] }
      if (!Array.isArray(body.data)) throw new Error(resource)
      return body.data
    },
  })
}

function isPhoneIdentityUsable(row: Row, contactId: bigint): boolean {
  if (asId(row.contactId ?? row.contact_id) !== contactId) return false
  if (optionValue(row.archivedAt ?? row.archived_at) != null) return false
  const kind = contactIdentityKind.id(row.kind)
  const state = contactVerificationState.id(row.verificationState ?? row.verification_state)
  return (kind === "WhatsApp" || kind === "Primary") && state !== undefined && state !== "OptedOut"
}

export interface CrmInboxPanelProps {
  organizationId: number
  contactId: bigint
  companyId: bigint
}

export function CrmInboxPanel(props: CrmInboxPanelProps) {
  const { identity, activeCompanyReady } = useErpSession()
  const { organizationId, companyId, contactId } = props
  return <ScopedCrmInboxPanel key={`${identity}:${organizationId}:${companyId}:${contactId}`} {...props} companyId={activeCompanyReady ? companyId : 0n} />
}

function ScopedCrmInboxPanel({ organizationId, companyId, contactId }: CrmInboxPanelProps) {
  const { t } = useTranslation()
  const organization = BigInt(organizationId)
  const scope = useMemo(() => ({ organizationId: organization, companyId, contactId }), [organization, companyId, contactId])
  const scopeReady = organization > 0n && companyId > 0n && contactId > 0n
  const conversationsQuery = useInboxRows("crm-conversations", organizationId, companyId, scopeReady)
  const messagesQuery = useInboxRows("crm-conversation-messages", organizationId, companyId, scopeReady)
  const phoneIdentitiesQuery = useInboxRows("contact-phone-identities", organizationId, companyId, scopeReady)
  const sourceState = mergeModuleStates([conversationsQuery, messagesQuery, phoneIdentitiesQuery].map(moduleQueryState))
  const ready = scopeReady && sourceState.status === "ready"
  const conversations = ready ? conversationsQuery.data ?? [] : []
  const messages = ready ? messagesQuery.data ?? [] : []
  const phoneIdentities = ready ? phoneIdentitiesQuery.data ?? [] : []
  const openConversation = useOpenCrmConversation(organization)
  const appendMessage = useAppendCrmConversationMessage(organization)
  const updateConversation = useUpdateCrmConversation(organization)
  const [body, setBody] = useState("")
  const [actionError, setActionError] = useState<string | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const submitting = useRef(false)
  const [readingActionResult, setReadingActionResult] = useState(false)
  const busy = openConversation.isPending || appendMessage.isPending || updateConversation.isPending || readingActionResult
  const runAction = async (action: () => Promise<unknown>) => {
    if (!ready || busy || submitting.current) return
    submitting.current = true
    setReadingActionResult(true)
    setActionError(null)
    try { await action() }
    catch (cause) {
      if (mounted.current) setActionError(cause instanceof Error ? cause.message : t("crm.inbox.actionFailed", { defaultValue: "The request failed. Your message has been retained." }))
    } finally {
      submitting.current = false
      if (mounted.current) setReadingActionResult(false)
    }
  }

  const conversation = useMemo(() => {
    const scoped = conversations.filter((row) => crmWhatsAppConversation(row, scope))
    return scoped.find((row) => row.status === "open")
      ?? scoped.find((row) => row.status === "snoozed")
      ?? scoped.find((row) => row.status === "closed")
      ?? null
  }, [conversations, scope])

  const conversationId = conversation ? asId(conversation.id) : null
  const accountId = conversation
    ? asId(conversation.providerAccountId ?? conversation.provider_account_id)
    : null
  const canCompose = conversation?.status === "open"
  const operationalQuery = useInboxRows("operational-messages", organizationId, companyId, ready && Boolean(conversationId))
  const operational = moduleQueryState(operationalQuery).status === "ready" ? operationalQuery.data ?? [] : []

  const phoneIdentityId = useMemo(() => {
    const candidates = phoneIdentities.filter((row) =>
      crmInboxRowInScope(row, scope) && isPhoneIdentityUsable(row, contactId),
    )
    const preferred = candidates.find((row) => Boolean(row.isPreferred ?? row.is_preferred))
    return preferred ? asId(preferred.id) : candidates[0] ? asId(candidates[0].id) : null
  }, [contactId, phoneIdentities, scope])

  const thread = useMemo(() => {
    if (!conversationId) return []
    return messages.filter(
      (row) => crmInboxRowInScope(row, scope)
        && asId(row.conversationId ?? row.conversation_id) === conversationId,
    ).sort((left, right) => {
      const a = asId(left.id) ?? 0n
      const b = asId(right.id) ?? 0n
      return a < b ? -1 : a > b ? 1 : 0
    })
  }, [messages, conversationId, scope])

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("crm.inbox.title", "WhatsApp inbox")}</CardTitle>
        <CardDescription>
          {t(
            "crm.whatsapp.description",
            "Queue a message, review its exact recipient and content, then confirm provider sending.",
          )}
        </CardDescription>
        <CardAction className="flex flex-wrap gap-2">
          {!conversation ? (
            <Button
              size="sm"
              disabled={!ready || busy || phoneIdentityId == null}
              onClick={() =>
                void runAction(async () => {
                  await openConversation.mutateAsync({
                    contactId,
                    channel: { tag: "WhatsApp" },
                    phoneIdentityId: phoneIdentityId ?? undefined,
                    externalThreadId: undefined,
                    assignedUserId: undefined,
                    metadata: undefined,
                  })
                  if (mounted.current) await conversationsQuery.refetch()
                })
              }
            >
              {t("crm.inbox.open", "Open thread")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={!ready || busy || !conversationId}
              onClick={() =>
                conversationId &&
                void runAction(async () => {
                  await updateConversation.mutateAsync({
                    conversationId,
                    params: {
                      status: canCompose ? "closed" : "open",
                      assignedUserId: undefined,
                      externalThreadId: undefined,
                      metadata: undefined,
                    },
                  })
                  if (mounted.current) await conversationsQuery.refetch()
                })
              }
            >
              {canCompose ? t("crm.inbox.close", "Close") : t("crm.whatsapp.reopen", "Reopen thread")}
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="min-w-0 space-y-4">
        <ModuleDataNotice state={sourceState} />
        {actionError ? <p role="alert" className="text-sm text-destructive">{actionError}</p> : null}
        {sourceState.status === "loading" ? (
          <p className="text-muted-foreground text-sm">{t("common.loading", "Loading…")}</p>
        ) : !ready ? null : !conversation || !conversationId ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessageCircleIcon />
              </EmptyMedia>
              <EmptyTitle>{t("crm.inbox.emptyTitle", "No open conversation")}</EmptyTitle>
              <EmptyDescription>
                {phoneIdentityId == null
                  ? t("crm.inbox.phoneRequired", { defaultValue: "Add an eligible WhatsApp phone identity to this contact before opening a thread." })
                  : t("crm.inbox.emptyDescription", "Open a WhatsApp thread for this contact.")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary">{crmConversationChannel.id(conversation.channel) ?? "—"}</Badge>
              <Badge variant="outline">{String(conversation.status)}</Badge>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={conversationsQuery.isFetching || messagesQuery.isFetching || operationalQuery.isFetching}
                onClick={() => { void conversationsQuery.refetch(); void messagesQuery.refetch(); void operationalQuery.refetch() }}
              >
                {t("crm.inbox.delivery.refresh")}
              </Button>
              {conversation.lastPreview || conversation.last_preview ? (
                <span className="min-w-0 truncate text-muted-foreground">
                  {String(optionValue(conversation.lastPreview ?? conversation.last_preview) ?? "")}
                </span>
              ) : null}
            </div>
            <ul aria-live="polite" className="max-h-[36rem] min-w-0 space-y-2 overflow-y-auto">
              {thread.map((msg) => {
                const delivery = msg.direction === "outbound"
                  ? crmInboxDelivery(msg, conversation, messages, operational, scope)
                  : null
                return (
                  <li
                    key={String(msg.id)}
                    className="min-w-0 rounded-(--panel-radius) bg-muted/30 px-3 py-2 text-sm"
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{String(msg.direction)}</Badge>
                      {!delivery && <span className="text-xs text-muted-foreground">{String(msg.status)}</span>}
                    </div>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{String(msg.body ?? "")}</p>
                    {delivery && <CrmInboxDeliveryStatus delivery={delivery} />}
                    {canCompose && delivery?.status === "queued" && delivery.reviewable && (
                      <WhatsAppDispatchAction
                        key={String(accountId)}
                        companyId={String(companyId)}
                        messageId={String(msg.id)}
                        onUseTemplate={setBody}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
            {canCompose && (
              <div className="space-y-2">
                <Label htmlFor={`crm-inbox-body-${contactId}`}>
                  {t("crm.inbox.compose", "Outbound message")}
                </Label>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Input
                    id={`crm-inbox-body-${contactId}`}
                    value={body}
                    className="min-w-0 flex-1"
                    maxLength={4000}
                    onChange={(event) => setBody(event.target.value)}
                    placeholder={t("crm.inbox.placeholder", "Type a message…")}
                  />
                  <Button
                    size="sm"
                    aria-label={t("crm.inbox.queueMessage", { defaultValue: "Queue message" })}
                    disabled={!ready || !body.trim() || busy}
                    onClick={() => {
                      const submittedBody = body.trim()
                      void runAction(async () => {
                        await appendMessage.mutateAsync({
                          conversationId,
                          params: {
                            direction: "outbound",
                            body: submittedBody,
                            status: "queued",
                            providerMessageId: undefined,
                            operationalMessageId: undefined,
                            metadata: undefined,
                          },
                        })
                        if (mounted.current) {
                          setBody((current) => current.trim() === submittedBody ? "" : current)
                          await Promise.all([conversationsQuery.refetch(), messagesQuery.refetch(), operationalQuery.refetch()])
                        }
                      })
                    }}
                  >
                    {t("crm.whatsapp.queueForReview", "Queue for review")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "crm.whatsapp.queueNotice",
                    "Queueing does not send a WhatsApp message. A connected sender, recorded consent and a separate confirmation are required.",
                  )}
                </p>
              </div>
            )}
            {accountId != null && accountId > 0n && (
              <WhatsAppTriagePanel
                key={String(accountId)}
                companyId={String(companyId)}
                accountId={String(accountId)}
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
