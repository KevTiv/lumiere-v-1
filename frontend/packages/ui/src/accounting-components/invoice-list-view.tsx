"use client"

import { useTableDensity } from "../hooks/use-table-density"
import { TableDensityControl } from "../composed/table-density-control"
import type { AccountMove } from "../lib/accounting-types"
import {
  AccountingWorklistView,
  type AccountingWorklistProps,
} from "./accounting-worklist-view"

export interface InvoiceListViewProps extends AccountingWorklistProps {
  invoices: AccountMove[]
  onSelectInvoice?: (invoice: AccountMove) => void
  onCreateInvoice?: () => void
  onSendInvoice?: (invoice: AccountMove) => void
  onDownloadPdf?: (invoice: AccountMove) => void
  onRecalculateTotals?: (invoice: AccountMove) => void
}

export function InvoiceListView({
  invoices,
  onSelectInvoice,
  onCreateInvoice,
  onSendInvoice,
  onDownloadPdf,
  ...props
}: InvoiceListViewProps) {
  const [density, setDensity] = useTableDensity("accounting-invoices-list")
  return (
    <div
      className="space-y-4 [--table-cell-y:1rem] data-[density=compact]:[--table-cell-y:0.75rem] [&_td]:tabular-nums"
      data-density={density}
      data-testid="finance-money-list"
    >
      <AccountingWorklistView
        viewSettings={
          <TableDensityControl value={density} onChange={setDensity} />
        }
        {...props}
        kind="invoice"
        rows={invoices}
        onSelect={onSelectInvoice}
        onCreate={onCreateInvoice}
        onSend={onSendInvoice}
        onDownload={onDownloadPdf}
      />
    </div>
  )
}
