"use client"

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { CreateManualAccountInvoiceParams } from "@lumiere/query-hooks/hooks/accounting"
import type { CanonicalRecordRef, OperationEffectOutcome } from "@lumiere/query-hooks/hooks/operation-effect"
import { toCreateManualAccountInvoiceParams } from "@lumiere/erp-shared/accounting-create-params"
import { useTranslation } from "@lumiere/i18n"
import { ChevronDown, Eye, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { isCustomField } from "../forms/config/types"
import { useFormConfiguration } from "../forms/hooks/use-form-config"
import { FinanceReviewWorkspace } from "../composed/finance-review-workspace"
import { formatInvoiceMoney, InvoiceDocument } from "./invoice-document"
import { computePaymentTermDueDate, type PaymentTermDueDateLine } from "./payment-term-due-date"
import { calendarDayKey } from "../lib/calendar-dates"
import { useUnsavedChangesGuard } from "../forms/use-unsaved-changes-guard"
import { parseInvoiceContent, parseInvoiceNotes, type InvoiceDocumentSnapshot, type InvoicePersonalizationProfile } from "@lumiere/erp-shared/invoice-personalization"
import type { ModuleDataState } from "../lib/module-data-state"
import { ModuleDataNotice } from "../pages/module-data-notice"
import { useConfirmDialog } from "../hooks/use-confirm-dialog"
import { DatePicker } from "@/components/ui/date-picker"
import { RecordPicker } from "../components/record-picker"
import type { SelectField } from "../lib/form-types"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible"
import { InvoiceCustomFieldInput } from "./invoice-custom-field-input"
import { runtimeCustomFieldCreateIssues } from "../forms/custom-field-create-admission"
import { invoiceCustomFieldError, invoiceCustomFieldSupported, invoiceCustomFieldMessages, type InvoiceCustomField, type InvoiceCustomValue } from "./invoice-custom-fields"
import { AssistantFormProposals } from "../components/assistant-form-proposals"

const emptyProfile: InvoicePersonalizationProfile = { logoUrl: "", accent: "teal", email: "", phone: "", website: "", notice: "", terms: "", paymentInstructions: "", footer: "" }
const emptySeller: InvoiceDocumentSnapshot["seller"] = { name: "", address: [], taxId: "", registrationNumber: "", email: "", phone: "", website: "" }
const emptyProfileVersions = { organization: null, company: null }
const contentFields = [
  { key: "notice", label: "Notice", limit: 2000 },
  { key: "terms", label: "Terms", limit: 8000 },
  { key: "paymentInstructions", label: "Payment instructions", limit: 4000 },
  { key: "footer", label: "Footer", limit: 2000 },
] as const
type ContentKey = typeof contentFields[number]["key"]

export interface ManualInvoiceOption { value: string; label: string }
export type ManualInvoicePaymentTermLine = PaymentTermDueDateLine
export interface ManualInvoicePaymentTermOption extends ManualInvoiceOption {
  lines?: readonly ManualInvoicePaymentTermLine[]
}
export interface ManualInvoiceJournalOption extends ManualInvoiceOption { currencyId: string; defaultAccountId?: string }
export interface ManualInvoiceCurrencyOption extends ManualInvoiceOption { code?: string }
export interface ManualInvoiceAccountOption extends ManualInvoiceOption { allowedJournalIds?: string[]; currencyId?: string }
export interface ManualInvoiceTaxOption extends ManualInvoiceOption {
  amount: number
  amountType: "Percent" | "Fixed" | "Division"
}
export interface ManualInvoiceProductOption extends ManualInvoiceOption {
  description?: string
  price: number
  accountId?: string
  taxIds: string[]
}

export interface InvoiceTaxOption extends ManualInvoiceOption {
  rate: number
  priceIncluded?: boolean
}

export interface InvoiceFormLine {
  id: string
  accountId: bigint
  description: string
  quantity: number
  unitPrice: number
  taxId?: bigint
  taxRate: number
  taxPriceIncluded: boolean
  discount: number
  amountUntaxed: number
  amountTax: number
  amountTotal: number
}

export interface InvoiceFormPayload {
  [key: string]: unknown
  type: "invoice-draft"
  idempotencyKey: string
  moveType: "OutInvoice" | "InInvoice"
  date: string
  invoiceDate: string
  invoiceDateDue?: string
  dueDate?: string
  partnerId: bigint
  invoicePartnerDisplayName: string
  journalId: bigint
  currencyId: bigint
  counterpartAccountId: bigint
  lineItems: InvoiceFormLine[]
  amountUntaxed: number
  amountTax: number
  amountTotal: number
  amountResidual: number
  metadata: string
}

interface LineItem {
  id: string; description: string; quantity: number; unitPrice: number; discount: number
  accountId: string; taxId: string; productId: string
  accountSource?: "journal" | "only" | "product" | "selected"
}

const NONE = "__none__"
const newLine = (id = "1"): LineItem => ({
  id, description: "", quantity: 1, unitPrice: 0, discount: 0,
  accountId: "", taxId: "", productId: "",
})

function taxAmount(subtotal: number, tax?: ManualInvoiceTaxOption): number {
  if (!tax) return 0
  if (tax.amountType === "Fixed") return tax.amount
  if (tax.amountType === "Division") return tax.amount < 100 ? subtotal / (1 - tax.amount / 100) - subtotal : 0
  return subtotal * tax.amount / 100
}

interface ReleasedCreateInvoiceModalProps {
  open: boolean
  kind?: "invoice" | "bill"
  companyId: bigint
  onClose: () => void
  onSave: (params: CreateManualAccountInvoiceParams) => Promise<OperationEffectOutcome<CanonicalRecordRef>>
  onCheckStatus: (params: CreateManualAccountInvoiceParams) => Promise<CanonicalRecordRef | null>
  onResolved?: (ref: CanonicalRecordRef) => void
  onExplainError?: (message: string) => void
  journalOptions: ManualInvoiceJournalOption[]
  partnerOptions: ManualInvoiceOption[]
  partnerQuickCreate?: SelectField["quickCreate"]
  counterpartAccountOptions: ManualInvoiceAccountOption[]
  lineAccountOptions: ManualInvoiceAccountOption[]
  taxOptions?: ManualInvoiceTaxOption[]
  productOptions?: ManualInvoiceProductOption[]
  paymentTermOptions?: ManualInvoicePaymentTermOption[]
  currencyOptions?: ManualInvoiceCurrencyOption[]
  organizationId?: number
  formId?: string
  profile?: InvoicePersonalizationProfile | null
  profileVersionIds?: InvoiceDocumentSnapshot["profileVersionIds"]
  seller?: InvoiceDocumentSnapshot["seller"]
  personalizationState?: ModuleDataState
  assistantRequest?: { prompt: string; scopeKey: string }
}

function ReleasedCreateInvoiceModal({
  open, kind = "invoice", companyId, onClose, onSave, onCheckStatus, onResolved, onExplainError,
  journalOptions, partnerOptions, partnerQuickCreate, counterpartAccountOptions, lineAccountOptions,
  taxOptions = [], productOptions = [], paymentTermOptions = [], currencyOptions = [], organizationId,
  formId = kind === "bill" ? "new-bill" : "new-invoice",
  profile, profileVersionIds, seller, personalizationState, assistantRequest,
}: ReleasedCreateInvoiceModalProps) {
  const { t } = useTranslation()
  const { confirm: confirmDiscard, dialog: discardDialog } = useConfirmDialog()
  const today = calendarDayKey(new Date())
  const copyKey = kind === "bill" ? "newBill" : "newInvoice"
  const [partnerId, setPartnerId] = useState("")
  const [counterpartAccountId, setCounterpartAccountId] = useState("")
  const [journalId, setJournalId] = useState("")
  const [journalSuggested, setJournalSuggested] = useState(false)
  const [counterpartSuggested, setCounterpartSuggested] = useState(false)
  const [invoiceDate, setInvoiceDate] = useState(today)
  const [dueDate, setDueDate] = useState("")
  const [paymentTermId, setPaymentTermId] = useState("")
  const [reference, setReference] = useState("")
  const [paymentReference, setPaymentReference] = useState("")
  const [notes, setNotes] = useState("")
  const [customValues, setCustomValues] = useState<Record<string, InvoiceCustomValue>>({})
  const [lineItems, setLineItems] = useState<LineItem[]>([newLine()])
  const [requestId, setRequestId] = useState<string | null>(null)
  const [unknownParams, setUnknownParams] = useState<CreateManualAccountInvoiceParams | null>(null)
  const [error, setError] = useState<string | null>(null)
  const scrollBodyRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (error && scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0
  }, [error])
  const [saving, setSaving] = useState(false)
  const [draftCompanyId, setDraftCompanyId] = useState(companyId)
  const [formEdited, setFormEdited] = useState(false)
  const [contentOverrides, setContentOverrides] = useState<Partial<Record<ContentKey, string>>>({})
  const sourceProfile = kind === "invoice" ? profile : null
  const sourceSeller = kind === "invoice" ? seller : undefined
  const sourceVersions = kind === "invoice" ? profileVersionIds : undefined
  const sourceSignature = JSON.stringify([sourceProfile ?? emptyProfile, sourceVersions ?? emptyProfileVersions, sourceSeller ?? emptySeller])
  const currentDefaults = () => ({ profile: sourceProfile ?? emptyProfile, versions: sourceVersions ?? emptyProfileVersions, seller: sourceSeller ?? emptySeller, signature: sourceSignature })
  const [documentDefaults, setDocumentDefaults] = useState(currentDefaults)
  const companyMismatch = draftCompanyId !== companyId
  const personalizationReady = kind === "bill" || personalizationState == null || personalizationState.status === "ready"
  const defaultsChanged = personalizationReady && !companyMismatch && documentDefaults.signature !== sourceSignature
  const effectiveProfile = { ...documentDefaults.profile, ...contentOverrides }
  const previewPersonalization: InvoiceDocumentSnapshot = {
    schemaVersion: 1, profileVersionIds: documentDefaults.versions,
    seller: documentDefaults.seller, profile: effectiveProfile, notes,
  }
  const { config: formConfig } = useFormConfiguration({
    moduleId: "accounting", formId, organizationId: organizationId ?? 0, useDefaultIfMissing: true,
  })
  const customFields = useMemo(
    () => (formConfig?.fields ?? []).filter((field) => field.isEnabled && isCustomField(field.fieldId)),
    [formConfig?.fields],
  )
  const customFieldValue = (field: InvoiceCustomField): InvoiceCustomValue | undefined => {
    const value = customValues[field.fieldId]
    return field.type === "Tags" && typeof value === "string" ? value.split("\n").filter((item) => item !== "") : value
  }
  const locked = unknownParams !== null

  useLayoutEffect(() => {
    if (!open || locked || companyMismatch || saving) return
    if (!journalId && journalOptions.length === 1) {
      setJournalId(journalOptions[0]!.value)
      setJournalSuggested(true)
    }
  }, [journalId, journalOptions, locked, open, companyMismatch, saving])

  const journal = journalOptions.find((option) => option.value === journalId)
  const counterpartOptions = useMemo(
    () => counterpartAccountOptions.filter((option) =>
      (!option.allowedJournalIds?.length || option.allowedJournalIds.includes(journalId)) &&
      (!option.currencyId || option.currencyId === journal?.currencyId)),
    [counterpartAccountOptions, journalId, journal?.currencyId],
  )
  const commercialOptions = useMemo(
    () => lineAccountOptions.filter((option) =>
      (!option.allowedJournalIds?.length || option.allowedJournalIds.includes(journalId)) &&
      (!option.currencyId || option.currencyId === journal?.currencyId)),
    [journalId, journal?.currencyId, lineAccountOptions],
  )

  useLayoutEffect(() => {
    if (!open || locked || companyMismatch || saving || !journal) return
    if (!counterpartAccountId && counterpartOptions.length === 1) {
      setCounterpartAccountId(counterpartOptions[0]!.value)
      setCounterpartSuggested(true)
    }
    const journalDefault = commercialOptions.find((option) => option.value === journal.defaultAccountId)
    setLineItems((previous) => previous.map((line) => ({
      ...line,
      ...(line.accountId ? {} : journalDefault
        ? { accountId: journalDefault.value, accountSource: "journal" as const }
        : commercialOptions.length === 1
          ? { accountId: commercialOptions[0]!.value, accountSource: "only" as const } : {}),
    })))
  }, [commercialOptions, counterpartOptions, counterpartAccountId, journal, lineItems.length, locked, open, companyMismatch, saving])

  const accountingSelectionsValid = Boolean(journal && partnerOptions.some((option) => option.value === partnerId)
    && counterpartOptions.some((option) => option.value === counterpartAccountId))
    && lineItems.every((line) => commercialOptions.some((option) => option.value === line.accountId))
  const accountingChoicesChanged = (journalSuggested && (journalOptions.length !== 1 || journalOptions[0]?.value !== journalId))
    || (counterpartSuggested && (counterpartOptions.length !== 1 || counterpartOptions[0]?.value !== counterpartAccountId))
    || lineItems.some((line) => (line.accountSource === "journal" && journal?.defaultAccountId !== line.accountId)
      || (line.accountSource === "only" && (commercialOptions.length !== 1 || commercialOptions[0]?.value !== line.accountId)))

  const updateLine = (id: string, patch: Partial<LineItem>) =>
    setLineItems((previous) => previous.map((line) => line.id === id ? { ...line, ...patch } : line))
  const chooseProduct = (line: LineItem, value: string) => {
    if (value === NONE) return updateLine(line.id, { productId: "" })
    const product = productOptions.find((option) => option.value === value)
    updateLine(line.id, {
      productId: value,
      description: product?.description || line.description,
      unitPrice: product?.price ?? line.unitPrice,
      accountId: product?.accountId || line.accountId,
      accountSource: product?.accountId ? "product" : line.accountSource,
      taxId: product?.taxIds[0] || line.taxId,
    })
  }
  const subtotal = lineItems.reduce((sum, line) =>
    sum + line.quantity * line.unitPrice * (1 - line.discount / 100), 0)
  const totalTax = lineItems.reduce((sum, line) => {
    const base = line.quantity * line.unitPrice * (1 - line.discount / 100)
    return sum + taxAmount(base, taxOptions.find((option) => option.value === line.taxId))
  }, 0)
  const currencyOption = currencyOptions.find((option) => option.value === journal?.currencyId)
  const currency = { id: journal?.currencyId, code: currencyOption?.code }
  const money = (value: number) => formatInvoiceMoney(value, currency)
  const customCreationBlocked = customFields.some((field) => !invoiceCustomFieldSupported(field))
    || runtimeCustomFieldCreateIssues(formConfig).length > 0
  const requiredCustomOk = !customCreationBlocked && customFields.every((field) => invoiceCustomFieldError(field, customFieldValue(field)) == null)
  const validInvoiceDate = invoiceDate !== "" && !Number.isNaN(Date.parse(invoiceDate))
  const selectedPaymentTerm = paymentTermOptions.find((option) => option.value === paymentTermId)
  const computedDueDate = paymentTermId && validInvoiceDate
    ? computePaymentTermDueDate(invoiceDate, selectedPaymentTerm?.lines)
    : ""
  const effectiveDueDate = dueDate || computedDueDate
  const validDueDate = effectiveDueDate === "" || (
    !Number.isNaN(Date.parse(effectiveDueDate)) && Date.parse(effectiveDueDate) >= Date.parse(invoiceDate)
  )
  const canSave = !locked && !saving && !companyMismatch && personalizationReady && !defaultsChanged && !accountingChoicesChanged && accountingSelectionsValid
    && lineItems.every((line) => line.description.trim() && line.accountId && line.quantity > 0 && line.unitPrice >= 0)
    && validInvoiceDate && validDueDate && requiredCustomOk
  const dirty = formEdited || Object.keys(contentOverrides).length > 0 || partnerId !== "" || invoiceDate !== today || dueDate !== "" || paymentTermId !== ""
    || reference !== "" || paymentReference !== "" || notes !== ""
    || Object.keys(customValues).length > 0 || lineItems.length !== 1
    || lineItems.some((line) => line.description !== "" || line.quantity !== 1 || line.unitPrice !== 0
      || line.taxId !== "" || line.discount !== 0 || line.productId !== "")
  const navigationDialog = useUnsavedChangesGuard(open && dirty, open && saving)

  useLayoutEffect(() => {
    if (locked || saving || dirty) return
    if (draftCompanyId !== companyId) setDraftCompanyId(companyId)
    if (personalizationReady && documentDefaults.signature !== sourceSignature) setDocumentDefaults(currentDefaults())
    // Defaults are captured only while untouched. Refetches never rewrite user edits.
  }, [companyId, draftCompanyId, dirty, locked, saving, personalizationReady, sourceSignature, documentDefaults.signature])

  const buildParams = (): CreateManualAccountInvoiceParams => {
    if (companyMismatch || !personalizationReady || defaultsChanged) throw new Error("Review the current company and invoice defaults before saving.")
    if (!accountingSelectionsValid || accountingChoicesChanged) throw new Error("Review the current journal and account choices before saving. Your entries are retained.")
    if (!requiredCustomOk) throw new Error("Review the configured custom fields before saving. Your entries are retained.")
    if (!journal) throw new Error("Select an accounting journal")
    const idempotencyKey = requestId ?? crypto.randomUUID().replaceAll("-", "")
    if (!requestId) setRequestId(idempotencyKey)
    const custom = Object.fromEntries(customFields
      .filter((field) => Object.hasOwn(customValues, field.fieldId))
      .map((field) => [field.fieldId, customFieldValue(field)] as const))
    const metadata = JSON.stringify({
      ...custom,
      notes,
      ...(kind === "invoice" ? { invoiceContent: { schemaVersion: 1, ...contentOverrides } } : {}),
    })
    const contentRead = parseInvoiceContent(metadata)
    const notesRead = parseInvoiceNotes(metadata)
    if (contentRead.status === "invalid") throw new Error(contentRead.error)
    if (notesRead.status === "invalid") throw new Error(notesRead.error)
    const params = toCreateManualAccountInvoiceParams({
      idempotencyKey, companyId: draftCompanyId,
      moveType: { tag: kind === "bill" ? "InInvoice" : "OutInvoice" },
      journalId: BigInt(journal.value), partnerId: BigInt(partnerId),
      counterpartAccountId: BigInt(counterpartAccountId), currencyId: BigInt(journal.currencyId),
      date: invoiceDate, invoiceDate,
      invoiceDateDue: dueDate || undefined,
      invoicePaymentTermId: paymentTermId ? BigInt(paymentTermId) : undefined,
      ref: reference.trim() || undefined, paymentReference: paymentReference.trim() || undefined,
      metadata,
      lines: lineItems.map((line) => ({
        accountId: BigInt(line.accountId), name: line.description.trim(), quantity: line.quantity,
        priceUnit: line.unitPrice, discount: line.discount,
        taxIds: line.taxId ? [BigInt(line.taxId)] : [],
        productId: line.productId ? BigInt(line.productId) : undefined,
      })),
    })
    if (!params) throw new Error("Complete the required invoice fields with valid values")
    return params
  }

  const reset = () => {
    setPartnerId(""); setCounterpartAccountId(""); setJournalId(""); setInvoiceDate(today)
    setDueDate(""); setPaymentTermId(""); setReference(""); setPaymentReference(""); setNotes("")
    setCustomValues({}); setLineItems([newLine()]); setRequestId(null); setUnknownParams(null); setError(null)
    setContentOverrides({}); setFormEdited(false); setDraftCompanyId(companyId); setDocumentDefaults(currentDefaults())
    setJournalSuggested(false); setCounterpartSuggested(false)
  }
  const resolve = (ref: CanonicalRecordRef) => { reset(); onResolved?.(ref); onClose() }
  const save = async () => {
    setSaving(true); setError(null)
    try {
      const params = buildParams()
      const outcome = await onSave(params)
      if (outcome.kind === "converged" || outcome.kind === "already-applied") resolve(outcome.ref)
      else if (outcome.kind === "rejected") setError(outcome.error.message)
      else {
        setUnknownParams(params)
        setError("The result is not confirmed. Check the previous action before trying again.")
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setSaving(false) }
  }
  const checkStatus = async () => {
    if (!unknownParams) return
    setSaving(true); setError(null)
    try {
      const ref = await onCheckStatus(unknownParams)
      if (ref) resolve(ref)
      else setError("The invoice is still unconfirmed. Keep this form and check again later.")
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setSaving(false) }
  }
  const close = () => { if (saving) return; if (!locked && !dirty) reset(); onClose() }
  const discard = async () => {
    if (locked || saving) return
    if (await confirmDiscard({ description: "Discard this unsaved invoice draft and its document edits?" })) reset()
  }

  return <Dialog open={open} onOpenChange={(next) => !next && close()}>
    <ErpModalContent size="document" data-testid="create-invoice-modal" className="h-[min(94dvh,60rem)] sm:w-[min(92.5rem,calc(100%-3rem))]">
      <ErpModalHeader><DialogTitle className="text-base font-semibold tracking-tight">{t(`accounting.forms.${copyKey}.createTitle`)}</DialogTitle><DialogDescription>Prepare the details and review the document before saving a draft.</DialogDescription></ErpModalHeader>
      <ErpModalBody ref={scrollBodyRef} data-testid="create-invoice-scroll-body">
      {error ? <div className="space-y-2 rounded-(--panel-radius) border bg-destructive/5 p-(--panel-padding) text-sm [overflow-wrap:anywhere]"><p role="alert" className="text-destructive">{error}</p>{onExplainError ? <Button type="button" variant="outline" size="sm" onClick={() => onExplainError(error)}>{t("common.explainError", { defaultValue: "Explain this error" })}</Button> : null}</div> : null}
      {assistantRequest ? <AssistantFormProposals key={`${assistantRequest.scopeKey}:${formId}`} scopeKey={assistantRequest.scopeKey} prompt={assistantRequest.prompt} companyId={Number(companyId)} entityType="account_move" formId={formId} blocked={locked || saving || companyMismatch || !personalizationReady} fields={[
        { name: "partnerId", label: kind === "bill" ? t("accounting.workflowGuide.vendor", { defaultValue: "Vendor" }) : t("accounting.workflowGuide.customer", { defaultValue: "Customer" }), type: "select", required: true, options: partnerOptions },
        { name: "invoiceDate", label: t("accounting.authoring.invoiceDate", { defaultValue: "Invoice date" }), type: "date", required: true },
        { name: "dueDate", label: t("accounting.authoring.dueDate", { defaultValue: "Due date" }), type: "date", required: false },
        { name: "paymentTermId", label: t("accounting.authoring.paymentTerms", { defaultValue: "Payment terms" }), type: "select", required: false, options: paymentTermOptions },
        { name: "reference", label: t("accounting.authoring.reference", { defaultValue: "Reference" }), type: "text", required: false },
        { name: "paymentReference", label: t("accounting.authoring.paymentReference", { defaultValue: "Payment reference" }), type: "text", required: false },
        { name: "notes", label: t("accounting.authoring.notes", { defaultValue: "Notes" }), type: "textarea", required: false },
      ]} onApply={(values) => {
        if (typeof values.partnerId === "string") setPartnerId(values.partnerId)
        if (typeof values.invoiceDate === "string") setInvoiceDate(values.invoiceDate)
        if (typeof values.dueDate === "string") setDueDate(values.dueDate)
        if (typeof values.paymentTermId === "string") setPaymentTermId(values.paymentTermId)
        if (typeof values.reference === "string") setReference(values.reference)
        if (typeof values.paymentReference === "string") setPaymentReference(values.paymentReference)
        if (typeof values.notes === "string") setNotes(values.notes)
        setFormEdited(true)
      }} /> : null}
      <FinanceReviewWorkspace previewTabTestId="create-invoice-preview-toggle" editor={
      <div className="min-w-0">
      {companyMismatch ? <p role="alert" className="mb-(--section-gap) rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm">This draft belongs to company #{String(draftCompanyId)}. Switch back to continue. Your entries and any previous action are preserved.</p> : null}
      {kind === "invoice" ? <ModuleDataNotice state={personalizationState} /> : null}
      {defaultsChanged ? <div role="status" className="mb-(--section-gap) space-y-2 rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm"><p>Company invoice settings changed. Review the latest defaults before saving. Your explicit changes and notes will be kept.</p><Button variant="outline" disabled={locked || saving} onClick={() => setDocumentDefaults(currentDefaults())}>Apply current invoice defaults</Button></div> : null}
      {accountingChoicesChanged ? <div role="status" className="mb-(--section-gap) space-y-2 rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm"><p>{t("accounting.authoring.choicesChanged", { defaultValue: "Accounting choices changed. Your selections are retained. Review the journal and accounts before saving." })}</p><Button variant="outline" disabled={locked || saving || companyMismatch || !accountingSelectionsValid} onClick={() => {
        setFormEdited(true); setJournalSuggested(false); setCounterpartSuggested(false)
        setLineItems((previous) => previous.map((line) => ({ ...line, accountSource: "selected" })))
      }}>{t("accounting.authoring.keepChoices", { defaultValue: "Keep current accounting choices" })}</Button></div> : null}
      {customCreationBlocked ? <ReadinessMessage>{t("accounting.authoring.unsupportedCustomFields", { defaultValue: "This form contains a custom field that invoice entry cannot save yet. Ask your administrator to review its type, choices, validation and visibility. No document has been created." })}</ReadinessMessage> : null}
      <fieldset disabled={locked || saving || companyMismatch || !personalizationReady} className="min-w-0 space-y-(--group-gap)" onChangeCapture={() => setFormEdited(true)}>
        <section className="space-y-(--section-gap)" aria-label={t("accounting.authoring.documentDetails", { defaultValue: "Document details" })}><div><h3 className="font-semibold">{t("accounting.authoring.documentDetails", { defaultValue: "Document details" })}</h3><p className="mt-1 text-xs text-muted-foreground">{t("accounting.authoring.documentDetailsHint", { defaultValue: "Start with the customer or vendor, dates and reference." })}</p></div>
        <div className="grid gap-(--section-gap) sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="create-invoice-partner">{kind === "bill" ? t("accounting.workflowGuide.vendor", { defaultValue: "Vendor" }) : t("accounting.workflowGuide.customer", { defaultValue: "Customer" })}</Label>
            <RecordPicker
              id="create-invoice-partner"
              data-testid="create-invoice-partner"
              value={partnerId}
              onChange={(value) => { setPartnerId(value); setFormEdited(true) }}
              options={partnerOptions}
              disabled={locked || saving || companyMismatch || !personalizationReady}
              createLabel={partnerQuickCreate?.label}
              onCreateNew={partnerQuickCreate
                ? async (name) => {
                    const created = await partnerQuickCreate.create(name)
                    setPartnerId(created)
                    setFormEdited(true)
                  }
                : undefined}
            />
          </div>
          <div className="space-y-2"><Label htmlFor="create-invoice-date">{kind === "bill" ? "Bill date" : "Invoice Date"}</Label><DatePicker id="create-invoice-date" value={invoiceDate} onChange={(value) => setInvoiceDate(value)} /></div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="create-invoice-due-date">{t(`accounting.forms.${copyKey}.fields.dueDate`)}</Label>
              {dueDate && computedDueDate ? (
                <button
                  type="button"
                  className="text-xs text-primary underline underline-offset-2"
                  onClick={() => setDueDate("")}
                >
                  {t("accounting.authoring.usePaymentTermDueDate", { defaultValue: "Use payment term date" })}
                </button>
              ) : null}
            </div>
            <DatePicker
              id="create-invoice-due-date"
              min={invoiceDate}
              value={effectiveDueDate}
              onChange={(value) => setDueDate(value)}
            />
            {!dueDate && computedDueDate ? (
              <p className="text-xs text-muted-foreground" data-testid="create-invoice-computed-due-date">
                {t("accounting.authoring.dueDateFromPaymentTerm", {
                  defaultValue: "Calculated from payment term ({{date}}). Choose a date to override.",
                  date: computedDueDate,
                })}
              </p>
            ) : null}
          </div>
          <div className="space-y-2"><Label>Reference</Label><Input aria-label="Reference" value={reference} onChange={(event) => setReference(event.target.value)} /></div>
          <div className="space-y-2"><Label>Currency</Label><Input aria-label="Currency" value={currencyOption?.label ?? (journal ? `Currency #${journal.currencyId}` : "Select a journal")} readOnly /></div>
        </div></section>
        {journalOptions.length === 0 ? <ReadinessMessage>{kind === "bill" ? "Configure an active purchase journal before recording a bill." : "Configure an active sales journal before creating an invoice."}</ReadinessMessage> : null}
        <p className="text-xs text-muted-foreground">{t("accounting.workflowGuide.saveDraftHint", { defaultValue: "Save creates a draft and opens the saved document. Review and post it there when ready; payment and bank matching come afterwards." })}</p>
        {partnerOptions.length === 0 ? <ReadinessMessage>{kind === "bill" ? "Add an active vendor before recording a bill." : "Add an active customer before creating an invoice."}</ReadinessMessage> : null}
        {counterpartOptions.length === 0 ? <ReadinessMessage>{kind === "bill" ? "Configure an active payable account before recording a bill." : "Configure an active receivable account before creating an invoice."}</ReadinessMessage> : null}
        {commercialOptions.length === 0 ? <ReadinessMessage>{kind === "bill" ? "Configure an active expense account before recording a bill." : "Configure an active income account before creating an invoice."}</ReadinessMessage> : null}
        {customFields.length ? <div className="grid gap-(--section-gap) md:grid-cols-2">{customFields.map((field) => {
          const value = customValues[field.fieldId]
          const change = (next: InvoiceCustomValue) => { setFormEdited(true); setCustomValues((previous) => ({ ...previous, [field.fieldId]: next })) }
          const fieldError = Object.hasOwn(customValues, field.fieldId) ? invoiceCustomFieldError(field, customFieldValue(field)) : undefined
          return <div key={field.fieldId} className="space-y-2">
            <InvoiceCustomFieldInput field={field} value={value} onChange={change} />
            {fieldError ? <p className="text-xs text-destructive">{t(`accounting.authoring.customValidation.${fieldError}`, { defaultValue: invoiceCustomFieldMessages[fieldError] })}</p> : null}
          </div>
        })}</div> : null}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 border-t pt-(--section-gap)"><h3 className="font-semibold">{t("accounting.forms.newInvoice.lineItems")}</h3><Button type="button" variant="outline" size="sm" onClick={() => setLineItems((previous) => [...previous, newLine(crypto.randomUUID())])}><Plus className="mr-2 h-4 w-4" />{t("accounting.forms.newInvoice.addItem")}</Button></div>
          {lineItems.map((line, index) => <div key={line.id} className="rounded-(--panel-radius) border bg-muted/15 p-(--panel-padding)">
 <div className="mb-4 flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">Item {index + 1}</span><Button type="button"aria-label={`Remove item ${index + 1}`} variant="ghost"size="icon"disabled={lineItems.length === 1} onClick={() => setLineItems((previous) => previous.filter((item) => item.id !== line.id))}><Trash2 className="h-4 w-4"/></Button></div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <FieldSelect label="Product" value={line.productId || NONE} onChange={(value) => chooseProduct(line, value)} options={[{ value: NONE, label: "No product" }, ...productOptions]} />
            <div className="space-y-2 xl:col-span-2"><Label>Description</Label><Input aria-label={`Item ${index + 1} description`} data-testid={index === 0 ? "create-invoice-line-description" : undefined} value={line.description} onChange={(event) => updateLine(line.id, { description: event.target.value })} /></div>
            <div className="space-y-2"><Label htmlFor={`invoice-line-quantity-${line.id}`}>Qty</Label><Input id={`invoice-line-quantity-${line.id}`} aria-label={`Item ${index + 1} quantity`} type="number" min={0.000001} step="any" value={line.quantity} onChange={(event) => updateLine(line.id, { quantity: Number(event.target.value) })} /></div>
            <div className="space-y-2"><Label>Unit price</Label><Input aria-label={`Item ${index + 1} unit price`} data-testid={index === 0 ? "create-invoice-line-unit-price" : undefined} type="number" min={0} step="0.01" value={line.unitPrice} onChange={(event) => updateLine(line.id, { unitPrice: Number(event.target.value) })} /></div>
            <FieldSelect label="Tax" value={line.taxId || NONE} onChange={(value) => updateLine(line.id, { taxId: value === NONE ? "" : value })} options={[{ value: NONE, label: "No tax" }, ...taxOptions]} />
            <div className="space-y-2"><Label>Discount %</Label><Input aria-label={`Item ${index + 1} discount percent`} type="number" min={0} max={100} value={line.discount} onChange={(event) => updateLine(line.id, { discount: Number(event.target.value) })} /></div>
            <div className="space-y-2"><FieldSelect label={kind === "bill" ? "Expense account" : "Income account"} testId={`create-invoice-line-account-${index}`} value={line.accountId} onChange={(value) => updateLine(line.id, { accountId: value, accountSource: "selected" })} options={commercialOptions} />
              {line.accountSource === "journal" ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.journalAccountSource", { defaultValue: "From the selected journal's configured default account. You can change it for this document." })}</p> : line.accountSource === "product" ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.productAccountSource", { defaultValue: "From the selected product's configured account. You can change it for this document." })}</p> : line.accountSource === "only" ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.singleAccountSuggestion", { defaultValue: "Selected because it was the only eligible account. This is a suggestion, not a configured business default." })}</p> : null}
              {line.accountId && !commercialOptions.some((option) => option.value === line.accountId) ? <ReadinessMessage>{t("accounting.authoring.unavailableLineAccount", { defaultValue: "The selected item account is unavailable for this journal and currency. Choose an eligible account; the other item details are retained." })}</ReadinessMessage> : null}
            </div>
          </div><div className="mt-4 flex justify-between border-t pt-3 text-sm"><span className="text-muted-foreground">Line amount</span><span className="font-medium tabular-nums">{money(line.quantity * line.unitPrice * (1 - line.discount / 100))}</span></div></div>)}
        </div>
        <section className="space-y-(--section-gap) border-t pt-(--section-gap)" aria-label={t("accounting.authoring.paymentDetails", { defaultValue: "Payment details" })}>
          <h3 className="font-semibold">{t("accounting.authoring.paymentDetails", { defaultValue: "Payment details" })}</h3>
          <div className="grid gap-(--section-gap) sm:grid-cols-2">
          <FieldSelect
            label="Payment term (optional)"
            testId="create-invoice-payment-term"
            value={paymentTermId || NONE}
            onChange={(value) => {
              const nextTermId = value === NONE ? "" : value
              setPaymentTermId(nextTermId)
              if (nextTermId) setDueDate("")
            }}
            options={[{ value: NONE, label: "None" }, ...paymentTermOptions]}
          />
          <div className="space-y-2"><Label>Payment reference</Label><Input aria-label="Payment reference" value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} /></div>
          </div>
        </section>
        <section className="space-y-(--section-gap) border-t pt-(--section-gap)" aria-label={t("accounting.authoring.accountingDetails", { defaultValue: "Accounting details" })}>
          <div><h3 className="font-semibold">{t("accounting.authoring.accountingDetails", { defaultValue: "Accounting details" })}</h3><p className="mt-1 text-xs text-muted-foreground">{t("accounting.authoring.accountingSelectionHint", { defaultValue: "Review the journal and accounts before saving. The journal sets the currency." })}</p></div>
          <div className="grid gap-(--section-gap) sm:grid-cols-2">
          <div className="space-y-2"><FieldSelect label={t(`accounting.forms.${copyKey}.fields.journal`)} testId="create-invoice-journal" value={journalId} onChange={(value) => { setFormEdited(true); setJournalSuggested(false); setJournalId(value) }} options={journalOptions} />
            {journalSuggested ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.singleJournalSuggestion", { defaultValue: "Selected because it was the only eligible journal. This is a suggestion, not a configured business default." })}</p> : !journalId && journalOptions.length > 1 ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.chooseJournal", { defaultValue: "Several journals are available. Choose the journal for this document." })}</p> : null}
            {journalId && !journal ? <ReadinessMessage>{t("accounting.authoring.unavailableJournal", { defaultValue: "The selected journal is no longer available. Choose an active journal; your entries are retained." })}</ReadinessMessage> : null}
          </div>
          <div className="space-y-2"><FieldSelect label={kind === "bill" ? "Payable account" : "Receivable account"} testId="create-invoice-counterpart" value={counterpartAccountId} onChange={(value) => { setFormEdited(true); setCounterpartSuggested(false); setCounterpartAccountId(value) }} options={counterpartOptions} />
            {counterpartSuggested ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.singleAccountSuggestion", { defaultValue: "Selected because it was the only eligible account. This is a suggestion, not a configured business default." })}</p> : !counterpartAccountId && counterpartOptions.length > 1 ? <p className="text-xs text-muted-foreground">{t("accounting.authoring.chooseCounterpart", { defaultValue: "Several eligible accounts are available. Choose the receivable or payable account for this document." })}</p> : null}
            {counterpartAccountId && !counterpartOptions.some((option) => option.value === counterpartAccountId) ? <ReadinessMessage>{t("accounting.authoring.unavailableCounterpart", { defaultValue: "The selected receivable or payable account is unavailable for this journal and currency. Choose an eligible account; your entries are retained." })}</ReadinessMessage> : null}
          </div>
          </div>
        </section>
        {kind === "invoice" ? <Collapsible className="flex min-w-0 flex-col gap-3 border-t pt-(--section-gap)">
          <CollapsibleTrigger render={<Button variant="ghost" className="h-auto pointer-coarse:min-h-11 justify-between whitespace-normal px-0 text-left" />} data-testid="create-invoice-content-toggle">
            {t("accounting.authoring.documentContent", { defaultValue: "Document content" })}<ChevronDown data-icon="inline-end" />
          </CollapsibleTrigger>
          <dl className="grid min-w-0 gap-3 sm:grid-cols-2" data-testid="create-invoice-content-summary">
            {contentFields.map(({ key, label }) => <div key={key} className="min-w-0 text-xs">
              <dt className="font-medium">{label} · <span className="text-muted-foreground">{Object.hasOwn(contentOverrides, key)
                ? effectiveProfile[key] === "" ? t("accounting.authoring.contentCleared", { defaultValue: "Cleared for this document" }) : t("accounting.authoring.contentOverride", { defaultValue: "Edited for this document" })
                : t("accounting.authoring.contentInherited", { defaultValue: "Company default" })}</span></dt>
              <dd className="line-clamp-2 whitespace-pre-wrap break-words text-muted-foreground">{effectiveProfile[key] || t("accounting.authoring.contentEmpty", { defaultValue: "No text" })}</dd>
            </div>)}
          </dl>
          <CollapsibleContent className="flex min-w-0 flex-col gap-(--section-gap)">
            <p className="text-xs text-muted-foreground">{t("accounting.authoring.documentContentHint", { defaultValue: "Company defaults prefill this document. Edit a section to override it, or clear it explicitly. Use company default to restore inherited text." })}</p>
            {contentFields.map(({ key, label, limit }) => <div key={key} className="min-w-0 space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><Label htmlFor={`invoice-content-${key}`}>{label}</Label>{Object.hasOwn(contentOverrides, key) ? <Button variant="ghost" size="sm" onClick={() => setContentOverrides((previous) => { const next = { ...previous }; delete next[key]; return next })}>Use company default</Button> : null}</div><Textarea variant="plain" id={`invoice-content-${key}`} aria-label={label} value={effectiveProfile[key]} maxLength={limit} onChange={(event) => setContentOverrides((previous) => ({ ...previous, [key]: event.target.value }))} rows={key === "terms" ? 4 : 3} /></div>)}
          </CollapsibleContent>
        </Collapsible> : null}
        <section className="space-y-2 border-t pt-(--section-gap)">
          <Label>{t("accounting.forms.newInvoice.notesOptional")}</Label><Textarea variant="plain" aria-label={t("accounting.forms.newInvoice.notesOptional")} value={notes} maxLength={8000} onChange={(event) => setNotes(event.target.value)} rows={3} />
        </section>
      </fieldset>
      </div>
      } preview={
      <div className="min-w-0 rounded-(--panel-radius) bg-muted/40 p-(--panel-padding)"><div className="mb-4 flex items-center gap-2 text-sm font-medium"><Eye className="size-4 text-muted-foreground" />Live preview</div><InvoiceDocument title={kind === "bill" ? "Vendor bill" : "Invoice"} reference={reference} partnerLabel={kind === "bill" ? "Vendor" : "Bill to"} partner={partnerOptions.find((option) => option.value === partnerId)?.label} date={invoiceDate} dueDate={effectiveDueDate} currency={currency} lines={lineItems} subtotal={subtotal} tax={totalTax} total={subtotal + totalTax} personalization={kind === "invoice" ? previewPersonalization : undefined} notes={notes} draft /></div>
      } />
      </ErpModalBody>
      <ErpModalFooter>
        <div className="min-w-0 text-sm sm:me-auto">
          <span className="text-muted-foreground">Total</span>
          <p className="font-semibold tabular-nums [overflow-wrap:anywhere]">{money(subtotal + totalTax)}</p>
        </div>
        {dirty && !locked ? <Button variant="ghost" onClick={() => void discard()} disabled={saving}>Discard draft</Button> : null}
        <Button variant="outline" onClick={close} disabled={saving}>{locked ? "Close and keep draft" : t("common.cancel")}</Button>
        {locked
          ? <Button onClick={() => void checkStatus()} disabled={saving}>Check previous action</Button>
          : <Button data-testid="create-invoice-save-draft" onClick={() => void save()} disabled={!canSave}>Save as Draft</Button>}
      </ErpModalFooter>
      {navigationDialog}
      {discardDialog}
    </ErpModalContent>
  </Dialog>
}

function FieldSelect({ label, value, onChange, options, testId }: {
  label: string; value: string; onChange: (value: string) => void; options: ManualInvoiceOption[]; testId?: string
}) {
  const id = useId()
  return <div className="min-w-0 space-y-2"><Label htmlFor={id}>{label}</Label><Select value={value} onValueChange={onChange}><SelectTrigger id={id} data-testid={testId}><SelectValue placeholder="Select" /></SelectTrigger><SelectContent>{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select></div>
}

interface LegacyCreateInvoiceModalProps {
  open: boolean
  onClose: () => void
  onSave?: (params: InvoiceFormPayload) => void | Promise<void>
  journalOptions?: ManualInvoiceOption[]
  partnerOptions?: ManualInvoiceOption[]
  accountOptions?: ManualInvoiceOption[]
  counterpartAccountOptions?: ManualInvoiceOption[]
  taxOptions?: InvoiceTaxOption[]
  currencyId?: bigint
  currencyCode?: string
  documentKind?: "invoice" | "bill"
  organizationId?: number
  formId?: string
}

type CreateInvoiceModalProps = ReleasedCreateInvoiceModalProps | LegacyCreateInvoiceModalProps

export function CreateInvoiceModal(props: CreateInvoiceModalProps) {
  if ("companyId" in props) return <ReleasedCreateInvoiceModal {...props} />
  return <LegacyCreateInvoiceModal {...props} />
}

function LegacyCreateInvoiceModal({
  open,
  onClose,
  onSave,
  journalOptions = [],
  partnerOptions = [],
  accountOptions = [],
  counterpartAccountOptions = [],
  taxOptions = [],
  currencyId,
  currencyCode,
  documentKind = "invoice",
}: LegacyCreateInvoiceModalProps) {
  const { t } = useTranslation()
  const today = calendarDayKey(new Date())
  const [partnerId, setPartnerId] = useState("")
  const [journalId, setJournalId] = useState("")
  const [counterpartAccountId, setCounterpartAccountId] = useState("")
  const [invoiceDate, setInvoiceDate] = useState(today)
  const [dueDate, setDueDate] = useState("")
  const [line, setLine] = useState({ description: "", quantity: 1, unitPrice: 0, taxId: "", discount: 0 })
  const [saving, setSaving] = useState(false)
  const idempotencyKey = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    setJournalId((value) => value || journalOptions[0]?.value || "")
    setCounterpartAccountId((value) => value || counterpartAccountOptions[0]?.value || "")
  }, [counterpartAccountOptions, journalOptions, open])

  const tax = taxOptions.find((option) => option.value === line.taxId)
  const entered = line.quantity * line.unitPrice * (1 - line.discount / 100)
  const amountTax = tax == null ? 0 : tax.priceIncluded
    ? entered - entered / (1 + tax.rate / 100)
    : entered * tax.rate / 100
  const amountUntaxed = tax?.priceIncluded ? entered - amountTax : entered
  const amountTotal = tax?.priceIncluded ? entered : entered + amountTax
  const validDate = invoiceDate !== "" && !Number.isNaN(Date.parse(invoiceDate))
  const validDueDate = dueDate === "" || (
    !Number.isNaN(Date.parse(dueDate)) && Date.parse(dueDate) >= Date.parse(invoiceDate)
  )
  const canSave = !saving && typeof onSave === "function" && currencyId != null &&
    partnerId !== "" && journalId !== "" && counterpartAccountId !== "" && accountOptions[0]?.value != null &&
    line.description.trim() !== "" && line.quantity > 0 && line.unitPrice >= 0 && validDate && validDueDate

  const reset = () => {
    setPartnerId("")
    setJournalId("")
    setCounterpartAccountId("")
    setInvoiceDate(today)
    setDueDate("")
    setLine({ description: "", quantity: 1, unitPrice: 0, taxId: "", discount: 0 })
    idempotencyKey.current = null
  }
  const save = async () => {
    if (!canSave || !onSave || currencyId == null) return
    setSaving(true)
    try {
      idempotencyKey.current ??= `create-manual-invoice:${crypto.randomUUID()}`
      const accountId = BigInt(accountOptions[0]!.value)
      const canonicalLine: InvoiceFormLine = {
        id: "1",
        accountId,
        description: line.description.trim(),
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        taxId: line.taxId ? BigInt(line.taxId) : undefined,
        taxRate: tax?.rate ?? 0,
        taxPriceIncluded: tax?.priceIncluded ?? false,
        discount: line.discount,
        amountUntaxed,
        amountTax,
        amountTotal,
      }
      await onSave({
        type: "invoice-draft",
        idempotencyKey: idempotencyKey.current,
        moveType: documentKind === "bill" ? "InInvoice" : "OutInvoice",
        date: invoiceDate,
        invoiceDate,
        invoiceDateDue: dueDate || undefined,
        dueDate: dueDate || undefined,
        partnerId: BigInt(partnerId),
        invoicePartnerDisplayName: partnerOptions.find((option) => option.value === partnerId)?.label ?? "",
        journalId: BigInt(journalId),
        currencyId,
        counterpartAccountId: BigInt(counterpartAccountId),
        lineItems: [canonicalLine],
        amountUntaxed,
        amountTax,
        amountTotal,
        amountResidual: amountTotal,
        metadata: JSON.stringify({ invoiceDate, dueDate: dueDate || undefined }),
      })
      reset()
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose() }}>
    <ErpModalContent size="record" data-testid="create-invoice-modal">
      <ErpModalHeader><DialogTitle>{documentKind === "bill" ? "New bill" : "New invoice"}</DialogTitle></ErpModalHeader>
      <ErpModalBody className="@container">
        <div className="grid grid-cols-1 gap-(--section-gap) @md:grid-cols-2">
          <FieldSelect label={documentKind === "bill" ? "Vendor" : "Customer"} testId="create-invoice-partner" value={partnerId} onChange={setPartnerId} options={partnerOptions} />
          <FieldSelect label="Journal" value={journalId} onChange={setJournalId} options={journalOptions} />
          <FieldSelect label={documentKind === "bill" ? "Payable account" : "Receivable account"} value={counterpartAccountId} onChange={setCounterpartAccountId} options={counterpartAccountOptions} />
          <div className="space-y-2"><Label htmlFor="legacy-invoice-date">{documentKind === "bill" ? "Bill Date" : "Invoice Date"}</Label><DatePicker id="legacy-invoice-date" value={invoiceDate} onChange={(value) => setInvoiceDate(value)} /></div>
          <div className="space-y-2"><Label htmlFor="legacy-invoice-due-date">Due Date</Label><DatePicker id="legacy-invoice-due-date" min={invoiceDate} value={dueDate} onChange={(value) => setDueDate(value)} /></div>
        </div>
        <div className="grid grid-cols-1 gap-3 rounded-(--panel-radius) border p-(--panel-padding) @2xl:grid-cols-5">
          <div className="space-y-2 @2xl:col-span-2"><Label htmlFor="legacy-line-description">Description</Label><Input id="legacy-line-description" data-testid="create-invoice-line-description" value={line.description} onChange={(event) => setLine((value) => ({ ...value, description: event.target.value }))} /></div>
          <div className="space-y-2"><Label htmlFor="legacy-line-quantity">Qty</Label><Input id="legacy-line-quantity" type="number" min={0.000001} step="any" value={line.quantity} onChange={(event) => setLine((value) => ({ ...value, quantity: Number(event.target.value) }))} /></div>
          <div className="space-y-2"><Label htmlFor="legacy-line-price">Unit price</Label><Input id="legacy-line-price" data-testid="create-invoice-line-unit-price" type="number" min={0} step="0.01" value={line.unitPrice} onChange={(event) => setLine((value) => ({ ...value, unitPrice: Number(event.target.value) }))} /></div>
          <FieldSelect label="Tax" testId="create-invoice-line-tax" value={line.taxId || NONE} onChange={(value) => setLine((current) => ({ ...current, taxId: value === NONE ? "" : value }))} options={[{ value: NONE, label: "No tax" }, ...taxOptions]} />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-sm tabular-nums">
          <span>Subtotal: {formatLegacyAmount(amountUntaxed, currencyCode)}</span>
          <span>Tax: {formatLegacyAmount(amountTax, currencyCode)}</span>
          <strong>Total: {formatLegacyAmount(amountTotal, currencyCode)}</strong>
        </div>
      </ErpModalBody>
      <ErpModalFooter><Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button><Button data-testid="create-invoice-save-draft" onClick={() => void save()} disabled={!canSave}>{documentKind === "bill" ? "Save bill draft" : t("accounting.forms.newInvoice.saveDraft")}</Button></ErpModalFooter>
    </ErpModalContent>
  </Dialog>
}

function formatLegacyAmount(value: number, currencyCode?: string): string {
  try {
    return new Intl.NumberFormat(undefined, currencyCode
      ? { style: "currency", currency: currencyCode }
      : { maximumFractionDigits: 2 }).format(value)
  } catch {
    return String(value)
  }
}

function ReadinessMessage({ children }: { children: string }) {
  return <p className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-(--panel-padding) py-(--item-padding) text-sm text-destructive" role="status">{children}</p>
}
