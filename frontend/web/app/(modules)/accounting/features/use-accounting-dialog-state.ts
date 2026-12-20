"use client"

import type { HistoryItem } from "../../messages/whatsapp-history-types"
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"
import type { AccountingReadinessAction, FormConfig, AccountAccount,
  EntityRow,
} from "@lumiere/ui"
import type { ChatterTarget } from "@/lib/record-chatter"
import type { AccountMove } from "@lumiere/query-hooks/hooks/accounting"
import type { AccountingCsvImportKind } from "./accounting-helpers"

export function useAccountingDialogState(accountingActiveTab: string) {
  const [promptWorkspace, setPromptWorkspace] = useState<string | null>(null)
  const [moduleFormWorkspace, setModuleFormWorkspace] = useState<string | null>(null)
  const [invoiceDocBusy, setInvoiceDocBusy] = useState<"download" | "send" | "archive" | null>(null)
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string; history?: HistoryItem } | null>(null)
  // Invoice detail modal
  const [selectedInvoice, setSelectedInvoice] = useState<AccountMove | null>(null)
  // Invoice/bill record sheet (row click on invoices/bills tabs)
  const [invoiceSheetRecord, setInvoiceSheetRecord] = useState<EntityRow | null>(null)
  // Create invoice / bill modals
  const [showCreateInvoice, setShowCreateInvoice] = useState(false)
  const [assistantFormRequest, setAssistantFormRequest] = useState<{ tabId: string; prompt: string; scopeKey: string } | null>(null)
  const [showCreateBill, setShowCreateBill] = useState(false)
  const [readinessAction, setReadinessAction] = useState<AccountingReadinessAction | undefined>()
  const [pendingAccountingAction, setPendingAccountingAction] = useState<{
    action: AccountingReadinessAction
    onReady: () => void
  } | null>(null)
  useEffect(() => { setReadinessAction(undefined) }, [accountingActiveTab])
  const [creditNoteSource, setCreditNoteSource] = useState<AccountMove | null>(null)
  // Analytic row editors (click row on Analytic tabs)
  const [analyticAccountEdit, setAnalyticAccountEdit] = useState<EntityRow | null>(null)
  const [analyticLineEdit, setAnalyticLineEdit] = useState<EntityRow | null>(null)
  const [analyticDistEdit, setAnalyticDistEdit] = useState<EntityRow | null>(null)
  const [bankStatementDetail, setBankStatementDetail] = useState<EntityRow | null>(null)
  const [bankLineCreateOpen, setBankLineCreateOpen] = useState(false)
  const [bankLineEdit, setBankLineEdit] = useState<EntityRow | null>(null)
  const [bankLineMatchFocus, setBankLineMatchFocus] = useState<EntityRow | null>(null)
  const [bankLinkLocked, setBankLinkLocked] = useState(false)
  const [paymentOperationsLocked, setPaymentOperationsLocked] = useState(false)
  const bankLinkLockRef = useRef(false)
  const handleBankLinkLock = useCallback((locked: boolean) => {
    bankLinkLockRef.current = locked
    setBankLinkLocked(locked)
  }, [])
  const [reconciliationWidgetEdit, setReconciliationWidgetEdit] = useState<EntityRow | null>(null)
  const [fiscalYearEdit, setFiscalYearEdit] = useState<EntityRow | null>(null)
  const [fiscalSetupOpen, setFiscalSetupOpen] = useState(false)
  const [fiscalSetupError, setFiscalSetupError] = useState<string | null>(null)
  const [accountPeriodEdit, setAccountPeriodEdit] = useState<EntityRow | null>(null)
  const [csvKind, setCsvKind] = useState<AccountingCsvImportKind | null>(null)
  const [registerPaymentForId, setRegisterPaymentForId] = useState<bigint | null>(null)
  const [registerPaymentError, setRegisterPaymentError] = useState<string | null>(null)
  const [reconcilePaymentOpen, setReconcilePaymentOpen] = useState(false)
  const [reconcilePaymentError, setReconcilePaymentError] = useState<string | null>(null)
  const [journalEdit, setJournalEdit] = useState<EntityRow | null>(null)
  const [paymentTermLineEdit, setPaymentTermLineEdit] = useState<EntityRow | null>(null)
  const [selectedFixedAsset, setSelectedFixedAsset] = useState<EntityRow | null>(null)
  const [depreciationLineCreateOpen, setDepreciationLineCreateOpen] = useState(false)
  const [intercompanyRuleEdit, setIntercompanyRuleEdit] = useState<EntityRow | null>(null)
  const [intercompanyTxCreateOpen, setIntercompanyTxCreateOpen] = useState(false)
  const [intercompanyTxCreateModel, setIntercompanyTxCreateModel] = useState("account.move")
  const [intercompanyTxError, setIntercompanyTxError] = useState<EntityRow | null>(null)
  const [moveLineEdit, setMoveLineEdit] = useState<EntityRow | null>(null)
  const [chatterTarget, setChatterTarget] = useState<ChatterTarget | null>(null)
  const [glDrilldownAccount, setGlDrilldownAccount] = useState<AccountAccount | null>(null)

  return {
    promptWorkspace, setPromptWorkspace,
    moduleFormWorkspace, setModuleFormWorkspace,
    invoiceDocBusy, setInvoiceDocBusy,
    quickActionForm, setQuickActionForm,
    selectedInvoice, setSelectedInvoice,
    invoiceSheetRecord, setInvoiceSheetRecord,
    showCreateInvoice, setShowCreateInvoice,
    assistantFormRequest, setAssistantFormRequest,
    showCreateBill, setShowCreateBill,
    readinessAction, setReadinessAction,
    pendingAccountingAction, setPendingAccountingAction,
    creditNoteSource, setCreditNoteSource,
    analyticAccountEdit, setAnalyticAccountEdit,
    analyticLineEdit, setAnalyticLineEdit,
    analyticDistEdit, setAnalyticDistEdit,
    bankStatementDetail, setBankStatementDetail,
    bankLineCreateOpen, setBankLineCreateOpen,
    bankLineEdit, setBankLineEdit,
    bankLineMatchFocus, setBankLineMatchFocus,
    bankLinkLocked, setBankLinkLocked,
    paymentOperationsLocked, setPaymentOperationsLocked,
    bankLinkLockRef,
    handleBankLinkLock,
    reconciliationWidgetEdit, setReconciliationWidgetEdit,
    fiscalYearEdit, setFiscalYearEdit,
    fiscalSetupOpen, setFiscalSetupOpen,
    fiscalSetupError, setFiscalSetupError,
    accountPeriodEdit, setAccountPeriodEdit,
    csvKind, setCsvKind,
    registerPaymentForId, setRegisterPaymentForId,
    registerPaymentError, setRegisterPaymentError,
    reconcilePaymentOpen, setReconcilePaymentOpen,
    reconcilePaymentError, setReconcilePaymentError,
    journalEdit, setJournalEdit,
    paymentTermLineEdit, setPaymentTermLineEdit,
    selectedFixedAsset, setSelectedFixedAsset,
    depreciationLineCreateOpen, setDepreciationLineCreateOpen,
    intercompanyRuleEdit, setIntercompanyRuleEdit,
    intercompanyTxCreateOpen, setIntercompanyTxCreateOpen,
    intercompanyTxCreateModel, setIntercompanyTxCreateModel,
    intercompanyTxError, setIntercompanyTxError,
    moveLineEdit, setMoveLineEdit,
    chatterTarget, setChatterTarget,
    glDrilldownAccount, setGlDrilldownAccount,
  }
}

export type AccountingDialogState = ReturnType<typeof useAccountingDialogState>
