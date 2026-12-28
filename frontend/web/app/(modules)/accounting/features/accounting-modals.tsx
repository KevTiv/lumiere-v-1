"use client"

import { useHistoryGuard } from "@/lib/whatsapp-submit"
import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { journalLineImportReadinessAction } from "../journal-import-readiness"
import { resolveRuntimeFormRoleId } from "@lumiere/ui/lib/runtime-form-role"
import { useExplainErpError } from "@/lib/erp-ai-context"
import { hasAccountingAuthoringPreview } from "../accounting-authoring-preview"
import type { FormValues } from "@lumiere/ui/lib/form-types"
import { useRouter } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import {
  FormModal,
  CsvImportModal,
  CSV_IMPORT_CONTRACTS,
  RuntimeFormModal,
  useRBAC,
  mergeFieldDefaultValues,
  RecordChatterDialog,
  EntityRecordSheet,
  evaluateAccountingSetupReadiness,
  type FormConfig,
  InvoiceDetailModal,
  CreateInvoiceModal,
  AccountGlDrilldownPanel,
  EntityRow,
} from "@lumiere/ui"
import { usePartnerQuickCreate } from "@/lib/use-partner-quick-create"
import { toCreateCreditNoteParams } from "@/lib/accounting-create-params"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import { ACCOUNT_MOVE_BUNDLE_COLUMNS, parseCsvText } from "@lumiere/erp-shared"
import {
  HISTORICAL_PAYMENT_REPLAY_IMPORT_COLUMNS,
  OUTSTANDING_DOCUMENT_IMPORT_COLUMNS,
} from "@lumiere/erp-shared/outstanding-document-import"
import { readImportFile } from "@/lib/import-spreadsheet-file"
import { readManualAccountInvoiceEffect, type CreateManualAccountInvoiceParams } from "@lumiere/query-hooks/hooks/accounting"
import { toast } from "sonner"
import type React from "react"
import { dateInputToStdbTimestamp, moveTypeTag } from "./accounting-helpers"
import type { AccountingActionsBundle } from "./use-accounting-actions"
import type { AccountingCsvImportBundle } from "./use-accounting-csv-import"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingFormConfigsBundle } from "./use-accounting-form-configs"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"
import type { AccountingRecordSheetsBundle } from "./use-accounting-record-sheets"

export interface AccountingModalsProps {
  organizationId: number
  orgId: bigint
  operatingCompanyId: bigint
  runtimeRoleId: ReturnType<typeof resolveRuntimeFormRoleId>
  router: ReturnType<typeof useRouter>
  explainError: ReturnType<typeof useExplainErpError>
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  historyGuard: ReturnType<typeof useHistoryGuard>
  runMutation: (op: () => Promise<unknown>) => Promise<boolean>
  quickActionConfig: FormConfig
  renderAccountingAuthoringPreview: (values: FormValues, form: FormConfig) => React.ReactNode
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  formConfigs: AccountingFormConfigsBundle
  recordSheets: AccountingRecordSheetsBundle
  actions: AccountingActionsBundle
  csvImport: AccountingCsvImportBundle
  ui: AccountingDialogState
}

export function AccountingModals({
  organizationId,
  orgId,
  operatingCompanyId,
  runtimeRoleId,
  router,
  explainError,
  checkPermission,
  historyGuard,
  runMutation,
  quickActionConfig,
  renderAccountingAuthoringPreview,
  data,
  mutations,
  options,
  formConfigs,
  recordSheets,
  actions,
  csvImport,
  ui,
}: AccountingModalsProps) {
  const { t } = useTranslation()
  const {
    allMoves, allMovesRead, accountMoveLines, invoicePersonalization, invoiceSeller,
  } = data
  const {
    setupFiscalCalendar, invoiceToPayment, cleanupAbandonedImport, csvImports,
    postMove, computeInvoiceTotals, createCreditNote, createManualInvoice,
  } = mutations
  const {
    partnerLabelMap, invoiceCurrencyOptions, manualInvoiceOptions, paymentTermSelectOptions,
    accountingSetup, accountingSetupDataState,
  } = options
  const {
    fiscalSetupFormConfig, registerPaymentInvoicesFormConfig, reconcilePaymentInvoiceFormConfig,
    csvFormConfig, creditNoteFormConfig,
  } = formConfigs
  const { invoiceBillRecordSheet } = recordSheets
  const customerQuickCreate = usePartnerQuickCreate(orgId, operatingCompanyId, "customer")
  const vendorQuickCreate = usePartnerQuickCreate(orgId, operatingCompanyId, "vendor")
  const {
    postDraft, handleInvoiceDownloadPdf, handleInvoiceArchivePdf, handleInvoiceSendEmail,
    draftReviewState, selectedDraftReviewState, selectedInvoiceMoveType,
    draftInvoicePersonalization, quickActionUsable, csvUsable, handleFormSubmit,
  } = actions
  const { importAccountMoveBundle, importOutstandingDocuments } = csvImport
  const {
    invoiceSheetRecord, setInvoiceSheetRecord,
    glDrilldownAccount, setGlDrilldownAccount,
    chatterTarget, setChatterTarget,
    fiscalSetupOpen, setFiscalSetupOpen, fiscalSetupError, setFiscalSetupError,
    registerPaymentForId, setRegisterPaymentForId, registerPaymentError, setRegisterPaymentError,
    reconcilePaymentOpen, setReconcilePaymentOpen, reconcilePaymentError, setReconcilePaymentError,
    csvKind, setCsvKind,
    selectedInvoice, setSelectedInvoice,
    invoiceDocBusy,
    creditNoteSource, setCreditNoteSource,
    showCreateInvoice, setShowCreateInvoice,
    showCreateBill, setShowCreateBill,
    assistantFormRequest, setAssistantFormRequest,
    quickActionForm, setQuickActionForm,
  } = ui

  return (
    <>
      {/* Invoice / bill record sheet (row click on invoices/bills tabs) */}
      <EntityRecordSheet
        open={invoiceSheetRecord != null}
        onOpenChange={(open) => {
          if (!open) setInvoiceSheetRecord(null)
        }}
        config={invoiceBillRecordSheet}
        record={invoiceSheetRecord}
      />

      <AccountGlDrilldownPanel
        account={glDrilldownAccount}
        moveLines={accountMoveLines}
        moves={allMoves}
        partnerLabels={partnerLabelMap}
        open={glDrilldownAccount != null}
        onOpenChange={(open) => {
          if (!open) setGlDrilldownAccount(null)
        }}
      />

      {chatterTarget ? (
        <RecordChatterDialog
          key={`${chatterTarget.resModel}-${chatterTarget.resId.toString()}`}
          open
          onOpenChange={(open) => {
            if (!open) setChatterTarget(null)
          }}
          organizationId={organizationId}
          resModel={chatterTarget.resModel}
          resId={chatterTarget.resId}
          recordTitle={chatterTarget.recordTitle}
        />
      ) : null}

      {fiscalSetupOpen ? (
        <FormModal
          open={fiscalSetupOpen}
          onOpenChange={(open) => {
            setFiscalSetupOpen(open)
            if (!open) setFiscalSetupError(null)
          }}
          config={fiscalSetupFormConfig}
          closeOnSubmit={false}
          submitError={fiscalSetupError}
          onSubmit={async (fd) => {
            setFiscalSetupError(null)
            try {
              await setupFiscalCalendar.mutateAsync({
                fiscalYearName: String(fd.fiscalYearName ?? "").trim(),
                dateFrom: dateInputToStdbTimestamp(fd.dateFrom),
                dateTo: dateInputToStdbTimestamp(fd.dateTo, new Date(`${new Date().getFullYear()}-12-31`)),
                openFirstPeriod: fd.openFirstPeriod !== false && fd.openFirstPeriod !== "false",
              })
              setFiscalSetupOpen(false)
            } catch (e) {
              setFiscalSetupError(e instanceof Error ? e.message : t("common.error.generic"))
            }
          }}
        />
      ) : null}

      {registerPaymentForId != null ? (
        <FormModal
          key={`reg-pay-${registerPaymentForId.toString()}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setRegisterPaymentForId(null)
              setRegisterPaymentError(null)
            }
          }}
          config={registerPaymentInvoicesFormConfig}
          closeOnSubmit={false}
          submitError={registerPaymentError}
          onSubmit={async (fd) => {
            setRegisterPaymentError(null)
            const raw = fd.invoiceIds
            const ids =
              raw != null && String(raw).trim() !== ""
                ? [BigInt(String(raw))]
                : []
            if (ids.length === 0) {
              setRegisterPaymentError(t("common.validation.required"))
              return
            }
            try {
              await invoiceToPayment.registerPayment({
                paymentId: registerPaymentForId,
                invoiceIds: ids,
                isBill: Boolean(fd.isBill),
              })
              setRegisterPaymentForId(null)
            } catch (e) {
              setRegisterPaymentError(e instanceof Error ? e.message : String(e))
            }
          }}
          isPending={invoiceToPayment.isPending}
        />
      ) : null}

      {reconcilePaymentOpen ? (
        <FormModal
          key="reconcile-payment-invoice"
          open
          onOpenChange={(o) => {
            if (!o) {
              setReconcilePaymentOpen(false)
              setReconcilePaymentError(null)
            }
          }}
          config={reconcilePaymentInvoiceFormConfig}
          closeOnSubmit={false}
          submitError={reconcilePaymentError}
          onSubmit={async (fd) => {
            setReconcilePaymentError(null)
            const paymentMoveId = optionalBigIntU64(fd.paymentMoveId)
            const invoiceMoveId = optionalBigIntU64(fd.invoiceMoveId)
            if (!paymentMoveId || !invoiceMoveId) {
              setReconcilePaymentError(t("common.validation.required"))
              return
            }
            try {
              await invoiceToPayment.reconcilePayment({
                paymentMoveId,
                invoiceMoveId,
              })
              setReconcilePaymentOpen(false)
            } catch (e) {
              setReconcilePaymentError(e instanceof Error ? e.message : String(e))
            }
          }}
          isPending={invoiceToPayment.isPending}
        />
      ) : null}

      {csvKind && csvUsable && csvFormConfig ? (
        <CsvImportModal
          fileReader={readImportFile}
          trackedImport={
            csvKind === "accountMove" ||
            csvKind === "outstandingDocuments" ||
            csvKind === "historicalDocumentsForPaymentReplay"
              ? undefined
              : { companyId: operatingCompanyId }
          }
          organizationId={orgId}
          companyId={operatingCompanyId}
          abandonedAccountingCleanup={
            (csvKind === "accountMove" ||
              csvKind === "outstandingDocuments" ||
              csvKind === "historicalDocumentsForPaymentReplay") &&
            operatingCompanyId > 0n &&
            checkPermission("account_move", "delete").allowed
              ? {
                  companyId: operatingCompanyId,
                  authorized: true,
                  pendingJobId: cleanupAbandonedImport.isPending
                    ? String(cleanupAbandonedImport.variables ?? "")
                    : null,
                  onCleanup: (parentJobId) =>
                    cleanupAbandonedImport.mutateAsync(parentJobId),
                }
              : undefined
          }
          tableName={{
            account: "account_account",
            accountMove: "account_move_line",
            outstandingDocuments: "account_move_line",
            historicalDocumentsForPaymentReplay: "account_move_line",
            accountMoveLine: "account_move_line",
            tax: "account_tax",
            budget: "crossovered_budget",
            budgetLine: "crossovered_budget_lines",
            analytic: "account_analytic_account",
          }[csvKind]}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          columns={
            csvKind === "accountMove"
              ? ACCOUNT_MOVE_BUNDLE_COLUMNS
              : csvKind === "outstandingDocuments"
                ? OUTSTANDING_DOCUMENT_IMPORT_COLUMNS
                : csvKind === "historicalDocumentsForPaymentReplay"
                  ? HISTORICAL_PAYMENT_REPLAY_IMPORT_COLUMNS
                  : CSV_IMPORT_CONTRACTS[
                      csvKind === "tax"
                        ? "taxRate"
                        : csvKind === "analytic"
                          ? "analyticAccount"
                          : csvKind
                    ]
          }
          templateFileName={
            csvKind === "accountMove"
              ? "accounting-journal-entry-with-lines-template.csv"
              : csvKind === "outstandingDocuments"
                ? "accounting-outstanding-invoices-and-bills-template.csv"
                : csvKind === "historicalDocumentsForPaymentReplay"
                  ? "accounting-historical-invoices-and-bills-payment-replay-template.csv"
                  : `accounting-${csvKind}-import-template.csv`
          }
          onImport={async (text) => {
            if (csvKind === "account") await csvImports.importAccount.mutateAsync(text)
            else if (csvKind === "accountMove") await importAccountMoveBundle(text)
            else if (csvKind === "outstandingDocuments")
              await importOutstandingDocuments(text, "cutover_open_residual")
            else if (csvKind === "historicalDocumentsForPaymentReplay")
              await importOutstandingDocuments(text, "reconstruct_original_total")
            else if (csvKind === "accountMoveLine") {
              const parsed = parseCsvText(text)
              const action = journalLineImportReadinessAction(
                parsed.headers.map(header => header.trim().toLowerCase()), parsed.rows, allMoves, operatingCompanyId,
              )
              const readiness = evaluateAccountingSetupReadiness(accountingSetup, action)
              if (accountingSetupDataState.status !== "ready" || allMovesRead.state.status !== "ready" || !readiness.isReady) {
                throw new Error(readiness.blockingItems[0]?.reason ?? "Accounting setup and journal entries must be ready before importing lines.")
              }
              await csvImports.importAccountMoveLine.mutateAsync(text)
            }
            else if (csvKind === "tax") await csvImports.importTaxRate.mutateAsync(text)
            else if (csvKind === "budget") await csvImports.importBudget.mutateAsync(text)
            else if (csvKind === "budgetLine") await csvImports.importBudgetLine.mutateAsync(text)
            else await csvImports.importAnalyticAccount.mutateAsync(text)
          }}
        />
      ) : null}

      {/* Invoice detail */}
      <InvoiceDetailModal
        invoice={selectedInvoice}
        organizationId={organizationId}
        partnerLabels={partnerLabelMap}
        draftPersonalization={draftInvoicePersonalization?.personalization}
        draftPersonalizationState={selectedInvoice && ["OutInvoice", "OutRefund"].includes(selectedInvoiceMoveType)
          ? draftInvoicePersonalization?.personalizationError ? { status: "error", message: draftInvoicePersonalization.personalizationError } : selectedDraftReviewState
          : undefined}
        currencyId={selectedInvoice ? String(selectedInvoice.currencyId ?? "") : undefined}
        currencyCode={selectedInvoice ? invoiceCurrencyOptions.find((currency) => currency.value === String(selectedInvoice.currencyId))?.code : undefined}
        open={!!selectedInvoice}
        onClose={() => setSelectedInvoice(null)}
        onPostDraft={selectedInvoice ? () => {
          if (["OutInvoice", "OutRefund"].includes(selectedInvoiceMoveType) && (selectedDraftReviewState.status !== "ready" || !draftInvoicePersonalization?.personalization)) return
          postDraft(selectedInvoice)
        } : undefined}
        onCreateCreditNote={
          selectedInvoice &&
            moveTypeTag(selectedInvoice as EntityRow) === "OutInvoice" &&
            accountMoveState.id(selectedInvoice.state) === "Posted"
            ? () => {
              setCreditNoteSource(selectedInvoice)
              setSelectedInvoice(null)
            }
            : undefined
        }
        onDownloadPdf={selectedInvoice ? () => void handleInvoiceDownloadPdf() : undefined}
        onArchivePdf={selectedInvoice ? () => void handleInvoiceArchivePdf() : undefined}
        onSendEmail={selectedInvoice && ["OutInvoice", "OutRefund"].includes(selectedInvoiceMoveType)
          && accountMoveState.id(selectedInvoice.state) === "Posted"
          && checkPermission("mail_template", "read").allowed && checkPermission("mail_template", "write").allowed
          ? handleInvoiceSendEmail : undefined}
        onRecalculateTotals={
          selectedInvoice
            ? () =>
              void runMutation(() =>
                computeInvoiceTotals.mutateAsync(selectedInvoice.id as string | number | bigint),
              )
            : undefined
        }
        postDraftPending={postMove.isPending || invoiceToPayment.isPending}
        downloadPdfPending={invoiceDocBusy === "download"}
        archivePdfPending={invoiceDocBusy === "archive"}
        sendEmailPending={invoiceDocBusy === "send"}
        recalculateTotalsPending={computeInvoiceTotals.isPending}
      />

      {creditNoteSource ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) setCreditNoteSource(null)
          }}
          config={mergeFieldDefaultValues(creditNoteFormConfig, {
            invoiceId: String(creditNoteSource.id),
          })}
          isPending={createCreditNote.isPending}
          onSubmit={async (data) => {
            await createCreditNote.mutateAsync({
              companyId: operatingCompanyId,
              invoiceId: BigInt(String(creditNoteSource.id)),
              params: toCreateCreditNoteParams(data),
            })
            toast.success(t("accounting.forms.createCreditNote.title"), {
              description: t("accounting.forms.createCreditNote.description"),
            })
            setCreditNoteSource(null)
          }}
        />
      ) : null}

      {/* Create invoice */}
      <CreateInvoiceModal
        open={showCreateInvoice}
        assistantRequest={assistantFormRequest?.tabId === "invoices" ? assistantFormRequest : undefined}
        onExplainError={explainError}
        kind="invoice"
        companyId={operatingCompanyId}
        onClose={() => { setShowCreateInvoice(false); setAssistantFormRequest(null) }}
        organizationId={organizationId}
        profile={invoicePersonalization.profile}
        profileVersionIds={invoicePersonalization.profileVersionIds}
        seller={invoiceSeller}
        personalizationState={draftReviewState}
        journalOptions={manualInvoiceOptions.invoice.journals}
        currencyOptions={invoiceCurrencyOptions}
        partnerOptions={manualInvoiceOptions.invoice.partners}
        partnerQuickCreate={customerQuickCreate}
        counterpartAccountOptions={manualInvoiceOptions.invoice.counterpart}
        lineAccountOptions={manualInvoiceOptions.invoice.commercial}
        taxOptions={manualInvoiceOptions.invoice.taxes}
        productOptions={manualInvoiceOptions.invoice.products}
        paymentTermOptions={paymentTermSelectOptions.filter((option) => option.value !== "")}
        onSave={(params: CreateManualAccountInvoiceParams) => createManualInvoice.mutateAsync(params)}
        onCheckStatus={(params) => readManualAccountInvoiceEffect(params.companyId, params.idempotencyKey)}
        onResolved={(ref) => ref.href && router.push(ref.href)}
      />

      {/* Create bill (same form, different move type) */}
      <CreateInvoiceModal
        open={showCreateBill}
        assistantRequest={assistantFormRequest?.tabId === "bills" ? assistantFormRequest : undefined}
        onExplainError={explainError}
        kind="bill"
        companyId={operatingCompanyId}
        onClose={() => { setShowCreateBill(false); setAssistantFormRequest(null) }}
        organizationId={organizationId}
        journalOptions={manualInvoiceOptions.bill.journals}
        currencyOptions={invoiceCurrencyOptions}
        partnerOptions={manualInvoiceOptions.bill.partners}
        partnerQuickCreate={vendorQuickCreate}
        counterpartAccountOptions={manualInvoiceOptions.bill.counterpart}
        lineAccountOptions={manualInvoiceOptions.bill.commercial}
        taxOptions={manualInvoiceOptions.bill.taxes}
        productOptions={manualInvoiceOptions.bill.products}
        paymentTermOptions={paymentTermSelectOptions.filter((option) => option.value !== "")}
        onSave={(params: CreateManualAccountInvoiceParams) => createManualInvoice.mutateAsync(params)}
        onCheckStatus={(params) => readManualAccountInvoiceEffect(params.companyId, params.idempotencyKey)}
        onResolved={(ref) => ref.href && router.push(ref.href)}
      />

      {/* Dashboard quick-action form modal */}
      <RuntimeFormModal
        key={quickActionForm?.history?.id ?? "native"}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && !historyGuard.busy && setQuickActionForm(null)}
        staticConfig={quickActionConfig}
        draft={quickActionForm?.history ? false : undefined}
        isPending={historyGuard.busy}
        formLeadingActions={quickActionForm?.history ? <p className="text-sm">{t("accounting.history.confirm", {
          defaultValue: "Verify the amount and currency, then choose the direction, partner and journal. Saving creates a draft payment.",
        })}</p> : undefined}
        draftKey={`company:${operatingCompanyId}`}
        aiAssist={!quickActionForm?.history && assistantFormRequest?.tabId === "journal-entries" ? { companyId: Number(operatingCompanyId), entityType: "account_move", initialPrompt: assistantFormRequest.prompt } : undefined}
        renderPreview={hasAccountingAuthoringPreview(quickActionConfig.id)
          ? (values) => renderAccountingAuthoringPreview(values, quickActionConfig)
          : undefined}
        closeOnSubmit={false}
        showSubmitSuccessToast={false}
        moduleId="accounting"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        onSubmit={async (formData) => {
          if (!quickActionForm) return
          try {
            await handleFormSubmit("dashboard", quickActionForm.action, formData, quickActionForm.history)
            setQuickActionForm(null)
          } catch (e) {
            toast.error(t("common.error.title"), {
              description: e instanceof Error ? e.message : String(e),
            })
          }
        }}
      />


    </>
  )
}
