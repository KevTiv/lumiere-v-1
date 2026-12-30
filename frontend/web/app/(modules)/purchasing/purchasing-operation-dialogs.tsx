"use client"

import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react"
import type { TFunction } from "i18next"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader, ModalStack } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { Label } from "@lumiere/ui/components/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { Textarea } from "@lumiere/ui/components/textarea"
import { useChangedSinceOpen, useDiscardGuard } from "@lumiere/ui/forms/use-discard-guard"
import { selectedRfqCurrencyId } from "./purchase-order-forms"
import {
  buildVendorCreditPreview,
  type AccountMoveLineSummaryRow,
  type AccountMoveSummaryRow,
  type CurrencyPrecisionRow,
  type PurchaseOrderLineSummaryRow,
  type PurchaseOrderSummaryRow,
  type PurchaseReturnLineRow,
  type PurchaseReturnSummaryRow,
} from "./lib/vendor-return-credit-preview"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

export interface PurchasingDialogOption {
  value: string
  label: string
  disabled?: boolean
}

export interface CreatePurchaseRfqFormPayload {
  requisitionId: bigint | null
  currencyId: bigint
  notes: string | null
  lines: Array<{
    productId: bigint
    productUom: bigint
    productUomQty: number
    name: string | null
    sequence: number
  }>
  metadata: null
}

export interface AddPurchaseRfqBidFormPayload {
  rfqId: bigint
  partnerId: bigint
  currencyId: bigint
  priceUnit: number
  notes: string | null
}

export interface AwardPurchaseRfqBidFormPayload {
  rfqId: string
  bidId: string
}

export interface CreatePurchaseReturnFormPayload {
  purchaseOrderId: bigint
  partnerId: bigint
  returnReason: string
  lines: Array<{
    purchaseOrderLineId: bigint | null
    productId: bigint
    productUom: bigint
    productUomQty: number
    priceUnit: number
    toRefund: boolean
  }>
}

export interface CreateVendorCreditFormPayload {
  /** Workflow actions key purchase returns by their serialized record id. */
  purchaseReturnId: string
  params: {
    journalId: bigint
    expenseAccountId: bigint
    payableAccountId: bigint
    metadata?: string | null
  }
}

export interface PurchasingPoLineDialogOption extends PurchasingDialogOption {
  orderId: string
  partnerId: string
  productId: string
  productUom: string
  priceUnit: number
  qtyReceived: number
  qtyInvoiced: number
}

export interface VendorCreditPreviewContext {
  purchaseReturns: readonly PurchaseReturnSummaryRow[]
  purchaseReturnLines: readonly PurchaseReturnLineRow[]
  purchaseOrders: readonly PurchaseOrderSummaryRow[]
  purchaseOrderLines: readonly PurchaseOrderLineSummaryRow[]
  accountMoves: readonly AccountMoveSummaryRow[]
  accountMoveLines: readonly AccountMoveLineSummaryRow[]
  currencies: readonly CurrencyPrecisionRow[]
  accountLabelById: ReadonlyMap<string, string>
  journalLabelById: ReadonlyMap<string, string>
  productLabelById: ReadonlyMap<string, string>
}

export type PurchasingOperationDialogRequest =
  | { kind: "approve-supplier-intake"; intakeId: string; intakeLabel: string }
  | { kind: "create-rfq"; requisitionId?: string }
  | { kind: "add-rfq-bid"; rfqId?: string }
  | { kind: "award-rfq-bid"; rfqId?: string; bidId?: string }
  | { kind: "create-purchase-return"; purchaseOrderId?: string; partnerId?: string }
  | { kind: "create-vendor-credit"; purchaseReturnId?: string }

export interface PurchasingRfqBidDialogOption extends PurchasingDialogOption {
  rfqId: string
}

export interface PurchasingRfqDialogOption extends PurchasingDialogOption {
  currencyId: string
}

export interface PurchasingOperationDialogOptions {
  requisitions: PurchasingDialogOption[]
  rfqs: PurchasingRfqDialogOption[]
  rfqBids: PurchasingRfqBidDialogOption[]
  vendors: PurchasingDialogOption[]
  products: PurchasingDialogOption[]
  uoms: PurchasingDialogOption[]
  purchaseOrders: PurchasingDialogOption[]
  purchaseOrderLines?: PurchasingPoLineDialogOption[]
  purchaseReturns: PurchasingDialogOption[]
  journals: PurchasingDialogOption[]
  expenseAccounts: PurchasingDialogOption[]
  payableAccounts: PurchasingDialogOption[]
  vendorCreditContext?: VendorCreditPreviewContext
}

export interface PurchasingOperationDialogsProps {
  request: PurchasingOperationDialogRequest | null
  defaultCurrencyId: bigint | null
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onApproveSupplierIntake: (payload: { intakeId: string; partnerId: string }) => Promise<unknown>
  onCreateRfq: (payload: CreatePurchaseRfqFormPayload) => Promise<unknown>
  onAddRfqBid: (payload: AddPurchaseRfqBidFormPayload) => Promise<unknown>
  onAwardRfqBid: (payload: AwardPurchaseRfqBidFormPayload) => Promise<unknown>
  onCreatePurchaseReturn: (payload: CreatePurchaseReturnFormPayload) => Promise<unknown>
  onCreateVendorCredit: (payload: CreateVendorCreditFormPayload) => Promise<unknown>
}

const NONE_VALUE = "__none__"

function requiredId(value: string, label: string, t: TFunction): bigint {
  const normalized = value.trim()
  if (!/^\d+$/.test(normalized) || BigInt(normalized) <= 0n) {
    throw new Error(t("purchasing.forms.validation.required", { defaultValue: "{{label}} is required", label }))
  }
  return BigInt(normalized)
}

function requiredIdString(value: string, label: string, t: TFunction): string {
  return requiredId(value, label, t).toString()
}

function optionalId(value: string, t: TFunction): bigint | null {
  return value && value !== NONE_VALUE ? requiredId(value, t("purchasing.forms.fields.selection", { defaultValue: "Selection" }), t) : null
}

function finiteNumber(value: string, label: string, minimum: number, t: TFunction): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new Error(t("purchasing.forms.validation.minimum", { defaultValue: "{{label}} must be {{minimum}}", label, minimum: minimum > 0 ? t("purchasing.forms.validation.greaterThanZero", { defaultValue: "greater than zero" }) : t("purchasing.forms.validation.zeroOrGreater", { defaultValue: "zero or greater" }) }))
  }
  return parsed
}

interface ChoiceFieldProps {
  id: string
  label: string
  value: string
  options: PurchasingDialogOption[]
  onValueChange: (value: string) => void
  placeholder: string
  optional?: boolean
  t: TFunction
}

function ChoiceField({
  id,
  label,
  value,
  options,
  onValueChange,
  placeholder,
  optional = false,
  t,
}: ChoiceFieldProps) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value || undefined} onValueChange={onValueChange}>
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {optional ? <SelectItem value={NONE_VALUE}>{t("purchasing.forms.common.none", { defaultValue: "None" })}</SelectItem> : null}
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("purchasing.forms.common.noChoices", { defaultValue: "No choices are available." })}</p>
      ) : null}
    </div>
  )
}

interface OperationDialogProps {
  title: string
  description: string
  submitLabel: string
  /** True once the user has changed a field; closing then asks before discarding. */
  dirty: boolean
  pending: boolean
  submitDisabled?: boolean
  error: string | null
  onDismiss: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  children: ReactNode
  t: TFunction
}

function OperationDialog({
  title,
  description,
  submitLabel,
  dirty,
  pending,
  submitDisabled = false,
  error,
  onDismiss,
  onSubmit,
  children,
  t,
}: OperationDialogProps) {
  const formId = useId()
  const { requestClose, discardPrompt } = useDiscardGuard({ dirty, pending, onClose: onDismiss })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
      <ErpModalContent size="form">
        <ErpModalHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </ErpModalHeader>
        {discardPrompt}
        <ErpModalBody>
          <ValidatedForm id={formId} onSubmit={onSubmit}>
            <ModalStack>
              {error ? (
                <p role="alert" className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-3 py-2 text-destructive">
                  {error}
                </p>
              ) : null}
              <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4 border-0 p-0">
                {children}
              </fieldset>
            </ModalStack>
          </ValidatedForm>
        </ErpModalBody>
        <ErpModalFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={requestClose}>
            {t("purchasing.forms.common.cancel", { defaultValue: "Cancel" })}
          </Button>
          <Button type="submit" form={formId} disabled={pending || submitDisabled}>
            {pending ? t("purchasing.forms.common.saving", { defaultValue: "Saving…" }) : submitLabel}
          </Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}

function useAsyncSubmit(onDismiss: () => void) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (submit: () => Promise<unknown>) => {
    setError(null)
    setPending(true)
    try {
      await submit()
      onDismiss()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
    }
  }

  return { pending, error, run }
}

function ApproveSupplierIntakeDialog({ request, options, t, onDismiss, onSubmit }: {
  request: Extract<PurchasingOperationDialogRequest, { kind: "approve-supplier-intake" }>
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onSubmit: PurchasingOperationDialogsProps["onApproveSupplierIntake"]
}) {
  const [partnerId, setPartnerId] = useState("")
  const dirty = useChangedSinceOpen({ partnerId })
  const submission = useAsyncSubmit(onDismiss)
  return (
    <OperationDialog
      title={t("purchasing.forms.intakeApproval.title", { defaultValue: "Approve supplier intake" })}
      description={t("purchasing.forms.intakeApproval.description", {
        defaultValue: "Select the vendor to link to this supplier request. Approval requires a different person from the submitter.",
      })}
      submitLabel={t("purchasing.forms.intakeApproval.submit", { defaultValue: "Approve supplier" })}
      dirty={dirty}
      pending={submission.pending}
      error={submission.error}
      onDismiss={onDismiss}
      t={t}
      onSubmit={(event) => {
        event.preventDefault()
        void submission.run(() => onSubmit({
          intakeId: request.intakeId,
          partnerId: requiredIdString(
            partnerId,
            t("purchasing.forms.fields.vendor", { defaultValue: "Vendor" }),
            t,
          ),
        }))
      }}
    >
      <p>{request.intakeLabel}</p>
      <ChoiceField
        id="intake-approval-vendor"
        label={t("purchasing.forms.fields.vendor", { defaultValue: "Vendor" })}
        value={partnerId}
        options={options.vendors}
        onValueChange={setPartnerId}
        placeholder={t("purchasing.forms.placeholders.vendor", { defaultValue: "Select a vendor" })}
        t={t}
      />
    </OperationDialog>
  )
}

interface CreateRfqDialogProps {
  request: Extract<PurchasingOperationDialogRequest, { kind: "create-rfq" }>
  currencyId: bigint | null
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onSubmit: (payload: CreatePurchaseRfqFormPayload) => Promise<unknown>
}

function CreateRfqDialog({ request, currencyId, options, t, onDismiss, onSubmit }: CreateRfqDialogProps) {
  const [requisitionId, setRequisitionId] = useState(request.requisitionId ?? NONE_VALUE)
  const [productId, setProductId] = useState("")
  const [uomId, setUomId] = useState("")
  const [quantity, setQuantity] = useState("1")
  const [lineName, setLineName] = useState("")
  const [notes, setNotes] = useState("")
  const dirty = useChangedSinceOpen({ requisitionId, productId, uomId, quantity, lineName, notes })
  const submission = useAsyncSubmit(onDismiss)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submission.run(async () => {
      if (currencyId == null || currencyId <= 0n) throw new Error(t("purchasing.forms.validation.noCurrency", { defaultValue: "No active currency is available" }))
      await onSubmit({
        requisitionId: optionalId(requisitionId, t),
        currencyId,
        notes: notes.trim() || null,
        lines: [{
          productId: requiredId(productId, t("purchasing.forms.fields.product", { defaultValue: "Product" }), t),
          productUom: requiredId(uomId, t("purchasing.forms.fields.uom", { defaultValue: "Unit of measure" }), t),
          productUomQty: finiteNumber(quantity, t("purchasing.forms.fields.quantity", { defaultValue: "Quantity" }), Number.MIN_VALUE, t),
          name: lineName.trim() || null,
          sequence: 10,
        }],
        metadata: null,
      })
    })
  }

  return (
    <OperationDialog
      title={t("purchasing.forms.rfq.title", { defaultValue: "Create request for quotation" })}
      description={t("purchasing.forms.rfq.description", { defaultValue: "Create an RFQ with its first requested product line." })}
      submitLabel={t("purchasing.ops.createRfq", { defaultValue: "Create RFQ" })}
      dirty={dirty}
      pending={submission.pending}
      error={submission.error}
      onDismiss={onDismiss}
      onSubmit={submit}
      t={t}
    >
      <ChoiceField id="rfq-requisition" label={t("purchasing.forms.fields.requisition", { defaultValue: "Requisition" })} value={requisitionId} options={options.requisitions} onValueChange={setRequisitionId} placeholder={t("purchasing.forms.placeholders.requisition", { defaultValue: "Select a requisition" })} optional t={t} />
      <ChoiceField id="rfq-product" label={t("purchasing.forms.fields.product", { defaultValue: "Product" })} value={productId} options={options.products} onValueChange={setProductId} placeholder={t("purchasing.forms.placeholders.product", { defaultValue: "Select a product" })} t={t} />
      <ChoiceField id="rfq-uom" label={t("purchasing.forms.fields.uom", { defaultValue: "Unit of measure" })} value={uomId} options={options.uoms} onValueChange={setUomId} placeholder={t("purchasing.forms.placeholders.uom", { defaultValue: "Select a unit" })} t={t} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="rfq-quantity">{t("purchasing.forms.fields.quantity", { defaultValue: "Quantity" })}</Label>
          <Input id="rfq-quantity" type="number" min="0" step="any" required value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="rfq-line-name">{t("purchasing.forms.fields.lineDescription", { defaultValue: "Line description" })}</Label>
          <Input id="rfq-line-name" value={lineName} onChange={(event) => setLineName(event.target.value)} />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="rfq-notes">{t("purchasing.forms.fields.notes", { defaultValue: "Notes" })}</Label>
        <Textarea id="rfq-notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
      </div>
    </OperationDialog>
  )
}

interface AddRfqBidDialogProps {
  request: Extract<PurchasingOperationDialogRequest, { kind: "add-rfq-bid" }>
  currencyId: bigint | null
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onSubmit: (payload: AddPurchaseRfqBidFormPayload) => Promise<unknown>
}

function AddRfqBidDialog({ request, options, t, onDismiss, onSubmit }: AddRfqBidDialogProps) {
  const [rfqId, setRfqId] = useState(request.rfqId ?? "")
  const [partnerId, setPartnerId] = useState("")
  const [priceUnit, setPriceUnit] = useState("0")
  const [notes, setNotes] = useState("")
  const dirty = useChangedSinceOpen({ rfqId, partnerId, priceUnit, notes })
  const submission = useAsyncSubmit(onDismiss)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submission.run(async () => {
      const currencyId = selectedRfqCurrencyId(options.rfqs, rfqId)
      if (currencyId == null) throw new Error(t("purchasing.forms.validation.noCurrency", { defaultValue: "The selected RFQ currency is unavailable" }))
      await onSubmit({
        rfqId: requiredId(rfqId, t("purchasing.forms.fields.rfq", { defaultValue: "RFQ" }), t),
        partnerId: requiredId(partnerId, t("purchasing.forms.fields.vendor", { defaultValue: "Vendor" }), t),
        currencyId,
        priceUnit: finiteNumber(priceUnit, t("purchasing.forms.fields.unitPrice", { defaultValue: "Unit price" }), 0, t),
        notes: notes.trim() || null,
      })
    })
  }

  return (
    <OperationDialog
      title={t("purchasing.forms.rfqBid.title", { defaultValue: "Add RFQ bid" })}
      description={t("purchasing.forms.rfqBid.description", { defaultValue: "Record a vendor's quoted unit price." })}
      submitLabel={t("purchasing.ops.addRfqBid", { defaultValue: "Add RFQ bid" })}
      dirty={dirty}
      pending={submission.pending}
      error={submission.error}
      onDismiss={onDismiss}
      onSubmit={submit}
      t={t}
    >
      <ChoiceField id="bid-rfq" label={t("purchasing.forms.fields.rfq", { defaultValue: "RFQ" })} value={rfqId} options={options.rfqs} onValueChange={setRfqId} placeholder={t("purchasing.forms.placeholders.rfq", { defaultValue: "Select an RFQ" })} t={t} />
      <ChoiceField id="bid-vendor" label={t("purchasing.forms.fields.vendor", { defaultValue: "Vendor" })} value={partnerId} options={options.vendors} onValueChange={setPartnerId} placeholder={t("purchasing.forms.placeholders.vendor", { defaultValue: "Select a vendor" })} t={t} />
      <div className="space-y-2">
        <Label htmlFor="bid-price">{t("purchasing.forms.fields.unitPrice", { defaultValue: "Unit price" })}</Label>
        <Input id="bid-price" type="number" min="0" step="any" required value={priceUnit} onChange={(event) => setPriceUnit(event.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="bid-notes">{t("purchasing.forms.fields.notes", { defaultValue: "Notes" })}</Label>
        <Textarea id="bid-notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
      </div>
    </OperationDialog>
  )
}

interface AwardRfqBidDialogProps {
  request: Extract<PurchasingOperationDialogRequest, { kind: "award-rfq-bid" }>
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onSubmit: (payload: AwardPurchaseRfqBidFormPayload) => Promise<unknown>
}

function AwardRfqBidDialog({ request, options, t, onDismiss, onSubmit }: AwardRfqBidDialogProps) {
  const [rfqId, setRfqId] = useState(request.rfqId ?? "")
  const [bidId, setBidId] = useState(request.bidId ?? "")
  const dirty = useChangedSinceOpen({ rfqId, bidId })
  const submission = useAsyncSubmit(onDismiss)
  const bidOptions = options.rfqBids.filter((option) => option.rfqId === rfqId)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submission.run(() =>
      onSubmit({
        rfqId: requiredIdString(rfqId, t("purchasing.forms.fields.rfq", { defaultValue: "RFQ" }), t),
        bidId: requiredIdString(bidId, t("purchasing.forms.fields.rfqBid", { defaultValue: "RFQ bid" }), t),
      }),
    )
  }

  return (
    <OperationDialog
      title={t("purchasing.forms.rfqAward.title", { defaultValue: "Award RFQ bid" })}
      description={t("purchasing.forms.rfqAward.description", {
        defaultValue: "Select an open RFQ and one of its submitted bids.",
      })}
      submitLabel={t("purchasing.ops.awardRfqBid", { defaultValue: "Award RFQ bid" })}
      dirty={dirty}
      pending={submission.pending}
      error={submission.error}
      onDismiss={onDismiss}
      onSubmit={submit}
      t={t}
    >
      <ChoiceField
        id="award-rfq"
        label={t("purchasing.forms.fields.rfq", { defaultValue: "RFQ" })}
        value={rfqId}
        options={options.rfqs.filter((rfq) => options.rfqBids.some((bid) => bid.rfqId === rfq.value))}
        onValueChange={(value) => {
          setRfqId(value)
          setBidId("")
        }}
        placeholder={t("purchasing.forms.placeholders.rfq", { defaultValue: "Select an RFQ" })}
        t={t}
      />
      <ChoiceField
        id="award-rfq-bid"
        label={t("purchasing.forms.fields.submittedBid", { defaultValue: "Submitted bid" })}
        value={bidId}
        options={bidOptions}
        onValueChange={setBidId}
        placeholder={rfqId ? t("purchasing.forms.placeholders.submittedBid", { defaultValue: "Select a submitted bid" }) : t("purchasing.forms.placeholders.rfqFirst", { defaultValue: "Select an RFQ first" })}
        t={t}
      />
    </OperationDialog>
  )
}

interface CreatePurchaseReturnDialogProps {
  request: Extract<PurchasingOperationDialogRequest, { kind: "create-purchase-return" }>
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onSubmit: (payload: CreatePurchaseReturnFormPayload) => Promise<unknown>
}

function CreatePurchaseReturnDialog({ request, options, t, onDismiss, onSubmit }: CreatePurchaseReturnDialogProps) {
  const [purchaseOrderId, setPurchaseOrderId] = useState(request.purchaseOrderId ?? "")
  const [purchaseOrderLineId, setPurchaseOrderLineId] = useState("")
  const [partnerId, setPartnerId] = useState(request.partnerId ?? "")
  const [reason, setReason] = useState("")
  const [productId, setProductId] = useState("")
  const [uomId, setUomId] = useState("")
  const [quantity, setQuantity] = useState("1")
  const [priceUnit, setPriceUnit] = useState("0")
  const [toRefund, setToRefund] = useState(true)
  const dirty = useChangedSinceOpen({ purchaseOrderId, purchaseOrderLineId, partnerId, reason, productId, uomId, quantity, priceUnit, toRefund })
  const submission = useAsyncSubmit(onDismiss)

  const orderLinesForPo = useMemo(
    () => (options.purchaseOrderLines ?? []).filter((line) => line.orderId === purchaseOrderId),
    [options.purchaseOrderLines, purchaseOrderId],
  )

  const handleOrderChange = (nextOrderId: string) => {
    setPurchaseOrderId(nextOrderId)
    setPurchaseOrderLineId("")
  }

  const handleOrderLineChange = (nextLineId: string) => {
    setPurchaseOrderLineId(nextLineId)
    if (!nextLineId || nextLineId === NONE_VALUE) return
    const selected = orderLinesForPo.find((line) => line.value === nextLineId)
    if (!selected) return
    if (selected.partnerId) setPartnerId(selected.partnerId)
    if (selected.productId) setProductId(selected.productId)
    if (selected.productUom) setUomId(selected.productUom)
    if (Number.isFinite(selected.priceUnit)) setPriceUnit(String(selected.priceUnit))
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submission.run(() => onSubmit({
      purchaseOrderId: requiredId(purchaseOrderId, t("purchasing.forms.fields.purchaseOrder", { defaultValue: "Purchase order" }), t),
      partnerId: requiredId(partnerId, t("purchasing.forms.fields.vendor", { defaultValue: "Vendor" }), t),
      // This value is persisted as business data and must not vary by UI locale.
      returnReason: reason.trim() || "Purchase return",
      lines: [{
        purchaseOrderLineId: optionalId(purchaseOrderLineId, t),
        productId: requiredId(productId, t("purchasing.forms.fields.product", { defaultValue: "Product" }), t),
        productUom: requiredId(uomId, t("purchasing.forms.fields.uom", { defaultValue: "Unit of measure" }), t),
        productUomQty: finiteNumber(quantity, t("purchasing.forms.fields.quantity", { defaultValue: "Quantity" }), Number.MIN_VALUE, t),
        priceUnit: finiteNumber(priceUnit, t("purchasing.forms.fields.unitPrice", { defaultValue: "Unit price" }), 0, t),
        toRefund,
      }],
    }))
  }

  return (
    <OperationDialog
      title={t("purchasing.forms.purchaseReturn.title", { defaultValue: "Create purchase return" })}
      description={t("purchasing.forms.purchaseReturn.description", { defaultValue: "Record the vendor, source PO line, reason, and quantity being returned." })}
      submitLabel={t("purchasing.ops.createPurchaseReturn", { defaultValue: "Create purchase return" })}
      dirty={dirty}
      pending={submission.pending}
      error={submission.error}
      onDismiss={onDismiss}
      onSubmit={submit}
      t={t}
    >
      <ChoiceField id="return-order" label={t("purchasing.forms.fields.purchaseOrder", { defaultValue: "Purchase order" })} value={purchaseOrderId} options={options.purchaseOrders} onValueChange={handleOrderChange} placeholder={t("purchasing.forms.placeholders.purchaseOrder", { defaultValue: "Select a purchase order" })} t={t} />
      {orderLinesForPo.length > 0 ? (
        <ChoiceField
          id="return-order-line"
          label={t("purchasing.forms.fields.purchaseOrderLine", { defaultValue: "Purchase order line (links return to posted bill)" })}
          value={purchaseOrderLineId}
          options={orderLinesForPo}
          onValueChange={handleOrderLineChange}
          placeholder={t("purchasing.forms.placeholders.purchaseOrderLine", { defaultValue: "Select a PO line" })}
          optional
          t={t}
        />
      ) : null}
      <ChoiceField id="return-vendor" label={t("purchasing.forms.fields.vendor", { defaultValue: "Vendor" })} value={partnerId} options={options.vendors} onValueChange={setPartnerId} placeholder={t("purchasing.forms.placeholders.vendor", { defaultValue: "Select a vendor" })} t={t} />
      <div className="space-y-2">
        <Label htmlFor="return-reason">{t("purchasing.forms.fields.returnReason", { defaultValue: "Return reason" })}</Label>
        <Textarea id="return-reason" required value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
      <ChoiceField id="return-product" label={t("purchasing.forms.fields.product", { defaultValue: "Product" })} value={productId} options={options.products} onValueChange={setProductId} placeholder={t("purchasing.forms.placeholders.product", { defaultValue: "Select a product" })} t={t} />
      <ChoiceField id="return-uom" label={t("purchasing.forms.fields.uom", { defaultValue: "Unit of measure" })} value={uomId} options={options.uoms} onValueChange={setUomId} placeholder={t("purchasing.forms.placeholders.uom", { defaultValue: "Select a unit" })} t={t} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="return-quantity">{t("purchasing.forms.fields.quantity", { defaultValue: "Quantity" })}</Label>
          <Input id="return-quantity" type="number" min="0" step="any" required value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="return-price">{t("purchasing.forms.fields.unitPrice", { defaultValue: "Unit price" })}</Label>
          <Input id="return-price" type="number" min="0" step="any" required value={priceUnit} onChange={(event) => setPriceUnit(event.target.value)} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm" htmlFor="return-refund">
        <input id="return-refund" type="checkbox" checked={toRefund} onChange={(event) => setToRefund(event.target.checked)} />
        {t("purchasing.forms.purchaseReturn.refundableLine", { defaultValue: "Create a refundable return line" })}
      </label>
    </OperationDialog>
  )
}

interface CreateVendorCreditDialogProps {
  request: Extract<PurchasingOperationDialogRequest, { kind: "create-vendor-credit" }>
  options: PurchasingOperationDialogOptions
  t: TFunction
  onDismiss: () => void
  onSubmit: (payload: CreateVendorCreditFormPayload) => Promise<unknown>
}

function formatCreditAmount(amount: number, decimals: number, currencyCode: string | null): string {
  const formatted = amount.toFixed(Math.max(0, Math.min(6, decimals)))
  return currencyCode ? `${formatted} ${currencyCode}` : formatted
}

function CreateVendorCreditDialog({ request, options, t, onDismiss, onSubmit }: CreateVendorCreditDialogProps) {
  const [purchaseReturnId, setPurchaseReturnId] = useState(request.purchaseReturnId ?? "")
  const [sourceBillId, setSourceBillId] = useState("")
  const [journalId, setJournalId] = useState("")
  const [expenseAccountId, setExpenseAccountId] = useState("")
  const [payableAccountId, setPayableAccountId] = useState("")
  // Accounts filled in from the posted bill are not the user's edits.
  const [prefill, setPrefill] = useState({ journalId: "", expenseAccountId: "", payableAccountId: "" })
  const selectionChanged = useChangedSinceOpen({ purchaseReturnId, sourceBillId })
  const dirty = selectionChanged || journalId !== prefill.journalId ||
    expenseAccountId !== prefill.expenseAccountId || payableAccountId !== prefill.payableAccountId
  const submission = useAsyncSubmit(onDismiss)

  const previewContext = options.vendorCreditContext
  const preview = useMemo(() => {
    if (!previewContext || !purchaseReturnId) return null
    return buildVendorCreditPreview({
      purchaseReturnId,
      sourceBillId: sourceBillId || null,
      purchaseReturns: previewContext.purchaseReturns,
      purchaseReturnLines: previewContext.purchaseReturnLines,
      purchaseOrders: previewContext.purchaseOrders,
      purchaseOrderLines: previewContext.purchaseOrderLines,
      accountMoves: previewContext.accountMoves,
      accountMoveLines: previewContext.accountMoveLines,
      currencies: previewContext.currencies,
    })
  }, [previewContext, purchaseReturnId, sourceBillId])

  useEffect(() => {
    if (preview?.status !== "ready") return
    setJournalId(preview.plan.journalId)
    setPayableAccountId(preview.plan.payableAccountId)
    const firstExpense = preview.plan.expenseLines[0]?.expenseAccountId
    if (firstExpense) setExpenseAccountId(firstExpense)
    setPrefill((previous) => ({
      journalId: preview.plan.journalId,
      expenseAccountId: firstExpense || previous.expenseAccountId,
      payableAccountId: preview.plan.payableAccountId,
    }))
  }, [preview])

  const handleReturnChange = (nextReturnId: string) => {
    setPurchaseReturnId(nextReturnId)
    setSourceBillId("")
  }

  const blockedForReview = preview?.status === "blocked"

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (blockedForReview) return
    const metadata =
      preview?.status === "ready"
        ? JSON.stringify({ source_bill_id: Number(preview.plan.sourceBillId) })
        : null
    void submission.run(() => onSubmit({
      purchaseReturnId: requiredIdString(purchaseReturnId, t("purchasing.forms.fields.purchaseReturn", { defaultValue: "Purchase return" }), t),
      params: {
        journalId: requiredId(journalId, t("purchasing.forms.fields.journal", { defaultValue: "Journal" }), t),
        expenseAccountId: requiredId(expenseAccountId, t("purchasing.forms.fields.expenseAccount", { defaultValue: "Expense account" }), t),
        payableAccountId: requiredId(payableAccountId, t("purchasing.forms.fields.payableAccount", { defaultValue: "Payable account" }), t),
        metadata,
      },
    }))
  }

  const labelForAccount = (id: string) => previewContext?.accountLabelById.get(id) ?? `Account #${id}`
  const labelForJournal = (id: string) => previewContext?.journalLabelById.get(id) ?? `Journal #${id}`
  const labelForProduct = (id: string) => previewContext?.productLabelById.get(id) ?? `Product #${id}`

  return (
    <OperationDialog
      title={t("purchasing.forms.vendorCredit.title", { defaultValue: "Create vendor credit" })}
      description={t("purchasing.forms.vendorCredit.description", { defaultValue: "Review the proportional vendor credit derived from the posted vendor bill." })}
      submitLabel={t("purchasing.ops.createVendorCredit", { defaultValue: "Create vendor credit" })}
      dirty={dirty}
      pending={submission.pending}
      submitDisabled={blockedForReview}
      error={submission.error}
      onDismiss={onDismiss}
      onSubmit={submit}
      t={t}
    >
      <ChoiceField id="credit-return" label={t("purchasing.forms.fields.purchaseReturn", { defaultValue: "Purchase return" })} value={purchaseReturnId} options={options.purchaseReturns} onValueChange={handleReturnChange} placeholder={t("purchasing.forms.placeholders.purchaseReturn", { defaultValue: "Select a purchase return" })} t={t} />
      {preview?.status === "blocked" && preview.candidateBills && preview.candidateBills.length > 1 ? (
        <ChoiceField
          id="credit-source-bill"
          label={t("purchasing.forms.fields.sourceBill", { defaultValue: "Posted vendor bill" })}
          value={sourceBillId}
          options={preview.candidateBills.map((bill) => ({ value: bill.billId, label: bill.billName }))}
          onValueChange={setSourceBillId}
          placeholder={t("purchasing.forms.placeholders.sourceBill", { defaultValue: "Select the source posted bill" })}
          t={t}
        />
      ) : null}
      {preview?.status === "blocked" ? (
        <div role="alert" data-testid="vendor-credit-blocked-review" className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <p className="font-medium">{t("purchasing.forms.vendorCredit.blockedTitle", { defaultValue: "Blocked for manual review" })}</p>
          <p className="mt-1">{preview.message}</p>
        </div>
      ) : null}
      {preview?.status === "ready" ? (
        <div data-testid="vendor-credit-preview" className="space-y-2 rounded-(--panel-radius) border bg-muted/40 px-3 py-2.5 text-sm">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium">{t("purchasing.forms.vendorCredit.sourceBill", { defaultValue: "Linked posted bill" })}</span>
            <span className="font-mono text-xs">{preview.plan.sourceBillName}</span>
          </div>
          <div className="text-xs text-muted-foreground">
            {labelForJournal(preview.plan.journalId)} · {labelForAccount(preview.plan.payableAccountId)}
          </div>
          <ul className="space-y-1 border-t pt-2">
            {preview.plan.expenseLines.map((line) => (
              <li key={line.purchaseReturnLineId} className="flex items-baseline justify-between gap-2 text-xs">
                <span className="min-w-0 truncate">
                  {labelForProduct(line.productId)} ({line.returnQuantity}/{line.billedQuantity}) · {labelForAccount(line.expenseAccountId)}
                  {line.isFinalReturn ? ` · ${t("purchasing.forms.vendorCredit.finalRemainder", { defaultValue: "final return remainder" })}` : ""}
                </span>
                <span className="shrink-0 font-medium tabular-nums">
                  {formatCreditAmount(line.subtotalDoc, preview.plan.currencyDecimals, preview.plan.currencyCode)}
                </span>
              </li>
            ))}
            {preview.plan.taxLines.map((tax) => (
              <li key={`${tax.taxId}-${tax.taxAccountId}`} className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                <span className="min-w-0 truncate">
                  {tax.name} · {labelForAccount(tax.taxAccountId)}
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatCreditAmount(tax.amountDoc, preview.plan.currencyDecimals, preview.plan.currencyCode)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex items-baseline justify-between border-t pt-2 font-medium">
            <span>{t("purchasing.forms.vendorCredit.totalCredit", { defaultValue: "Proportional vendor credit" })}</span>
            <span className="tabular-nums">
              {formatCreditAmount(preview.plan.amountTotalDoc, preview.plan.currencyDecimals, preview.plan.currencyCode)}
            </span>
          </div>
        </div>
      ) : null}
      <ChoiceField id="credit-journal" label={t("purchasing.forms.fields.journal", { defaultValue: "Journal" })} value={journalId} options={options.journals} onValueChange={setJournalId} placeholder={t("purchasing.forms.placeholders.journal", { defaultValue: "Select a journal" })} t={t} />
      <ChoiceField id="credit-expense-account" label={t("purchasing.forms.fields.expenseAccount", { defaultValue: "Expense account" })} value={expenseAccountId} options={options.expenseAccounts} onValueChange={setExpenseAccountId} placeholder={t("purchasing.forms.placeholders.expenseAccount", { defaultValue: "Select an expense account" })} t={t} />
      <ChoiceField id="credit-payable-account" label={t("purchasing.forms.fields.payableAccount", { defaultValue: "Payable account" })} value={payableAccountId} options={options.payableAccounts} onValueChange={setPayableAccountId} placeholder={t("purchasing.forms.placeholders.payableAccount", { defaultValue: "Select a payable account" })} t={t} />
    </OperationDialog>
  )
}

export function PurchasingOperationDialogs({
  request,
  defaultCurrencyId,
  options,
  t,
  onDismiss,
  onApproveSupplierIntake,
  onCreateRfq,
  onAddRfqBid,
  onAwardRfqBid,
  onCreatePurchaseReturn,
  onCreateVendorCredit,
}: PurchasingOperationDialogsProps) {
  if (request == null) return null

  switch (request.kind) {
    case "approve-supplier-intake":
      return <ApproveSupplierIntakeDialog request={request} options={options} t={t} onDismiss={onDismiss} onSubmit={onApproveSupplierIntake} />
    case "create-rfq":
      return <CreateRfqDialog request={request} currencyId={defaultCurrencyId} options={options} t={t} onDismiss={onDismiss} onSubmit={onCreateRfq} />
    case "add-rfq-bid":
      return <AddRfqBidDialog request={request} currencyId={defaultCurrencyId} options={options} t={t} onDismiss={onDismiss} onSubmit={onAddRfqBid} />
    case "award-rfq-bid":
      return <AwardRfqBidDialog request={request} options={options} t={t} onDismiss={onDismiss} onSubmit={onAwardRfqBid} />
    case "create-purchase-return":
      return <CreatePurchaseReturnDialog request={request} options={options} t={t} onDismiss={onDismiss} onSubmit={onCreatePurchaseReturn} />
    case "create-vendor-credit":
      return <CreateVendorCreditDialog request={request} options={options} t={t} onDismiss={onDismiss} onSubmit={onCreateVendorCredit} />
  }
}
