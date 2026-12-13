import type { TFunction } from "i18next"
import index from "./generated-state-labels.json"
import { fallbackLanguages, languageOptions, type SupportedLanguage } from "./languages"

interface Term {
  key: string
  translations: Partial<Record<SupportedLanguage, string>>
}
export interface GeneratedStateLabel extends Term {
  choice?: Term
  searchTerms?: Term[]
}
interface Evidence {
  key: string
  locale: SupportedLanguage
}
type Candidate<Id> = { id: Id; sources: Evidence[] }
export type StateLabelResolution<Id> = {
  field: string
  revision: string
  input: string
  candidates: Candidate<Id>[]
} & ({ kind: "matched"; id: Id } | { kind: "ambiguous" } | { kind: "unknown" })

function normalize(input: string) {
  return input.normalize("NFKC").trim().replace(/\s+/gu, " ").replace(/[’‘]/gu, "'").toLowerCase()
}

const allLanguages: readonly SupportedLanguage[] = [
  ...languageOptions.map(({ value }) => value),
  "rw-x-en",
  "rw-x-fr",
]

function localeChain(locale: SupportedLanguage) {
  const chain = new Set([locale])
  if (locale === "rw-x-en" || locale === "rw-x-fr") chain.add("rw")
  for (const fallback of fallbackLanguages(locale)) chain.add(fallback)
  return chain
}

function defineLabels<Id extends string>({
  field,
  revision,
  labels,
}: {
  field: string
  revision: string
  labels: Record<Id, GeneratedStateLabel>
}) {
  const ids = Object.keys(labels) as Id[]
  const indexes = new Map<SupportedLanguage, Map<string, (Evidence & { id: Id })[]>>()

  function indexFor(language: SupportedLanguage) {
    const cached = indexes.get(language)
    if (cached) return cached
    const index = new Map<string, (Evidence & { id: Id })[]>()
    const chain = localeChain(language)
    for (const id of ids) {
      const label = labels[id]
      for (const term of [label, label.choice, ...(label.searchTerms ?? [])]) {
        if (!term) continue
        for (const locale of chain) {
          const text = term.translations[locale]
          if (!text) continue
          const key = normalize(text)
          const entries = index.get(key) ?? []
          entries.push({ id, locale, key: term.key })
          index.set(key, entries)
          break
        }
      }
    }
    indexes.set(language, index)
    return index
  }

  /** Resolve complete human labels only. Workflow state and permissions come from the server. */
  function resolve(input: string, languages: readonly SupportedLanguage[]): StateLabelResolution<Id> {
    const key = normalize(input)
    const matches = new Map<Id, Evidence[]>()
    for (const language of languages) {
      if (!allLanguages.includes(language)) continue
      for (const { id, locale, key: source } of indexFor(language).get(key) ?? []) {
        const sources = matches.get(id) ?? []
        if (!sources.some((item) => item.key === source && item.locale === locale)) {
          sources.push({ key: source, locale })
        }
        matches.set(id, sources)
      }
    }
    const candidates = Array.from(matches, ([id, sources]) => ({ id, sources }))
    const result = { field, revision, input, candidates }
    if (candidates.length === 1) return { ...result, kind: "matched", id: candidates[0]!.id }
    return { ...result, kind: candidates.length ? "ambiguous" : "unknown" }
  }

  /** Distinguish translated homonyms without losing either original searchable term. */
  function label(id: Id, t: TFunction): string {
    const { key, choice } = labels[id]
    const text = t(key)
    if (choice && ids.some((other) => other !== id && normalize(t(labels[other].key)) === normalize(text))) {
      return t(choice.key)
    }
    return text
  }

  const options = (t: TFunction) => ids.map((value) => ({ value, label: label(value, t) }))
  const badges = (t: TFunction) =>
    Object.fromEntries(ids.map((id) => [id, label(id, t)])) as Record<Id, string>
  /** Read-only search can show every matching state across languages, including homonyms. */
  const searchValues = (query: string) => resolve(query, allLanguages).candidates.map(({ id }) => id)
  return { field, revision, label, options, badges, resolve, searchValues }
}

export const accountPeriodLabels = defineLabels(index.domains.accountPeriodState)
export const accountBudgetLabels = defineLabels(index.domains.accountBudgetState)
export const accountAssetLabels = defineLabels(index.domains.accountAssetState)
export const accountPaymentLabels = defineLabels(index.domains.accountPaymentState)
export const paymentTransactionLabels = defineLabels(index.domains.paymentTransactionStatus)
export const paymentDirectionLabels = defineLabels(index.domains.paymentDirection)
export const paymentProviderCodeLabels = defineLabels(index.domains.paymentProviderCode)
export const accountMoveTypeLabels = defineLabels(index.domains.accountMoveType)
export const landedCostLabels = defineLabels(index.domains.landedCostState)
export const supplierIntakeLabels = defineLabels(index.domains.supplierIntakeState)
export const manufacturingWorkorderLabels = defineLabels(index.domains.manufacturingWorkorderState)
export const humanTaskLabels = defineLabels(index.domains.humanTaskStatus)
export const humanTaskAssignmentLabels = defineLabels(index.domains.humanTaskAssignment)
export const humanTaskDecisionLabels = defineLabels(index.domains.humanTaskDecision)
export const messageBatchLabels = defineLabels(index.domains.messageBatchStatus)
export const messageBatchChannelLabels = defineLabels(index.domains.messageBatchChannel)
export const operationalMessageLabels = defineLabels(index.domains.operationalMessageStatus)
export const operationalMessageChannelLabels = defineLabels(index.domains.operationalMessageChannel)
export const contactIdentityKindLabels = defineLabels(index.domains.contactIdentityKind)
export const contactVerificationLabels = defineLabels(index.domains.contactVerificationState)
export const crmConversationChannelLabels = defineLabels(index.domains.crmConversationChannel)
export const helpdeskTicketLabels = defineLabels(index.domains.helpdeskTicketState)
export const ticketPriorityLabels = defineLabels(index.domains.ticketPriority)
export const saleOrderLabels = defineLabels(index.domains.saleOrderState)
export const fiscalYearLabels = defineLabels(index.domains.fiscalYearState)
export const posOrderLabels = defineLabels(index.domains.posOrderState)
export const accountMoveLabels = defineLabels(index.domains.accountMoveState)
export const purchaseOrderLabels = defineLabels(index.domains.purchaseOrderState)
export const purchaseInvoiceLabels = defineLabels(index.domains.purchaseInvoiceStatus)
export const purchaseOrderLineLabels = defineLabels(index.domains.purchaseOrderLineState)
export const purchaseRequisitionLabels = defineLabels(index.domains.purchaseRequisitionState)
export const expenseLabels = defineLabels(index.domains.expenseState)
export const expenseSheetLabels = defineLabels(index.domains.expenseSheetState)
export const reportLabels = defineLabels(index.domains.reportState)
export const manufacturingOrderLabels = defineLabels(index.domains.manufacturingOrderState)
export const fleetVehicleLabels = defineLabels(index.domains.fleetVehicleStatus)
export const fleetInspectionLabels = defineLabels(index.domains.fleetInspectionOutcome)
export const hrLeaveLabels = defineLabels(index.domains.hrLeaveState)
export const hrContractLabels = defineLabels(index.domains.hrContractState)
export const hrPayslipLabels = defineLabels(index.domains.hrPayslipState)
export const projectTaskLabels = defineLabels(index.domains.projectTaskState)
export const workflowInstanceLabels = defineLabels(index.domains.workflowInstanceState)
export const workflowVersionLabels = defineLabels(index.domains.workflowVersionStatus)
