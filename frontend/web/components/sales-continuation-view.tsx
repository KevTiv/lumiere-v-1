"use client"

import { useEffect, useId, useRef, useState } from "react"
import { CreditCard, FileText, Receipt, Truck } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import {
  ProcessBranch,
  ProcessCard,
  ProcessStep,
} from "@lumiere/ui/components/process-tree"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { accountPaymentHref, invoiceRecordPageHref, saleOrderRecordPageHref, stockTransferRecordPageHref } from "@lumiere/erp-shared/record-links"
import { salesPermissionError } from "../lib/assistant-permissions"
import { advanceSales, combinedTotal, orderBalance, type Share, salesCommands, type SalesPermission, type SalesProgress } from "../lib/sales-continuation"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

const fields = {
  invoice: [
    ["journalId", "Sales journal ID"],
    ["defaultIncomeAccountId", "Income account ID"],
    ["receivableAccountId", "Receivable account ID"],
  ],
  postInvoice: [
    ["cogsAccountId", "Cost of goods sold account ID"],
    ["inventoryAccountId", "Inventory account ID"],
  ],
  receive: [
    ["journalId", "Bank or cash journal ID"],
    ["date", "Date received"],
    ["ref", "Receipt reference"],
  ],
} as const

type Props = {
  read: () => Promise<SalesProgress>
  previewOrders?: (progress: SalesProgress, input: string) => Promise<Share[]>
  permitted: SalesPermission
  write: (progress: SalesProgress, values: Record<string, string>) => Promise<void>
}

export function SalesContinuationView({ read, permitted, write, previewOrders }: Props) {
  const pickerId = useId()
  const [progress, setProgress] = useState<SalesProgress>()
  const [percentage, setPercentage] = useState("")
  const [otherOrders, setOtherOrders] = useState("")
  const [shares, setShares] = useState<Share[]>()
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [creditId, setCreditId] = useState("")
  const [authorized, setAuthorized] = useState(false)
  const refundable = progress?.credits?.filter(c => c.residual > 0 && c.refundIds.length < 64)
  const credit = refundable?.find(c => String(c.creditId) === creditId) ?? refundable?.[0]
  const orders = shares?.map(part => {
    const balance = orderBalance(part)
    const amount = Number(amounts[part.orderId] ?? balance)
    return amount === balance ? part : { ...part, amount }
  })
  function clearSelection() {
    setPercentage("")
    setOtherOrders("")
    setShares(undefined)
    setAmounts({})
    setCreditId("")
    setAuthorized(false)
  }
  async function preview() {
    if (!progress || !previewOrders || pending.current) return
    pending.current = true
    setBusy(true)
    setMessage("")
    setShares(undefined)
    setAmounts({})
    setAuthorized(false)
    try {
      const result = await previewOrders(progress, otherOrders)
      if (active.current) setShares(result)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load the other orders.")
    } finally { pending.current = false; setBusy(false) }
  }
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [alternative, setAlternative] = useState<keyof typeof salesCommands>()
  const [review, setReview] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const active = useRef(false)
  const pending = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  async function run(values?: Record<string, string>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setMessage("")
    try {
      if (progress && values && alternative === "combined") {
        if (!shares || !previewOrders || JSON.stringify(await previewOrders(progress, otherOrders)) !== JSON.stringify(shares)) {
          throw new Error("The linked balances changed. Refresh and review the orders again.")
        }
      }
      const current = progress && values ? await advanceSales(alternative ? { ...progress, stage: alternative, orders: orders ?? progress.orders } : progress, read,
        (resource, action) => active.current && permitted(resource, action),
        step => write(step, values), values) : await read()
      if (!active.current) return
      setProgress(current)
      setReview(false)
      setUncertain(false)
    } catch (error) {
      setUncertain(true)
      setReview(false)
      setMessage(error instanceof Error ? error.message : "The outcome is unconfirmed. Refresh the records.")
    } finally {
      clearSelection()
      setAlternative(undefined)
      pending.current = false
      setBusy(false)
    }
  }

  const stage = alternative ?? progress?.stage
  const commandStage = stage && stage !== "approval" && stage !== "settled" && stage !== "credited" ? stage : undefined
  const command = commandStage && salesCommands[commandStage]
  const denial = commandStage && salesPermissionError(commandStage, permitted)
  const inputs = stage === "invoice" || stage === "credit" ? fields.invoice :
    stage === "postInvoice" || stage === "postCredit" ? fields.postInvoice :
    stage === "refund" ? [["journalId", "Bank or cash journal ID"], ["date", "Refund date"], ["ref", "Refund reference"]] :
    stage === "receive" || stage === "deposit" || stage === "combined" ? fields.receive : []
  const maximum = stage === "deposit" ? progress?.amount : progress?.balance
  const inputStyle = "mt-1 block min-h-9 w-full rounded-md border bg-background px-2 text-sm"
  return (
    <section aria-label="Sales workflow" aria-busy={busy} className="space-y-2 border-t pt-3 text-sm">
      {progress && !uncertain && <>
        <ProcessCard>
          <div className="px-(--panel-padding) py-2.5">
            <ProcessBranch
              title={`Order #${String(progress.orderId)}`}
              summary={
                stage === "settled"
                  ? "Reconciled · Invoice balance 0"
                  : stage === "approval"
                    ? `Waiting for ${progress.paymentId ? "payment" : "Sales"} approval`
                    : `${1 + (progress.pickingIds.length ? 1 : 0) + (progress.invoiceIds.length ? 1 : 0) + (progress.paymentIds.length ? 1 : 0)} of 4 stages linked`
              }
            >
              <ProcessStep
                icon={<FileText />}
                iconTone="category-1"
                title={`Order #${String(progress.orderId)}`}
                href={saleOrderRecordPageHref(progress.orderId)}
                status="done"
                statusLabel="Linked"
              />
              {progress.pickingIds.map((id) => (
                <ProcessStep
                  key={`delivery-${String(id)}`}
                  icon={<Truck />}
                  iconTone="category-4"
                  title={`Delivery #${String(id)}`}
                  href={stockTransferRecordPageHref(id)}
                  status={stage === "deliver" ? "attention" : "done"}
                  statusLabel={stage === "deliver" ? "Open" : "Linked"}
                />
              ))}
              {progress.invoiceIds.map((id) => (
                <ProcessStep
                  key={`invoice-${String(id)}`}
                  icon={<Receipt />}
                  iconTone="category-5"
                  title={`Invoice #${String(id)}`}
                  href={invoiceRecordPageHref(id)}
                  status={stage === "postInvoice" ? "attention" : "done"}
                  statusLabel={stage === "postInvoice" ? "Draft" : "Linked"}
                />
              ))}
              {progress.paymentIds.map((id) => (
                <ProcessStep
                  key={`payment-${String(id)}`}
                  icon={<CreditCard />}
                  iconTone="success"
                  title={`Payment #${String(id)}`}
                  href={accountPaymentHref(id)}
                  status={stage === "settled" ? "done" : "attention"}
                  statusLabel={stage === "settled" ? "Settled" : "Linked"}
                />
              ))}
            </ProcessBranch>
          </div>
        </ProcessCard>
        {stage === "approval" && <p role="status">
          Waiting for {progress.paymentId ? "payment" : "Sales"} approval. Refresh after the reviewer decides.
          {progress.approvalHref && <> <a className="underline" href={progress.approvalHref}>Open approval</a></>}
        </p>}
        {stage === "settled" && <p role="status" className="font-medium">Reconciled · Invoice balance 0</p>}
        {progress.returnId && <p>Return #{String(progress.returnId)} · {progress.returnQuantity} units · {progress.returnReason}</p>}
        {progress.returnPickingId && <a className="underline" href={stockTransferRecordPageHref(progress.returnPickingId)}>Incoming transfer #{String(progress.returnPickingId)}</a>}
        {progress.replacements?.map(replacement => <p key={String(replacement.orderId)}>
          <a className="underline" href={saleOrderRecordPageHref(replacement.orderId)}>Replacement #{String(replacement.orderId)}</a>
          {" · "}Return #{String(replacement.returnId)} · {replacement.state} · {replacement.total} in currency #{String(progress.currencyId)}
          {replacement.state === "draft" && ". Confirm separately in Sales. Return credit and payment are separate."}
        </p>)}
        {progress.creditId && <a className="block underline" href={invoiceRecordPageHref(progress.creditId)}>Credit note #{String(progress.creditId)} · {progress.creditValue}</a>}
        {stage === "credited" && <p role="status">Credit note posted.</p>}
        {progress.credits?.map(c => <p key={String(c.creditId)}>
          Return #{String(c.returnId)} · Credit #{String(c.creditId)} · Outstanding {c.residual}
          {c.refundIds.map(id => <a key={String(id)} className="ml-1 underline" href={accountPaymentHref(id)}>Refund #{String(id)}</a>)}
        </p>)}
        {progress.orders?.map(part => <p key={part.orderId}>Order #{part.orderId} · Apply {combinedTotal([part])} of {orderBalance(part)}</p>)}
        {stage === "reconcileRefund" && <p>Apply refund to credit #{String(progress.refundCredit?.creditId)} · {progress.paymentAmount}</p>}
        {progress.bankLineId && <p>Bank statement line #{String(progress.bankLineId)} · {progress.bankSettled ? "Reconciled" : "Pending approval or completion"}</p>}
        {!review && progress.alternatives?.map(next => {
          const [label] = salesCommands[next]
          return (next !== "combined" || previewOrders) && !salesPermissionError(next, permitted) && <Button key={next} type="button" variant="outline" size="sm" disabled={busy}
            onClick={() => { setAlternative(next); setReview(true) }}>Review · {label}</Button>
        })}
        {command && <>
          <p>Customer #{String(progress.partnerId)} · {progress.amount} in currency #{String(progress.currencyId)}</p>
          {!!progress.due && <p>Ready to invoice · {progress.due}</p>}
          {stage === "postInvoice" ? <p>Invoice #{String(progress.invoiceId)} · Balance {progress.balance}</p> :
            progress.balances?.map(([id, amount]) => <p key={id}>Invoice #{id} · Balance {amount}</p>)}
          {stage === "reconcile" && <p>Apply in order to {progress.allocationIds?.map(id => `#${id}`).join(", ")}.</p>}
          {stage === "receive" && (progress.balances?.length ?? 0) > 1 && <p>Payments apply to the invoices above in order, up to {progress.balance}.</p>}
          {stage === "credit" && <p>Credit amount · {progress.creditValue}</p>}
          {progress.paymentReference && <p>Receipt {progress.paymentReference} · {progress.paymentAmount}</p>}
          {denial ? <p>{denial}</p> :
            !review ? <Button type="button" size="sm" disabled={busy} onClick={() => setReview(true)}>Review · {command[0]}</Button> :
              <ValidatedForm key={stage} className="space-y-2" onChange={event => {
                if (!(event.target instanceof HTMLInputElement && event.target.type === "checkbox")) setAuthorized(false)
              }} onSubmit={event => {
                event.preventDefault()
                event.stopPropagation()
                const values: Record<string, string> = {}
                new FormData(event.currentTarget).forEach((value, key) => { values[key] = String(value).trim() })
                void run(values)
              }}>
                {stage === "deliver" && <>
                  <p>Delivery #{String(progress.pickingId)} · Enter a positive quantity for each item. Remaining units go on backorder.</p>
                  {progress.shipment.map(move => (
                    <label key={String(move.moveId)} className="block text-xs">
                      {move.name} · Delivered out of {move.quantity}{move.recorded > 0 && " (saved in Inventory)"}
                      <input className="mt-1 block min-h-9 w-full rounded-md border bg-background px-2 text-sm" required
                        name={`quantity-${move.moveId}`} type="number" step="any" min="0" max={move.quantity}
                        defaultValue={move.recorded || move.quantity} readOnly={move.recorded > 0} disabled={busy} />
                    </label>
                  ))}
                </>}
                {stage === "invoice" && !!progress.items?.length && <label className="block text-xs">
                  Percentage of each remaining billable line (optional)
                  <input className={inputStyle} type="number" step="0.01" min="0.01" max="100" name="percentage" value={percentage}
                    disabled={busy} onChange={event => setPercentage(event.target.value)} />
                  {percentage && <span>Invoice amount · {Number(((progress.due ?? 0) * Number(percentage) / 100).toFixed(6))}</span>}
                </label>}
                {stage === "invoice" && !percentage && progress.items?.filter(item => item.quantity > 0).map(item =>
                  <label key={item.id} className="block text-xs">
                    {item.name} · Invoice up to {item.quantity} units now
                    <input className={inputStyle} type="number" step="any" min="0" max={item.quantity}
                      name={`invoice-${item.id}`} required defaultValue={item.quantity} disabled={busy} />
                  </label>)}
                {stage === "combined" && <>
                  <label>Other order IDs, separated by commas
                    <input className={inputStyle} value={otherOrders} disabled={busy} required
                      onChange={event => { setShares(undefined); setOtherOrders(event.target.value) }} />
                  </label>
                  <Button type="button" disabled={busy || !otherOrders} size="sm" onClick={() => void preview()}>Check balances</Button>
                  {orders && <>
                    <p>Enter the amount received for each order. Payments apply to invoices in the order shown.</p>
                    {orders.map(part => <div key={part.orderId}>
                      <p>Order #{part.orderId} · {part.balances.map(([key,n]) => `Invoice #${key} · ${n}`).join(", ")}</p>
                      <label className="block text-xs">Payment for order #{part.orderId} · Up to {orderBalance(part)}
                        <input className={inputStyle} name={`share-${part.orderId}`} type="number" step="0.000001"
                          min="0.000001" max={orderBalance(part)} required disabled={busy} readOnly={part.sequence === 64}
                          value={amounts[part.orderId] ?? orderBalance(part)}
                          onChange={event => setAmounts({ ...amounts, [part.orderId]: event.target.value })} />
                      </label>
                    </div>)}
                    <label>{orders.some(part => part.amount !== undefined) ? "Total" : "Full"} payment received
                      <input className={inputStyle} name="amount" readOnly value={combinedTotal(orders)} />
                    </label>
                  </>}
                </>}
                {stage === "refund" && credit && <>
                  <label htmlFor={pickerId}>Credit to refund</label>
                  <Select name="creditId" required disabled={busy} value={String(credit.creditId)}
                    onValueChange={value => { setCreditId(value); setAuthorized(false) }}>
                    <SelectTrigger id={pickerId} className="min-h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {refundable?.map(c =>
                        <SelectItem key={String(c.creditId)} value={String(c.creditId)}>Credit #{String(c.creditId)} · {c.residual}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <label>Refund amount · Up to {credit.residual}
                    <input key={String(credit.creditId)} className={inputStyle} name="amount" type="number" required
                      step="0.000001" min="0.000001" max={credit.residual} defaultValue={credit.residual}
                      disabled={busy} readOnly={credit.refundIds.length === 63} />
                  </label>
                  <p>This records an outbound payment in the ledger. It does not send funds to the customer.</p>
                </>}
                {stage === "startReturn" && <>
                  <label htmlFor={pickerId}>Delivered item</label>
                  <Select name="lineId" required disabled={busy} defaultValue={progress.returnable?.[0]?.id}
                    onValueChange={() => setAuthorized(false)}>
                    <SelectTrigger id={pickerId} className="min-h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {progress.returnable?.map(item => <SelectItem key={item.id} value={item.id}>{item.name} · {item.quantity} delivered</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <label>Quantity returned<input className={inputStyle} name="quantity" required type="number" step="any" min="0" disabled={busy} /></label>
                  <label>Reason for return<input className={inputStyle} name="reason" required maxLength={240} disabled={busy} /></label>
                </>}
                {stage === "exchange" && progress.exchange && <>
                  <p>{progress.exchange.name} · Product #{String(progress.exchange.productId)} · {progress.returnQuantity} × {progress.exchange.priceUnit} per unit</p>
                  <p>Replacement total · {progress.exchange.total} in currency #{String(progress.currencyId)}, including tax</p>
                  <p>This creates a draft for the returned item. Confirm the replacement separately in Sales. No stock, credit or payment will move.</p>
                </>}
                {stage === "bank" && <label>Statement line ID matching the full balance of {progress.balance}
                  <input className={inputStyle} name="bankLineId" required pattern="[1-9][0-9]*" maxLength={20} disabled={busy}
                    defaultValue={progress.bankSettled ? undefined : progress.bankLineId?.toString()} readOnly={!!progress.bankLineId && !progress.bankSettled} />
                </label>}
                {stage === "deposit" && <p>The deposit will be applied when posted invoices cover it.</p>}
                {(stage === "receive" || stage === "deposit") && <label className="block text-xs">
                  Amount received
                  <input className="mt-1 block min-h-9 w-full rounded-md border bg-background px-2 text-sm" required
                    name="amount" type="number" step="any" min="0" max={maximum}
                    defaultValue={stage === "deposit" ? undefined : maximum} disabled={busy} />
                </label>}
                {inputs.map(([name, label]) => (
                  <label key={name} className="block text-xs">
                    {label}
                    <input className="mt-1 block min-h-9 w-full rounded-md border bg-background px-2 text-sm" required
                      name={name} type={name === "date" ? "date" : "text"} maxLength={name === "ref" ? 120 : 20}
                      pattern={name.endsWith("Id") ? "[1-9][0-9]*" : undefined} disabled={busy} />
                  </label>
                ))}
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" required disabled={busy || (stage === "combined" && !shares)}
                    checked={authorized} onChange={event => setAuthorized(event.target.checked)} />
                  {stage === "deliver" ? "I verified the quantities delivered and any remaining backorder." :
                   stage === "exchange" ? "I verified the return and authorize only this replacement draft." :
                   stage === "receive" || stage === "deposit" || stage === "bank" || stage === "combined" ? "I verified this amount was received and this receipt has not been recorded separately." :
                   stage === "refund" ? "I verified this refund was paid and has not been recorded separately." :
                   "I reviewed the linked records and authorize this step."}
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={busy || (stage === "combined" && !shares)}>{command[0]}</Button>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { clearSelection(); setAlternative(undefined); setReview(false) }}>Cancel</Button>
                </div>
              </ValidatedForm>}
        </>}
      </>}
      {message && <p role="alert" className="break-words text-xs text-destructive">{message}</p>}
      {!review && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
        {busy ? "Checking records…" : progress || uncertain ? "Refresh workflow" : "Continue Sales workflow"}
      </Button>}
    </section>
  )
}
