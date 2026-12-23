"use client"

import { useId } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { parseStrictU64, unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { HistoryFieldDiff, type HistoryDiffValue } from "@lumiere/ui/entity-views/history-field-diff"
import { Button } from "@lumiere/ui/components/button"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import type { MessageRecordChoice } from "./message-record-choice"
import type { HistoryModule, HistoryStatus, Proposal } from "./whatsapp-history-types"

interface ContactProjection {
  id?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
  displayName?: unknown
  display_name?: unknown
  name?: unknown
  deletedAt?: unknown
  deleted_at?: unknown
  mergeTargetId?: unknown
  merge_target_id?: unknown
}

function absent(value: unknown) {
  return value == null || (typeof value === "object" && Object.hasOwn(value, "none"))
}

export interface HistoryContact {
  value: string
  label: string
  name: string
}

/** Intersect reviewed record choices with active, named, company-bound contacts. */
export function namedCompanyContacts(
  rows: readonly ContactProjection[],
  choices: readonly MessageRecordChoice[],
  organization: number,
  company: number,
): HistoryContact[] {
  const names = new Map<string, string>()
  if (![organization, company].every(id => Number.isSafeInteger(id) && id > 0)) return []
  for (const row of rows) {
    if (parseStrictU64(row.organizationId ?? row.organization_id) !== BigInt(organization) ||
        parseStrictU64(row.companyId ?? row.company_id) !== BigInt(company) ||
        !absent(row.deletedAt ?? row.deleted_at) || !absent(row.mergeTargetId ?? row.merge_target_id)) continue
    const id = parseStrictU64(row.id)
    const name = [row.displayName ?? row.display_name, row.name].map(unwrapSome)
      .find((item): item is string => typeof item === "string" && Boolean(item.trim()))
    if (id && name) names.set(String(id), name.trim())
  }
  return choices.flatMap(choice => {
    const name = names.get(choice.resId)
    return choice.model === "contact" && name ? [{ value: choice.resId, label: choice.label, name }] : []
  })
}

interface PagerProps {
  page: number
  hasNext: boolean
  change: (page: number) => void
}

export function HistoryPager({ page, hasNext, change }: PagerProps) {
  const { t } = useTranslation()
  if (!page && !hasNext) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" size="sm" disabled={!page} onClick={() => change(page - 1)}>
        <ChevronLeft />{t("messages.history.previous", { defaultValue: "Previous page" })}
      </Button>
      <span className="text-sm text-muted-foreground" aria-live="polite">
        {t("messages.history.page", { defaultValue: "Page {{number}}", number: page + 1 })}
      </span>
      <Button variant="outline" size="sm" disabled={!hasNext} onClick={() => change(page + 1)}>
        {t("messages.history.next", { defaultValue: "Next page" })}<ChevronRight />
      </Button>
    </div>
  )
}

interface SelectionProps {
  total: number
  fullPage: boolean
  disabled: boolean
  togglePage: () => void
  clear: () => void
}

export function HistorySelection({ total, fullPage, disabled, togglePage, clear }: SelectionProps) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={disabled && !fullPage} onClick={togglePage}>
        {fullPage ? t("messages.history.removePage", { defaultValue: "Deselect page" }) :
          t("messages.history.addPage", { defaultValue: "Select page" })}
      </Button>
      <span className="text-sm font-medium" role="status">
        {t("messages.history.selection", { defaultValue: "{{total}} selected", total })}
      </span>
      {total > 0 && <Button variant="ghost" size="sm" onClick={clear}>
        {t("messages.history.clear", { defaultValue: "Clear selection" })}
      </Button>}
    </div>
  )
}

export function useHistoryLabels() {
  const { t } = useTranslation()
  const modules: Record<HistoryModule, string> = {
    pos: t("messages.history.pos", { defaultValue: "POS cash count" }),
    inventory: t("messages.history.inventory", { defaultValue: "Inventory" }),
    purchasing: t("messages.history.purchasing", { defaultValue: "Purchasing" }),
    attendance: t("messages.history.attendance", { defaultValue: "Attendance" }),
    expense: t("messages.history.expense", { defaultValue: "Expense" }),
    payment: t("messages.history.payment", { defaultValue: "Payment" }),
    calendar: t("messages.history.calendar", { defaultValue: "Calendar" }),
    task: t("messages.history.task", { defaultValue: "Task" }),
    other: t("messages.history.other", { defaultValue: "Unclassified" }),
  }
  const statuses: Record<HistoryStatus, string> = {
    pending: t("messages.history.pending", { defaultValue: "Pending" }),
    approved: t("messages.history.approved", { defaultValue: "Approved" }),
    rejected: t("messages.history.rejected", { defaultValue: "Rejected" }),
    applied: t("messages.history.applied", { defaultValue: "Applied" }),
  }
  const fields: Record<keyof Proposal, string> = {
    module: t("messages.history.module", { defaultValue: "Destination" }),
    title: t("messages.history.title", { defaultValue: "Title" }),
    date: t("messages.history.date", { defaultValue: "Date" }),
    time: t("messages.history.time", { defaultValue: "Time" }),
    amount: t("messages.history.amount", { defaultValue: "Amount" }),
    currency: t("messages.history.currency", { defaultValue: "Currency" }),
    quantity: t("messages.history.quantity", { defaultValue: "Quantity" }),
    item: t("messages.history.item", { defaultValue: "Item" }),
    store: t("messages.history.store", { defaultValue: "Store" }),
    contactId: t("messages.history.contact", { defaultValue: "Contact" }),
    reference: t("messages.history.reference", { defaultValue: "Reference" }),
    notes: t("messages.history.notes", { defaultValue: "Notes" }),
  }
  return { modules, statuses, fields }
}

export function Choice<T extends string>({ label, value, options, onChange, empty, disabled }: {
  label: string
  value?: T
  options: Record<T, string>
  onChange: (choice: T) => void
  empty?: string
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const choices = Object.keys(options).map(key => ({ value: key, label: options[key as T] }))
  if (empty) choices.unshift({ value: "", label: empty })
  return (
    <div className="min-w-0 space-y-1">
      <label className="text-sm font-medium" htmlFor={id}>{label}</label>
      <RecordPicker id={id} value={value ?? ""} options={choices} onChange={choice => onChange(choice as T)}
        disabled={disabled} searchPlaceholder={t("messages.history.findOption", { defaultValue: "Find an option" })} />
    </div>
  )
}

export function ProposalSummary({ proposal, contacts, original }: {
  proposal: Proposal
  contacts: HistoryContact[]
  original?: Proposal
}) {
  const { t } = useTranslation()
  const { fields, modules } = useHistoryLabels()
  const keys = Object.keys(fields) as (keyof Proposal)[]
  const changed = keys.filter(key => original && original[key] !== proposal[key])

  function display(source: Proposal, key: keyof Proposal): HistoryDiffValue {
    if (key === "module") return { kind: "value", value: modules[source.module] }
    if (key === "contactId" && source.contactId) {
      const contact = contacts.find(item => item.value === source.contactId)
      return contact ? { kind: "value", value: contact.label } : { kind: "restricted" }
    }
    return { kind: "value", value: source[key] || null }
  }

  return (
    <>
      {original && (
        <HistoryFieldDiff
          beforeLabel={t("messages.history.currentDraft")}
          afterLabel={t("messages.history.proposed")}
          fields={changed.map(key => ({
            id: key,
            label: fields[key],
            before: display(original, key),
            after: display(proposal, key),
          }))}
        />
      )}
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {keys.map(key => {
          if (!proposal[key] || changed.includes(key)) return null
          const value = display(proposal, key)
          return (
            <div className="max-w-full wrap-anywhere" key={key}>
              <dt className="inline text-muted-foreground">{fields[key]} </dt>
              <dd className="inline whitespace-pre-wrap font-medium">
                {value.kind === "value" ? value.value : t("messages.history.contactUnavailable", { defaultValue: "Contact unavailable" })}
              </dd>
            </div>
          )
        })}
      </dl>
    </>
  )
}
