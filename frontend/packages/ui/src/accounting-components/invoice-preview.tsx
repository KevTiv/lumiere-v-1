"use client"

import { cn } from "../lib/utils"
import type { InvoiceTotals } from "./invoice-math"

export interface InvoicePreviewLine {
  key: string
  description: string
  quantity: number
  unitPrice: number
  discount: number
  taxLabel?: string
  total: number
}

export interface InvoicePreviewModel {
  kind: "invoice" | "bill"
  /** Document number; empty while the document is still a draft being composed. */
  number?: string
  statusLabel?: string
  partnerName?: string
  invoiceDate?: string
  dueDate?: string
  reference?: string
  paymentReference?: string
  currencyCode?: string
  lines: InvoicePreviewLine[]
  totals: InvoiceTotals
  /** Amount still unpaid, shown under the total when it differs. */
  amountDue?: number
  notes?: string
}

export function formatInvoiceAmount(value: number, currencyCode?: string): string {
  try {
    return new Intl.NumberFormat(undefined, currencyCode && /^[A-Za-z]{3}$/.test(currencyCode)
      ? { style: "currency", currency: currencyCode.toUpperCase() }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
  } catch {
    return value.toFixed(2)
  }
}

function formatDate(value?: string): string {
  if (!value) return "—"
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(parsed)
}

/**
 * The invoice as a printable sheet. Always light-on-white so a printout matches the screen in
 * dark mode too.
 */
export function InvoicePreview({
  model,
  className,
  printRoot = false,
}: {
  model: InvoicePreviewModel
  className?: string
  /** Marks this sheet as the one the print stylesheet isolates; use `PrintableInvoice` instead. */
  printRoot?: boolean
}) {
  const money = (value: number) => formatInvoiceAmount(value, model.currencyCode)
  const title = model.kind === "bill" ? "Bill" : "Invoice"
  return (
    <article
      data-testid="invoice-preview"
      data-invoice-print-root={printRoot ? "" : undefined}
      className={cn(
        "mx-auto w-full max-w-3xl rounded-(--panel-radius) border border-border bg-white p-6 text-sm text-[#18181b] shadow-sm [color-scheme:light] sm:p-8",
        className,
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
          <p className="mt-1 text-[#52525b]">{model.number || "Draft — number assigned on posting"}</p>
        </div>
        {model.statusLabel ? (
          <span className="rounded-full border border-[#d4d4d8] px-3 py-1 text-xs font-medium text-[#18181b]">
            {model.statusLabel}
          </span>
        ) : null}
      </header>

      <section className="mt-6 grid gap-4 sm:grid-cols-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-[#52525b]">
            {model.kind === "bill" ? "Vendor" : "Bill to"}
          </p>
          <p className="mt-1 font-medium">{model.partnerName || "—"}</p>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-right sm:text-left">
          <dt className="text-[#52525b]">{model.kind === "bill" ? "Bill date" : "Issued"}</dt>
          <dd className="font-medium">{formatDate(model.invoiceDate)}</dd>
          <dt className="text-[#52525b]">Due</dt>
          <dd className="font-medium">{formatDate(model.dueDate)}</dd>
          {model.reference ? (
            <>
              <dt className="text-[#52525b]">Reference</dt>
              <dd className="font-medium">{model.reference}</dd>
            </>
          ) : null}
          {model.paymentReference ? (
            <>
              <dt className="text-[#52525b]">Payment ref.</dt>
              <dd className="font-medium">{model.paymentReference}</dd>
            </>
          ) : null}
        </dl>
      </section>

      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[420px] border-collapse">
          <thead>
            <tr className="border-b border-[#d4d4d8] text-left text-xs uppercase tracking-wide text-[#52525b]">
              <th className="py-2 pr-2 font-medium">Description</th>
              <th className="px-2 py-2 text-right font-medium">Qty</th>
              <th className="px-2 py-2 text-right font-medium">Price</th>
              <th className="py-2 pl-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            {model.lines.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-6 text-center text-[#52525b]">
                  No lines yet.
                </td>
              </tr>
            ) : (
              model.lines.map((line) => (
                <tr key={line.key} className="border-b border-[#e4e4e7] align-top">
                  <td className="py-2 pr-2">
                    <span className="font-medium">{line.description || "—"}</span>
                    {line.discount > 0 || line.taxLabel ? (
                      <span className="block text-xs text-[#52525b]">
                        {[line.discount > 0 ? `${line.discount}% off` : "", line.taxLabel ?? ""].filter(Boolean).join(" · ")}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{line.quantity}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{money(line.unitPrice)}</td>
                  <td className="py-2 pl-2 text-right font-medium tabular-nums">{money(line.total)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <dl className="mt-4 ml-auto grid w-full max-w-xs grid-cols-2 gap-y-1">
        <dt className="text-[#52525b]">Subtotal</dt>
        <dd className="text-right tabular-nums">{money(model.totals.subtotal)}</dd>
        {model.totals.taxBreakdown.length > 0
          ? model.totals.taxBreakdown.map((entry) => (
              <div key={entry.label} className="contents">
                <dt className="text-[#52525b]">{entry.label}</dt>
                <dd className="text-right tabular-nums">{money(entry.amount)}</dd>
              </div>
            ))
          : (
              <>
                <dt className="text-[#52525b]">Tax</dt>
                <dd className="text-right tabular-nums">{money(model.totals.tax)}</dd>
              </>
            )}
        <dt className="mt-1 border-t border-[#d4d4d8] pt-2 font-semibold">Total</dt>
        <dd className="mt-1 border-t border-[#d4d4d8] pt-2 text-right text-base font-semibold tabular-nums">
          {money(model.totals.total)}
        </dd>
        {model.amountDue !== undefined && Math.abs(model.amountDue - model.totals.total) > 0.005 ? (
          <>
            <dt className="text-[#52525b]">Amount due</dt>
            <dd className="text-right font-medium tabular-nums">{money(model.amountDue)}</dd>
          </>
        ) : null}
      </dl>

      {model.notes?.trim() ? (
        <section className="mt-6 border-t border-[#e4e4e7] pt-4">
          <p className="text-xs uppercase tracking-wide text-[#52525b]">Notes</p>
          <p className="mt-1 whitespace-pre-wrap text-sm">{model.notes}</p>
        </section>
      ) : null}
    </article>
  )
}
