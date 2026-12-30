"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { AlertTriangle, CheckCircle2, FileCheck2, ShieldAlert } from "lucide-react"
import { Badge } from "../components/badge"
import { Button } from "../components/button"
import { Input } from "../components/input"
import {
  canLinkAttachmentToClosing,
  type AttachmentRecord,
  type ClosingDiscrepancyEntry,
  type OutboundReceiptRecord,
  type ReviewedFollowUpDraft,
} from "./whatsapp-closing-model"

export interface WhatsAppClosingPanelProps {
  readonly organizationId: string
  readonly companyId: string
  readonly attachments: readonly AttachmentRecord[]
  readonly quarantinedReceipts: readonly OutboundReceiptRecord[]
  readonly followUps: readonly ReviewedFollowUpDraft[]
  readonly closingEntries: readonly ClosingDiscrepancyEntry[]
  readonly onReviewAttachment?: (
    attachmentId: string,
    expectedRevision: number,
    decision: "approve" | "reject",
    reason: string,
  ) => void | Promise<void>
  readonly onReconcileReceipt?: (
    effectKey: string,
    decision: "confirmed_delivered" | "confirmed_not_sent",
    reason: string,
    providerMessageId?: string,
  ) => void | Promise<void>
  readonly onPrepareFollowUp?: (draft: ReviewedFollowUpDraft) => void | Promise<void>
}

export function WhatsAppClosingPanel({
  organizationId,
  companyId,
  attachments,
  quarantinedReceipts,
  followUps,
  closingEntries,
  onReviewAttachment,
  onReconcileReceipt,
  onPrepareFollowUp,
}: WhatsAppClosingPanelProps) {
  const { t } = useTranslation()
  const [reviewReasons, setReviewReasons] = useState<Readonly<Record<string, string>>>({})
  const [reconcileReasons, setReconcileReasons] = useState<Readonly<Record<string, string>>>({})
  const [providerIds, setProviderIds] = useState<Readonly<Record<string, string>>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)

  async function runAction(key: string, action: () => void | Promise<void>) {
    if (busyKey !== null) return
    setBusyKey(key)
    try {
      await action()
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="space-y-6 text-sm" data-testid="whatsapp-closing-panel">
      <section className="space-y-3 rounded-(--panel-radius) border border-border p-(--panel-padding)">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 text-warning" />
            {t("messages.whatsapp.quarantinedReceipts.title", {
              defaultValue: "Quarantined & uncertain receipts",
            })}
          </h3>
          <Badge variant={quarantinedReceipts.length > 0 ? "warning" : "secondary"}>
            {quarantinedReceipts.length}
          </Badge>
        </div>
        {quarantinedReceipts.length === 0 ? (
          <p className="text-muted-foreground">
            {t("messages.whatsapp.quarantinedReceipts.empty", {
              defaultValue: "No uncertain outbound receipts require reconciliation.",
            })}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {quarantinedReceipts.map((receipt) => {
              const reason = reconcileReasons[receipt.effectKey] ?? ""
              const providerId = providerIds[receipt.effectKey] ?? ""
              return (
                <li key={receipt.effectKey} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {t("messages.whatsapp.quarantinedReceipts.recipient", {
                        defaultValue: "Recipient •••{{last4}}",
                        last4: receipt.recipientDigits.slice(-4),
                      })}
                    </span>
                    <Badge variant="warning">
                      {t("messages.whatsapp.quarantinedReceipts.noAutoRetry", {
                        defaultValue: "Quarantined — auto-resend blocked",
                      })}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {receipt.quarantineReason ?? "uncertain_delivery"}
                  </p>
                  <p className="rounded-(--panel-radius) bg-muted p-2 text-xs">{receipt.body}</p>
                  {onReconcileReceipt ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={providerId}
                        onChange={(event) =>
                          setProviderIds((prev) => ({
                            ...prev,
                            [receipt.effectKey]: event.target.value,
                          }))
                        }
                        placeholder={t("messages.whatsapp.quarantinedReceipts.providerId", {
                          defaultValue: "Provider message ID (if delivered)",
                        })}
                        className="max-w-xs"
                      />
                      <Input
                        value={reason}
                        onChange={(event) =>
                          setReconcileReasons((prev) => ({
                            ...prev,
                            [receipt.effectKey]: event.target.value,
                          }))
                        }
                        placeholder={t("messages.whatsapp.quarantinedReceipts.reason", {
                          defaultValue: "Operator verification note",
                        })}
                        className="max-w-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyKey !== null || !reason.trim() || !providerId.trim()}
                        onClick={() =>
                          void runAction(`rec-del-${receipt.effectKey}`, () =>
                            onReconcileReceipt(
                              receipt.effectKey,
                              "confirmed_delivered",
                              reason.trim(),
                              providerId.trim(),
                            ),
                          )
                        }
                      >
                        {t("messages.whatsapp.quarantinedReceipts.markDelivered", {
                          defaultValue: "Confirm delivered",
                        })}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busyKey !== null || !reason.trim()}
                        onClick={() =>
                          void runAction(`rec-nosend-${receipt.effectKey}`, () =>
                            onReconcileReceipt(
                              receipt.effectKey,
                              "confirmed_not_sent",
                              reason.trim(),
                            ),
                          )
                        }
                      >
                        {t("messages.whatsapp.quarantinedReceipts.markNotSent", {
                          defaultValue: "Confirm not sent",
                        })}
                      </Button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-(--panel-radius) border border-border p-(--panel-padding)">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <FileCheck2 className="h-4 w-4 text-info" />
            {t("messages.whatsapp.attachments.title", {
              defaultValue: "Attachment quarantine & review gate",
            })}
          </h3>
          <Badge variant="secondary">{attachments.length}</Badge>
        </div>
        {attachments.length === 0 ? (
          <p className="text-muted-foreground">
            {t("messages.whatsapp.attachments.empty", {
              defaultValue: "No WhatsApp attachments awaiting review.",
            })}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {attachments.map((attachment) => {
              const gate = canLinkAttachmentToClosing(attachment, organizationId, companyId)
              const reason = reviewReasons[attachment.attachmentId] ?? ""
              return (
                <li key={attachment.attachmentId} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{attachment.fileName}</span>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={attachment.scanState === "clean" ? "success" : "destructive"}>
                        {attachment.scanState}
                      </Badge>
                      <Badge variant={gate.cleared ? "success" : "warning"}>
                        {gate.cleared
                          ? t("messages.whatsapp.attachments.cleared", {
                              defaultValue: "Cleared for closing link",
                            })
                          : t("messages.whatsapp.attachments.blocked", {
                              defaultValue: "Blocked from linking",
                            })}
                      </Badge>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {attachment.mimeType} · {attachment.sizeBytes} bytes · rev {attachment.revision}
                    {attachment.quarantineReason ? ` · ${attachment.quarantineReason}` : ""}
                  </p>
                  {attachment.reviewStatus === "quarantined" && onReviewAttachment ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={reason}
                        onChange={(event) =>
                          setReviewReasons((prev) => ({
                            ...prev,
                            [attachment.attachmentId]: event.target.value,
                          }))
                        }
                        placeholder={t("messages.whatsapp.attachments.reason", {
                          defaultValue: "Review decision reason",
                        })}
                        className="max-w-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          busyKey !== null ||
                          attachment.scanState !== "clean" ||
                          !reason.trim()
                        }
                        onClick={() =>
                          void runAction(`att-approve-${attachment.attachmentId}`, () =>
                            onReviewAttachment(
                              attachment.attachmentId,
                              attachment.revision,
                              "approve",
                              reason.trim(),
                            ),
                          )
                        }
                      >
                        {t("messages.whatsapp.attachments.approve", {
                          defaultValue: "Approve attachment",
                        })}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyKey !== null || !reason.trim()}
                        onClick={() =>
                          void runAction(`att-reject-${attachment.attachmentId}`, () =>
                            onReviewAttachment(
                              attachment.attachmentId,
                              attachment.revision,
                              "reject",
                              reason.trim(),
                            ),
                          )
                        }
                      >
                        {t("messages.whatsapp.attachments.reject", {
                          defaultValue: "Reject attachment",
                        })}
                      </Button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-(--panel-radius) border border-border p-(--panel-padding)">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 text-warning" />
            {t("messages.whatsapp.missingReports.title", {
              defaultValue: "Missing store/till report follow-ups",
            })}
          </h3>
          <Badge variant={followUps.length > 0 ? "warning" : "secondary"}>{followUps.length}</Badge>
        </div>
        {followUps.length === 0 ? (
          <p className="text-muted-foreground">
            {t("messages.whatsapp.missingReports.empty", {
              defaultValue: "All scheduled stores and tills have submitted daily reports.",
            })}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {followUps.map((draft) => (
              <li key={draft.followupKey} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {draft.templateParameters[0]} · {draft.templateParameters[1]} ({draft.businessDate})
                  </span>
                  <Badge variant={draft.canDispatchWhatsApp ? "info" : "destructive"}>
                    {draft.canDispatchWhatsApp
                      ? t("messages.whatsapp.missingReports.reviewReady", {
                          defaultValue: "Review required before send",
                        })
                      : draft.blockReason ?? "blocked"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("messages.whatsapp.missingReports.staff", {
                    defaultValue: "Accountable staff: {{name}}",
                    name: draft.accountableStaffName,
                  })}
                </p>
                <p className="rounded-(--panel-radius) bg-muted p-2 text-xs">{draft.renderedPreview}</p>
                {onPrepareFollowUp && draft.canDispatchWhatsApp ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction(`followup-${draft.followupKey}`, () =>
                        onPrepareFollowUp(draft),
                      )
                    }
                  >
                    {t("messages.whatsapp.missingReports.previewSend", {
                      defaultValue: "Open reviewed reply preview",
                    })}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-(--panel-radius) border border-border p-(--panel-padding)">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            {t("messages.whatsapp.closingBoard.title", {
              defaultValue: "Daily closing discrepancy board",
            })}
          </h3>
          <Badge variant="secondary">{closingEntries.length}</Badge>
        </div>
        {closingEntries.length === 0 ? (
          <p className="text-muted-foreground">
            {t("messages.whatsapp.closingBoard.empty", {
              defaultValue: "No closing discrepancies linked yet.",
            })}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {closingEntries.map((entry) => (
              <li key={entry.entryId} className="space-y-1.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {entry.storeName} · {entry.tillLabel} ({entry.businessDate})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant={entry.varianceMinor === 0 ? "success" : "destructive"}>
                      {entry.currencyCode} {entry.varianceMinor}
                    </Badge>
                    <Badge variant="secondary">
                      {entry.status} · rev {entry.revision}
                    </Badge>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("messages.whatsapp.closingBoard.attribution", {
                    defaultValue: "Accountable: {{staff}} · Source: {{channel}} ({{sourceId}})",
                    staff: entry.accountableStaffName,
                    channel: entry.sourceChannel,
                    sourceId: entry.sourceMessageId,
                  })}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("messages.whatsapp.closingBoard.revisions", {
                    defaultValue: "Revision history preserved: {{count}} entries",
                    count: entry.history.length,
                  })}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
