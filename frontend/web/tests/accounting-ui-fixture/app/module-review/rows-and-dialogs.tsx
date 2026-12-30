"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { ChartOfAccountsView } from "@lumiere/ui/accounting-components/chart-of-accounts-view"
import { ConsolidationWorkspace } from "@lumiere/ui/accounting-components/consolidation-workspace"
import { PurchasingOperationDialogs } from "../../../../app/(modules)/purchasing/purchasing-operation-dialogs"

const noWrite = async () => {}

/** Tables whose rows open a record: the row for a mouse, the name for a keyboard. */
export function OpenableRows() {
  const [opened, setOpened] = useState("none")
  const [processed, setProcessed] = useState(0)
  return (
    <div className="space-y-6">
      <p data-testid="row-result">{`Opened ${opened}, processed ${processed}`}</p>
      <ChartOfAccountsView
        accounts={[
          { id: 1, code: "1000", name: "Cash on hand", internalGroup: "Asset", openingBalance: 1200 },
          { id: 2, code: "1100", name: "Accounts receivable", internalGroup: "Asset", openingBalance: 600 },
        ]}
        onAccountClick={(account) => setOpened(String(account.name))}
      />
      <ConsolidationWorkspace
        consolidationAccounts={[]}
        consolidationJournals={[{ id: 8n, name: "January close", periodName: "2026-01", state: { tag: "Draft" } }]}
        eliminationEntries={[]}
        onCreateConsolidationAccount={noWrite}
        onUpdateConsolidationAccount={noWrite}
        onCreateConsolidationJournal={noWrite}
        onCreateEliminationEntry={noWrite}
        onProcessConsolidation={() => setProcessed((count) => count + 1)}
        onValidateConsolidation={noWrite}
        onCancelConsolidation={noWrite}
        onMatchEliminationEntries={noWrite}
        onUnmatchEliminationEntry={noWrite}
      />
    </div>
  )
}

export function VendorBid() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Record vendor bid</button>
      <PurchasingOperationDialogs
        request={open ? { kind: "add-rfq-bid", rfqId: "9" } : null}
        defaultCurrencyId={1n}
        options={{
          requisitions: [], rfqs: [{ value: "9", currencyId: "1", label: "RFQ/9" }], rfqBids: [],
          vendors: [{ value: "22", label: "Kigali Steel" }], products: [], uoms: [], purchaseOrders: [], purchaseReturns: [],
          journals: [], expenseAccounts: [], payableAccounts: [],
        }}
        t={t}
        onDismiss={() => setOpen(false)}
        onApproveSupplierIntake={noWrite}
        onCreateRfq={noWrite}
        onAddRfqBid={noWrite}
        onAwardRfqBid={noWrite}
        onCreatePurchaseReturn={noWrite}
        onCreateVendorCredit={noWrite}
      />
    </>
  )
}
