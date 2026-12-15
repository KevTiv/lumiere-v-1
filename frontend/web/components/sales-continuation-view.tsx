"use client"

import { useEffect, useRef, useState } from "react"
import { Button } from "@lumiere/ui/components/button"
import { accountPaymentHref, invoiceRecordPageHref, stockTransferRecordPageHref } from "@lumiere/erp-shared/record-links"
import { advanceSales, combinedTotal, type Share, salesCommands, type SalesPermission, type SalesProgress } from "../lib/sales-continuation"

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
  const [progress, setProgress] = useState<SalesProgress>()
  const [percentage, setPercentage] = useState("")
  const [otherOrders, setOtherOrders] = useState("")
  const [shares, setShares] = useState<Share[]>()
  function clearSelection() {
    setPercentage("")
    setOtherOrders("")
    setShares(undefined)
  }
  async function preview() {
    if (!progress || !previewOrders || pending.current) return
    pending.current = true
    setBusy(true)
    setMessage("")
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
      const current = progress && values ? await advanceSales(alternative ? { ...progress, stage: alternative, orders: shares ?? progress.orders } : progress, read,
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
  const command = stage && stage !== "approval" && stage !== "settled" && stage !== "credited" ? salesCommands[stage] : undefined
  const allowed = command && permitted(command[1], command[2])
  const inputs = stage === "invoice" || stage === "credit" ? fields.invoice :
    stage === "postInvoice" || stage === "postCredit" ? fields.postInvoice :
    stage === "refund" ? [["journalId", "Bank or cash journal ID"], ["date", "Refund date"], ["ref", "Refund reference"]] :
    stage === "receive" || stage === "deposit" || stage === "combined" ? fields.receive : []
  const maximum = stage === "deposit" ? progress?.amount : progress?.balance
  const inputStyle = "mt-1 block min-h-9 w-full rounded-md border bg-background px-2 text-sm"
  return (
    <section aria-label="Sales workflow" aria-busy={busy} className="space-y-2 border-t pt-3 text-sm">
      {progress && !uncertain && <>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <span>Order #{String(progress.orderId)}</span>
          {progress.pickingIds.map(id => <a key={String(id)} className="underline" href={stockTransferRecordPageHref(id)}>Delivery #{String(id)}</a>)}
          {progress.invoiceIds.map(id => <a key={String(id)} className="underline" href={invoiceRecordPageHref(id)}>Invoice #{String(id)}</a>)}
          {progress.paymentIds.map(id => <a key={String(id)} className="underline" href={accountPaymentHref(id)}>Payment #{String(id)}</a>)}
        </div>
        {stage === "approval" && <p role="status">
          Waiting for {progress.paymentId ? "payment" : "Sales"} approval. Refresh after the reviewer decides.
          {progress.approvalHref && <> <a className="underline" href={progress.approvalHref}>Open approval</a></>}
        </p>}
        {stage === "settled" && <p role="status" className="font-medium">Reconciled · Invoice balance 0</p>}
        {progress.returnId && <p>Return #{String(progress.returnId)} · {progress.returnQuantity} units · {progress.returnReason}</p>}
        {progress.returnPickingId && <a className="underline" href={stockTransferRecordPageHref(progress.returnPickingId)}>Incoming transfer #{String(progress.returnPickingId)}</a>}
        {progress.creditId && <a className="block underline" href={invoiceRecordPageHref(progress.creditId)}>Credit note #{String(progress.creditId)} · {progress.creditValue}</a>}
        {stage === "credited" && <p role="status">Credit note posted.</p>}
        {progress.credits?.map(c => <p key={String(c.creditId)}>
          Return #{String(c.returnId)} · Credit #{String(c.creditId)} · Outstanding {c.residual}
          {c.refundId && <a className="ml-1 underline" href={accountPaymentHref(c.refundId)}>Refund #{String(c.refundId)}</a>}
        </p>)}
        {progress.orders?.map(part => <p key={part.orderId}>Order #{part.orderId} · {combinedTotal([part])}</p>)}
        {stage === "reconcileRefund" && <p>Apply refund to credit #{String(progress.refundCredit?.creditId)} · {progress.paymentAmount}</p>}
        {progress.bankLineId && <p>Bank statement line #{String(progress.bankLineId)} · {progress.bankSettled ? "Reconciled" : "Pending approval or completion"}</p>}
        {!review && progress.alternatives?.map(next => {
          const [label, resource, action] = salesCommands[next]
          return (next !== "combined" || previewOrders) && permitted(resource, action) && <Button key={next} type="button" variant="outline" size="sm" disabled={busy}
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
          {!allowed ? <p>{command[0]} requires {command[1]} {command[2]} permission.</p> :
            !review ? <Button type="button" size="sm" disabled={busy} onClick={() => setReview(true)}>Review · {command[0]}</Button> :
              <form key={stage} className="space-y-2" onSubmit={event => {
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
                  {shares && <>
                    {shares.map(part => <p key={part.orderId}>Order #{part.orderId} · {part.balances.map(([key,n]) => `Invoice #${key} · ${n}`).join(", ")}</p>)}
                    <label>Full payment received<input className={inputStyle} name="amount" readOnly value={combinedTotal(shares)} /></label>
                  </>}
                </>}
                {stage === "refund" && <label>Credit to refund in full
                  <select className={inputStyle} name="creditId" required disabled={busy}>
                    {progress.credits?.filter(c => c.residual > 0 && !c.refundId).map(c =>
                      <option key={String(c.creditId)} value={String(c.creditId)}>Credit #{String(c.creditId)} · {c.residual}</option>)}
                  </select>
                  This records an outbound payment in the ledger. It does not send funds to the customer.
                </label>}
                {stage === "startReturn" && <>
                  <label>Delivered item
                    <select className={inputStyle} name="lineId" required disabled={busy}>
                      {progress.returnable?.map(item => <option key={item.id} value={item.id}>{item.name} · {item.quantity} delivered</option>)}
                    </select>
                  </label>
                  <label>Quantity returned<input className={inputStyle} name="quantity" required type="number" step="any" min="0" disabled={busy} /></label>
                  <label>Reason for return<input className={inputStyle} name="reason" required maxLength={240} disabled={busy} /></label>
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
                  <input key={stage === "combined" ? JSON.stringify(shares) ?? "empty" : percentage} type="checkbox" required disabled={busy || (stage === "combined" && !shares)} />
                  {stage === "deliver" ? "I verified the quantities delivered and any remaining backorder." :
                   stage === "receive" || stage === "deposit" || stage === "bank" || stage === "combined" ? "I verified this amount was received and this receipt has not been recorded separately." :
                   "I reviewed the linked records and authorize this step."}
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={busy || (stage === "combined" && !shares)}>{command[0]}</Button>
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { clearSelection(); setAlternative(undefined); setReview(false) }}>Cancel</Button>
                </div>
              </form>}
        </>}
      </>}
      {message && <p role="alert" className="break-words text-xs text-destructive">{message}</p>}
      {!review && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
        {busy ? "Checking records…" : progress || uncertain ? "Refresh workflow" : "Continue Sales workflow"}
      </Button>}
    </section>
  )
}
