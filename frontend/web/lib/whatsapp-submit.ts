"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"
import { parseZonedCalendarInput } from "@lumiere/erp-shared/calendar-timezone"
import type { CreatePaymentParams } from "@lumiere/stdb/types"
import type { HistoryItem, Proposal } from "../app/(modules)/messages/whatsapp-history-types"
import { identityKey } from "../app/(modules)/crm/my-activities"
import { localCalendarDate } from "./calendar-event-range"

type Destination = "expense" | "attendance" | "payment"
type Scope = {
  module: Destination
  organizationId: bigint
  companyId: bigint
  identity: string | null
  allowed: boolean
  ids: string[]
}

export function inHistoryScope(item: HistoryItem, scope: Scope) {
  return scope.allowed && item.status === "approved" && item.proposal.module === scope.module
    && scope.ids.length === 1 && scope.ids[0] === item.id && /^[1-9]\d{0,18}$/.test(item.id)
    && scope.organizationId > 0n && item.organizationId === String(scope.organizationId)
    && scope.companyId > 0n && item.companyId === String(scope.companyId)
    && !!scope.identity && identityKey(scope.identity) === item.actorId
}

// Recheck the live account, company, permissions and URL after asynchronous
// handoff and preflight requests, even if an old dialog callback is still alive.
export function useHistoryGuard(scope: Omit<Scope, "ids">) {
  const router = useRouter()
  const ids = useSearchParams()?.getAll("whatsappHistory") ?? []
  const active = useRef(true)
  const live = useRef({ ...scope, ids })
  live.current = { ...scope, ids }
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const current = (item: HistoryItem) => active.current && inHistoryScope(item, live.current)
  const finish = (item: HistoryItem) => {
    if (!current(item)) return
    const url = new URL(window.location.href)
    if (url.searchParams.get("whatsappHistory") !== item.id) return
    url.searchParams.delete("whatsappHistory")
    router.replace(url.pathname + url.search + url.hash, { scroll: false })
  }
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const run = async (item: HistoryItem, operation: () => Promise<void>) => {
    if (saving.current || !current(item)) throw new Error("The report is unavailable.")
    saving.current = true
    setBusy(true)
    try { await operation() }
    finally { saving.current = false; setBusy(false) }
  }
  return { current, finish, busy, run }
}

export const historyMarker = (item: Pick<HistoryItem, "id">) => "whatsapp-history:" + item.id

function formAmount(value: string) {
  // Native accounting reducers use numbers. Never round a suggestion silently.
  const parsed = Number(value)
  if (!/^\d+(?:\.\d+)?$/.test(value) || parsed <= 0 || !Number.isSafeInteger(Math.trunc(parsed))) return ""
  const normalized = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value
  return String(parsed) === normalized ? value : ""
}

export function historyCurrencyMatches(p: Proposal, currencyId: bigint, codes: ReadonlyMap<string, string>) {
  return !!p.currency && codes.get(String(currencyId)) === p.currency
}

export function paymentDefaults(p: Proposal, currencies: readonly { value: string; label: string }[]) {
  const codes = currencies.filter(row => p.currency && row.label.startsWith(p.currency.toUpperCase() + " — "))
  return {
    amount: formAmount(p.amount), date: localCalendarDate(p.date) ? p.date : "", ref: p.reference.trim(),
    currencyId: codes.length === 1 ? codes[0]!.value : "",
    // The reporter may be a manager, not the counterparty. Require an explicit selection.
    partnerId: "", partnerType: "", paymentType: "", journalId: "",
  }
}

export function expenseDefaults(p: Proposal) {
  return {
    name: p.title.trim(), description: p.notes.trim(), date: localCalendarDate(p.date) ? p.date : "",
    totalAmount: formAmount(p.amount), employeeId: "", pricelistId: "",
    // The expense form multiplies unit price by quantity. Use the approved total once.
    quantity: "1",
  }
}

export function attendanceDefaults(p: Proposal) {
  const defaults = { employeeId: "", source: "import", checkIn: "", checkOut: "" }
  const timestamp = p.date + "T" + p.time
  if (!p.date || !p.time || !parseZonedCalendarInput(timestamp, Intl.DateTimeFormat().resolvedOptions().timeZone)) return defaults
  const label = p.title.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  if (/\b(?:absent[e]?|leave|hajafika|not|pas)\b/.test(label)) return defaults
  const start = /\b(?:check(?:ed)?[ -]?in|clock(?:ed)? in|arrived|arrivee?|shift started|(?:nime|tume|ame)fika kazini)\b/.test(label)
  const stop = /\b(?:check(?:ed)?[ -]?out|clock(?:ed)? out|depart|shift ended|(?:nime|tume|ame)ondoka kazini)\b/.test(label)
  if (start !== stop) defaults[start ? "checkIn" : "checkOut"] = timestamp
  return defaults
}

type Attendance = { employeeId: bigint; source: string; checkIn: unknown; checkOut?: unknown }
type Target = { module: "attendance"; params: Attendance } | { module: "payment"; params: CreatePaymentParams }
type Row = {
  id?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
  source?: unknown
  employeeId?: unknown
  employee_id?: unknown
  checkIn?: unknown
  check_in?: unknown
  checkOut?: unknown
  check_out?: unknown
  createUid?: unknown
  create_uid?: unknown
  partnerId?: unknown
  partner_id?: unknown
  currencyId?: unknown
  currency_id?: unknown
  journalId?: unknown
  journal_id?: unknown
  paymentType?: unknown
  payment_type?: unknown
  partnerType?: unknown
  partner_type?: unknown
  amount?: unknown
  date?: unknown
  ref?: unknown
  ref_?: unknown
  memo?: unknown
}

function variant(value: unknown) {
  return value && typeof value === "object" && "tag" in value ? value.tag : value
}

function matches(row: Row, item: HistoryItem, target: Target) {
  if (target.module === "attendance") {
    const { employeeId, source, checkIn, checkOut } = target.params
    const end = unwrapSome(row.checkOut ?? row.check_out)
    return row.source === source && source === historyMarker(item)
      && parseStrictU64(row.employeeId ?? row.employee_id) === employeeId
      && stbTimestampMicros(checkIn) !== null && stbTimestampMicros(row.checkIn ?? row.check_in) === stbTimestampMicros(checkIn)
      && (checkOut == null ? end == null : stbTimestampMicros(checkOut) !== null && stbTimestampMicros(end) === stbTimestampMicros(checkOut))
  }
  const p = target.params
  return identityKey(row.createUid ?? row.create_uid) === item.actorId
    && parseStrictU64(row.partnerId ?? row.partner_id) === p.partnerId
    && parseStrictU64(row.currencyId ?? row.currency_id) === p.currencyId
    && parseStrictU64(row.journalId ?? row.journal_id) === p.journalId
    && variant(row.paymentType ?? row.payment_type) === p.paymentType.tag
    && variant(row.partnerType ?? row.partner_type) === p.partnerType.tag
    && row.amount === p.amount && stbTimestampMicros(p.date) !== null && stbTimestampMicros(row.date) === stbTimestampMicros(p.date)
    && (unwrapSome(row.ref ?? row.ref_) ?? "") === (p.ref ?? "")
    && (unwrapSome(row.memo) ?? "") === (p.memo ?? "")
}

// These reducers return void. Only a single matching, newly visible record can
// confirm a save. Once the write succeeds a failed link must never retry it.
export async function saveHistoryEntry(options: {
  item: HistoryItem
  target: Target
  current: (item: HistoryItem) => boolean
  read: () => Promise<readonly Row[]>
  verify: (item: HistoryItem) => Promise<void>
  create: () => Promise<void>
  receipt: (item: HistoryItem, id: bigint) => Promise<void>
}) {
  const { item, target, current } = options
  const scoped = (row: Row) => String(parseStrictU64(row.organizationId ?? row.organization_id)) === item.organizationId
    && String(parseStrictU64(row.companyId ?? row.company_id)) === item.companyId
  if (item.proposal.module !== target.module || !current(item)) throw new Error("The report is unavailable.")
  const existing = (await options.read()).filter(scoped)
  const before = new Set(existing.map(row => String(row.id)))
  if (target.module === "attendance" && existing.some(row => row.source === historyMarker(item) ||
    (parseStrictU64(row.employeeId ?? row.employee_id) === target.params.employeeId &&
      stbTimestampMicros(row.checkIn ?? row.check_in) === stbTimestampMicros(target.params.checkIn)))) {
    throw new Error("An attendance record already exists. Check the original punch before continuing.")
  }
  await options.verify(item)
  if (!current(item)) throw new Error("The report is unavailable.")
  await options.create()
  try {
    if (!current(item)) return false
    const rows = (await options.read()).filter(row => scoped(row) && !before.has(String(row.id)) && matches(row, item, target))
    const id = rows.length === 1 && parseStrictU64(rows[0]!.id)
    if (!id || !current(item)) return false
    await options.receipt(item, id)
    return true
  } catch {
    return false
  }
}
