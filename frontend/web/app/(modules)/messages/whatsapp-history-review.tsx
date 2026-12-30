"use client"

import { useId, useState } from "react"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { ArrowRight } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { Textarea } from "@lumiere/ui/components/textarea"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { WhatsAppLocalSuggestion } from "./whatsapp-local-suggestion"
import { historyAudit, historyHref } from "./whatsapp-history-api"
import { ReceiptEvidence, ReceiptStatus, cleared } from "./whatsapp-history-receipt"
import type { HistoryEvent, HistoryItem, HistoryReview, HistoryScope, Proposal } from "./whatsapp-history-types"
import { Choice, ProposalSummary, useHistoryLabels, type HistoryContact } from "./whatsapp-history-controls"

interface RecordProps {
  scope: HistoryScope
  contacts: HistoryContact[]
  item: HistoryItem
}

function Audit({ scope, item, contacts }: RecordProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const audit = useQuery({
    queryKey: ["history-audit", scope, item.id, item.revision],
    queryFn: () => historyAudit(scope, item.id),
    enabled: open, gcTime: 0, retry: false,
  })
  const actions: Record<HistoryEvent["action"], string> = {
    import: t("messages.history.imported", { defaultValue: "Imported" }),
    edit: t("messages.history.edited", { defaultValue: "Corrected" }),
    approve: t("messages.history.approved", { defaultValue: "Approved" }),
    reject: t("messages.history.rejected", { defaultValue: "Rejected" }),
    reopen: t("messages.history.reopened", { defaultValue: "Reopened" }),
    apply: t("messages.history.applied", { defaultValue: "Applied" }),
  }
  return (
    <div>
      <Button variant="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("messages.history.audit", { defaultValue: "Review log" })}
      </Button>
      {open && (audit.isError ? <p role="alert">{t("messages.history.auditFailed", { defaultValue: "Review log unavailable." })}</p> :
        audit.data ? <ol className="divide-y">
          {audit.data.map(event => (
            <li className="space-y-1 py-2" key={event.revision}>
              <p>{actions[event.action]} · {new Date(event.at).toLocaleString()} · {event.actorId.slice(-8)}</p>
              <p className="whitespace-pre-wrap">{event.reason}</p>
              <ProposalSummary proposal={event.proposal} contacts={contacts} />
            </li>
          ))}
        </ol> : <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>)}
    </div>
  )
}

export function HistoryHandoff({ item }: { item: HistoryItem }) {
  const { t } = useTranslation()
  const { modules } = useHistoryLabels()
  if (item.status !== "approved" || item.appliedId || !cleared(item)) return null
  const href = historyHref(item)
  if (!href) return null
  return (
    <Link href={href} prefetch={false} className="inline-flex items-center gap-1 font-medium underline underline-offset-2">
      {t("messages.history.handoff", { defaultValue: "Continue in {{module}}", module: modules[item.proposal.module] })}
      <ArrowRight className="size-4" />
    </Link>
  )
}

function ProposalEditor({ proposal, sender, contacts, change }: {
  proposal: Proposal
  sender: string
  contacts: HistoryContact[]
  change: (proposal: Proposal) => void
}) {
  const { t } = useTranslation()
  const { fields, modules } = useHistoryLabels()
  const picker = useId()
  const matches = contacts.filter(item => item.name.trim().toLowerCase() === sender.trim().toLowerCase())
  const match = matches.length === 1 ? matches[0] : undefined
  const update = (key: keyof Proposal, value: string) => change({ ...proposal, [key]: value })
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Choice label={fields.module} value={proposal.module} options={modules} onChange={value => update("module", value)} />
      {(["title", "date", "time", "amount", "currency", "quantity", "item", "store", "reference"] as const).map(key => (
        <label key={key} className="min-w-0 space-y-1">
          <span className="font-medium">{fields[key]}</span>
          <Input type={key === "date" || key === "time" ? key : "text"}
            inputMode={key === "amount" || key === "quantity" ? "decimal" : undefined}
            maxLength={key === "title" ? 160 : key === "currency" ? 3 : 120} value={proposal[key]} autoComplete="off"
            onChange={event => update(key, key === "currency" ? event.target.value.toUpperCase() : event.target.value)} />
        </label>
      ))}
      <div className="min-w-0 space-y-1 sm:col-span-2">
        <label className="font-medium" htmlFor={picker}>{fields.contactId}</label>
        <RecordPicker id={picker} value={proposal.contactId} onChange={value => update("contactId", value)}
          options={[{ value: "", label: t("messages.history.noContact", { defaultValue: "No linked contact" }) }, ...contacts]}
          unavailableLabel={() => t("messages.history.contactUnavailable", { defaultValue: "Contact unavailable" })}
          searchPlaceholder={t("messages.history.findContact", { defaultValue: "Find a company contact" })} />
        {match && !proposal.contactId && <Button variant="link" size="sm" className="h-auto whitespace-normal" onClick={() => update("contactId", match.value)}>
          {t("messages.history.nameMatch", { defaultValue: "Use possible name match {{name}}", name: match.label })}
        </Button>}
      </div>
      <label className="space-y-1 sm:col-span-2 lg:col-span-3">
        <span className="font-medium">{fields.notes}</span>
        <Textarea variant="plain" maxLength={1000} value={proposal.notes} onChange={event => update("notes", event.target.value)} />
      </label>
    </div>
  )
}

function missingField(value: Proposal, contacts: HistoryContact[]): keyof Proposal | undefined {
  const decimal = /^\d{1,15}(?:\.\d{1,6})?$/
  const positive = (text: string) => decimal.test(text) && /[1-9]/.test(text)
  if (value.amount && !decimal.test(value.amount)) return "amount"
  if (value.quantity && !decimal.test(value.quantity)) return "quantity"
  if (value.currency && !/^[A-Z]{3}$/.test(value.currency)) return "currency"
  if (value.module === "other") return "module"
  if (!value.title.trim()) return "title"
  if (value.contactId && !contacts.some(item => item.value === value.contactId)) return "contactId"
  if (["pos", "expense", "payment"].includes(value.module)) {
    if (value.module === "pos" ? !decimal.test(value.amount) : !positive(value.amount)) return "amount"
    if (!/^[A-Z]{3}$/.test(value.currency)) return "currency"
  }
  if (value.module === "inventory" || value.module === "purchasing") {
    if (value.module === "inventory" ? !decimal.test(value.quantity) : !positive(value.quantity)) return "quantity"
    if (!value.item.trim()) return "item"
  }
  if ((value.module === "calendar" || value.module === "attendance") && !value.date) return "date"
}

interface ReviewProps {
  scope: HistoryScope
  items: HistoryItem[]
  contacts: HistoryContact[]
  canImport: boolean
  canApprove: boolean
  stale: boolean
  refresh: () => Promise<unknown>
  submit: (actions: HistoryReview[]) => void
}

export function HistoryReviewPanel({ scope, items, contacts, canImport, canApprove, stale, refresh, submit }: ReviewProps) {
  const { t } = useTranslation()
  const { fields, statuses } = useHistoryLabels()
  const single = items.length === 1 ? items[0] : undefined
  const [edited, setEdited] = useState<Proposal>()
  const [reason, setReason] = useState("")
  const [confirm, setConfirm] = useState<HistoryReview["action"]>()
  const pending = items.every(item => item.status === "pending")
  const editable = single && pending && (canApprove || (canImport && single.importedBy === scope.actorId))
  if (stale) return (
    <div className="space-y-2">
      <p role="alert">{t("messages.history.stale", { defaultValue: "A report changed. Check its current version before reviewing again." })}</p>
      {editable && edited && <>
        <p>{t("messages.history.unsavedDraft", { defaultValue: "Your changes are unsaved. Copy any values you need before going back." })}</p>
        <ProposalSummary proposal={edited} contacts={contacts} />
      </>}
    </div>
  )
  const reopen = canApprove && items.every(item => !item.appliedId && (item.status === "approved" || item.status === "rejected"))
  const showActions = Boolean(editable || (pending && canApprove) || reopen)
  const proposals = items.map(item => edited && single ? edited : item.proposal)
  const missing = proposals.map(proposal => missingField(proposal, contacts)).find(Boolean)
  const filesCleared = items.every(cleared)
  const actions: Record<HistoryReview["action"], string> = {
    edit: t("messages.history.save", { defaultValue: "Save correction" }),
    approve: single ? t("messages.history.approve", { defaultValue: "Approve" }) : t("messages.history.approveSelected", { defaultValue: "Approve selected" }),
    reject: single ? t("messages.history.reject", { defaultValue: "Reject" }) : t("messages.history.rejectSelected", { defaultValue: "Reject selected" }),
    reopen: t("messages.history.reopen", { defaultValue: "Reopen for review" }),
  }
  const enabled = {
    edit: editable && Boolean(edited),
    approve: pending && canApprove && !missing && filesCleared,
    reject: pending && canApprove,
    reopen,
  }
  function apply() {
    if (!confirm || !enabled[confirm] || !reason.trim()) return
    submit(items.map(item => ({
      id: item.id, revision: item.revision, reason: reason.trim(), action: confirm,
      ...(single && edited && (confirm === "approve" || confirm === "edit") ? { proposal: edited } : {}),
    })))
  }

  return (
    <div className="space-y-4">
      {single ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{statuses[single.status]}</h3>
            <HistoryHandoff item={single} />
          </div>
          <div className="space-y-2 rounded-(--panel-radius) border bg-muted/40 p-(--panel-padding)">
            <p className="font-medium">{single.source} · {single.sender} · {single.timestamp}</p>
            <p className="whitespace-pre-wrap" dir="auto">{single.text}</p>
            {single.attachment && (
              <ReceiptEvidence key={[single.id, single.attachment.scan, single.attachment.ocr, editable, confirm].join("/")}
                scope={scope} id={single.id} file={single.attachment} refresh={refresh}
                proposal={edited ?? single.proposal} onAccept={editable && !confirm ? setEdited : undefined} />
            )}
          </div>
          {single.reason && <p className="whitespace-pre-wrap">{single.reason}</p>}
          {editable && !confirm && <WhatsAppLocalSuggestion item={{ ...single, proposal: edited ?? single.proposal }} onAccept={setEdited} />}
          {editable && !confirm
            ? <ProposalEditor proposal={edited ?? single.proposal} sender={single.sender} contacts={contacts} change={setEdited} />
            : <ProposalSummary
                proposal={confirm === "reject" ? single.proposal : edited ?? single.proposal}
                original={edited && (confirm === "edit" || confirm === "approve") ? single.proposal : undefined}
                contacts={contacts}
              />}
          {!confirm && <Audit item={single} scope={scope} contacts={contacts} />}
        </>
      ) : (
        <ul className="max-h-80 divide-y overflow-auto rounded-(--panel-radius) border">
          {items.map(item => (
            <li key={item.id} className="space-y-2 px-(--panel-padding) py-(--item-padding)">
              <p className="font-medium">{item.source} · {item.sender} · {item.timestamp}</p>
              <p dir="auto" className="whitespace-pre-wrap">{item.text}</p>
              {item.attachment && <ReceiptStatus file={item.attachment} />}
              <ProposalSummary proposal={item.proposal} contacts={contacts} />
            </li>
          ))}
        </ul>
      )}
      {pending && !filesCleared && canApprove && (
        <p role="status">{t("messages.history.scanRequired", {
          defaultValue: "Approval requires a clean malware scan for every attachment. You can still reject the selection.",
        })}</p>
      )}
      {showActions && !confirm && (
        <>
          {pending && missing && canApprove && (
            <p className="text-sm text-muted-foreground">
              {t("messages.history.missing", { defaultValue: "Before approval, check the {{field}} field in each proposal.", field: fields[missing] })}
            </p>
          )}
          <label className="block space-y-1">
            <span className="font-medium">{t("messages.history.reason", { defaultValue: "Reason for this decision" })}</span>
            <Textarea variant="plain" maxLength={500} value={reason} onChange={event => setReason(event.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            {editable && <Button variant="outline" disabled={!reason.trim() || !enabled.edit} onClick={() => setConfirm("edit")}>{actions.edit}</Button>}
            {pending && canApprove && (
              <>
                <Button disabled={!reason.trim() || !enabled.approve} onClick={() => setConfirm("approve")}>{actions.approve}</Button>
                <Button disabled={!reason.trim()} variant="outline" onClick={() => setConfirm("reject")}>{actions.reject}</Button>
              </>
            )}
            {reopen && <Button variant="outline" disabled={!reason.trim()} onClick={() => setConfirm("reopen")}>{actions.reopen}</Button>}
          </div>
        </>
      )}
      {confirm && (
        <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
          <h3 className="font-semibold">{actions[confirm]} · {items.length}</h3>
          <p className="whitespace-pre-wrap">{reason}</p>
          {confirm === "approve" && <p>{t("messages.history.approvalScope", {
            defaultValue: "Check the sender and figures independently. Approval makes these proposals available for handoff and can suggest this contact or store for future reports from the same chat and sender. You will still need to complete the destination workflow.",
          })}</p>}
          {confirm === "reject" && edited && <p>{t("messages.history.rejectEdits", { defaultValue: "Rejection discards unsaved corrections." })}</p>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={!enabled[confirm]} onClick={apply}>{t("messages.history.confirm", { defaultValue: "Confirm decision" })}</Button>
            <Button variant="outline" onClick={() => setConfirm(undefined)}>{t("common.cancel", { defaultValue: "Cancel" })}</Button>
          </div>
        </div>
      )}
    </div>
  )
}
