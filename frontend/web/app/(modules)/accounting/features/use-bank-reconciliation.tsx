"use client"

import { missingRequirements, settleStatement } from "@lumiere/ui/lib/workspace-access"
import { formatInvoiceMoney } from "../../../../../packages/ui/src/accounting-components/invoice-document"
import type { ReconciliationOutcome, ReconciliationStatusResult } from "../../../../../packages/ui/src/accounting-components/reconciliation-workbench"
import type { ReconciliationRequest, ReconciliationSource } from "../../../../../packages/ui/src/accounting-components/reconciliation-workbench-model"
import {
  bankLineFromQueryRow,
  bankSettlementRecoveryPermissions,
  canDispatchReviewedBankLink,
} from "../bank-link-review"
import { resolveBankStatementSettlementEffect } from "@lumiere/query-hooks/hooks/accounting/bank-statements"
import { resolveBankSettlementLifecycleEffect } from "@lumiere/query-hooks/hooks/accounting/bank-settlement-effect"
import {
  bankSettlementAttempt,
  bankSettlementRecoveryAllowed,
  bankSettlementRecoveryCorrelates,
  hasBankSettlementAttempt,
  type BankSettlementRecoveryRequest,
} from "@lumiere/erp-shared/bank-settlement-lifecycle"
import { useCallback, useMemo, useRef } from "react"
import { mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import {
  useRBAC,
  bankStatementsTableConfig,
  type EntityAction,
  type EntityRecordSheetConfig,
  type EntityTableConfig,
  type EntityViewConfig,
  useFormDialog,
  EntityRow,
} from "@lumiere/ui"
import { bankReconcileParamsToJson } from "@/lib/accounting-create-params"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import { accountJournalRowsToSelectOptions } from "@/lib/form-lookup"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import {
  bankJournals,
  canEditBankStatement,
  statementDateInput,
  toBankStatementCreateInput,
  toBankStatementUpdateParams,
} from "../bank-statement-actions"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { Button } from "@lumiere/ui/components/button"
import { usePagedRows } from "@lumiere/ui/components/table-pager"
import { copyAsRecords } from "./accounting-helpers"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"
import type { AccountingRecordSheetsBundle } from "./use-accounting-record-sheets"

export interface UseBankReconciliationParams {
  organizationId: number
  operatingCompanyId: bigint
  companyAvailable: boolean
  currentUserId?: string
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  askForm: ReturnType<typeof useFormDialog>["askForm"]
  runTaxCommand: (title: string, work: () => Promise<unknown>) => Promise<void>
  data: AccountingDataBundle
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
  recordSheets: AccountingRecordSheetsBundle
  ui: AccountingDialogState
}

export function useBankReconciliation({
  organizationId,
  operatingCompanyId,
  companyAvailable,
  currentUserId,
  checkPermission,
  askForm,
  runTaxCommand,
  data,
  mutations,
  options,
  recordSheets,
  ui,
}: UseBankReconciliationParams) {
  const { t } = useTranslation()
  const currentUser = currentUserId != null ? { id: currentUserId } : undefined
  const {
    accounts, accountsRead, allMoves, allMovesRead, accountMoveLines, accountMoveLinesRead,
    bankStatementsRead, bankStatementLines, bankStatementLinesRead, bankMatchCandidates,
    companiesRead, invoiceCompany, currencies, currenciesRead, contacts, journals,
    currentBankStatement,
  } = data
  const {
    createBankStatement, updateBankStatement, postBankStatement, deleteBankStatement,
    createBankStatementLine, updateBankStatementLine, deleteBankStatementLine,
    reconcileBankLine, recoverBankSettlement, unreconcileBankLine,
  } = mutations
  const {
    journalLabelMap, currencySelectOptions, invoiceCurrencyOptions, defaultCurrencyId,
  } = options
  const { bankStatementRecordSheet } = recordSheets
  const { bankStatementDetail, bankLineMatchFocus } = ui

  const lineCountByStatementId = useMemo(() => {
    const counts = new Map<string, number>()
    for (const line of bankStatementLines) {
      const sid = line.statementId != null ? String(line.statementId) : ""
      if (!sid) continue
      counts.set(sid, (counts.get(sid) ?? 0) + 1)
    }
    return counts
  }, [bankStatementLines])

  const bankStatementsEntityConfig = useMemo(
    () => bankStatementsTableConfig(t, { journalLabelMap, lineCountByStatementId }),
    [t, journalLabelMap, lineCountByStatementId],
  )

  const detailStatementLines = useMemo(() => {
    if (!bankStatementDetail?.id) return []
    const sid = String(bankStatementDetail.id)
    return bankStatementLines.filter((l) => String(l.statementId) === sid)
  }, [bankStatementDetail, bankStatementLines])
  const statementLinesPager = usePagedRows(detailStatementLines)

  const statementBalancesMatch = useMemo(() => {
    if (!currentBankStatement) return false
    const end = currentBankStatement.balanceEnd
    const real = currentBankStatement.balanceEndReal
    return typeof end === "number" && typeof real === "number" && Number.isFinite(end) && Number.isFinite(real) && Math.abs(end - real) <= 0.01
  }, [currentBankStatement])

  const promptNewBankStatement = useCallback(async (): Promise<void> => {
    const label = t("accounting.bankStatements.actions.new", { defaultValue: "New statement" })
    const bank = bankJournals(copyAsRecords(journals))
    if (bank.length === 0) {
      showWorkflowToast({
        kind: "error",
        title: t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: label }),
        description: t("accounting.bankStatements.actions.noBankJournal", {
          defaultValue: "Create a bank journal first; statements are opened on bank journals.",
        }),
      })
      return
    }
    const values = await askForm({
      title: label,
      fields: [
        {
          id: "journalId",
          name: "journalId",
          label: t("accounting.entities.bankStatements.columns.journalId"),
          type: "select",
          required: true,
          searchable: true,
          options: accountJournalRowsToSelectOptions(bank),
        },
        { id: "name", name: "name", label: t("accounting.entities.bankStatements.columns.name"), type: "text", width: "1/2" },
        { id: "reference", name: "reference", label: t("accounting.bankStatements.actions.reference", { defaultValue: "Reference" }), type: "text", width: "1/2" },
        { id: "date", name: "date", label: t("accounting.entities.bankStatements.columns.date"), type: "date", width: "1/2" },
        { id: "balanceStart", name: "balanceStart", label: t("accounting.entities.bankStatements.columns.balanceStart"), type: "number", step: 0.01, defaultValue: 0, width: "1/2" },
        {
          id: "currencyId",
          name: "currencyId",
          label: t("accounting.bankStatements.actions.currency", { defaultValue: "Currency" }),
          type: "select",
          required: true,
          defaultValue: defaultCurrencyId > 0n ? String(defaultCurrencyId) : "",
          options: currencySelectOptions,
        },
      ],
    })
    if (values == null) return
    const input = toBankStatementCreateInput(values, copyAsRecords(journals))
    if (input == null) {
      showWorkflowToast({
        kind: "error",
        title: t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: label }),
        description: t("accounting.bankStatements.actions.invalidNew", {
          defaultValue: "Choose a bank journal and a currency, and enter a valid opening balance.",
        }),
      })
      return
    }
    await runTaxCommand(label, () => createBankStatement.mutateAsync(input))
  }, [t, askForm, journals, currencySelectOptions, defaultCurrencyId, runTaxCommand, createBankStatement.mutateAsync])

  const promptEditBankStatement = useCallback(
    async (statement: EntityRow): Promise<void> => {
      const label = t("accounting.bankStatements.actions.edit", { defaultValue: "Edit statement" })
      const values = await askForm({
        title: label,
        fields: [
          { id: "name", name: "name", label: t("accounting.entities.bankStatements.columns.name"), type: "text", defaultValue: String(statement.name ?? ""), width: "1/2" },
          { id: "reference", name: "reference", label: t("accounting.bankStatements.actions.reference", { defaultValue: "Reference" }), type: "text", defaultValue: String(statement.reference ?? ""), width: "1/2" },
          { id: "date", name: "date", label: t("accounting.entities.bankStatements.columns.date"), type: "date", defaultValue: statementDateInput(statement.date), width: "1/3" },
          { id: "balanceStart", name: "balanceStart", label: t("accounting.entities.bankStatements.columns.balanceStart"), type: "number", step: 0.01, defaultValue: Number(statement.balanceStart ?? 0), width: "1/3" },
          { id: "balanceEndReal", name: "balanceEndReal", label: t("accounting.entities.bankStatements.columns.balanceEndReal"), type: "number", step: 0.01, defaultValue: Number(statement.balanceEndReal ?? 0), width: "1/3" },
        ],
      })
      if (values == null) return
      const result = toBankStatementUpdateParams(values, statement)
      if (!result.ok) {
        showWorkflowToast({
          kind: result.reason === "unchanged" ? "info" : "error",
          title:
            result.reason === "unchanged"
              ? t("accounting.accounts.edit.unchanged", { defaultValue: "Nothing to change." })
              : t("accounting.taxDeadlines.actions.failed", { defaultValue: "{{action}} failed", action: label }),
          description:
            result.reason === "invalid"
              ? t("accounting.bankStatements.actions.invalidEdit", { defaultValue: "Enter valid balances and date." })
              : undefined,
        })
        return
      }
      const companyId = optionalBigIntU64(statement.companyId ?? statement.company_id) ?? operatingCompanyId
      await runTaxCommand(label, () =>
        updateBankStatement.mutateAsync({
          companyId,
          statementId: BigInt(String(statement.id)),
          params: result.params,
        }),
      )
    },
    [t, askForm, runTaxCommand, updateBankStatement.mutateAsync, operatingCompanyId],
  )

  /** The bank-statements table with its New / Edit actions, each shown only to users who may run it. */
  const bankStatementsActionsConfig = useMemo((): EntityViewConfig => {
    const view = bankStatementsEntityConfig.view as EntityTableConfig
    const actions: EntityAction[] = [
      {
        id: "bank-statement-new",
        label: t("accounting.bankStatements.actions.new", { defaultValue: "New statement" }),
        permission: { resource: "account_bank_statement", action: "create" },
        onClick: () => promptNewBankStatement(),
      },
      {
        id: "bank-statement-edit",
        label: t("accounting.bankStatements.actions.edit", { defaultValue: "Edit statement" }),
        requiresSelection: true,
        permission: { resource: "account_bank_statement", action: "write" },
        isApplicable: (rows) => rows.every((r) => canEditBankStatement(r)),
        onClick: (rows) => promptEditBankStatement(rows[0]!),
      },
    ]
    return { ...bankStatementsEntityConfig, view: { ...view, actions: [...(view.actions ?? []), ...actions] } } as EntityViewConfig
  }, [t, bankStatementsEntityConfig, promptNewBankStatement, promptEditBankStatement])

  /** The statement sheet plus an Edit tab (a posted statement is final, so it only explains that). */
  const bankStatementRecordSheetWithEdit = useMemo(
    (): EntityRecordSheetConfig => ({
      ...bankStatementRecordSheet,
      customTabs: [
        ...(bankStatementRecordSheet.customTabs ?? []),
        ...(checkPermission("account_bank_statement", "write").allowed
          ? [
              {
                id: "edit",
                label: t("accounting.bankStatements.actions.editTab", { defaultValue: "Edit" }),
                content: (record: EntityRow) =>
                  canEditBankStatement(record) ? (
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="bank-statement-edit"
                      onClick={() => void promptEditBankStatement(record)}
                    >
                      {t("accounting.bankStatements.actions.edit", { defaultValue: "Edit statement" })}
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t("accounting.bankStatements.actions.postedLocked", {
                        defaultValue: "A posted statement can no longer be edited.",
                      })}
                    </p>
                  ),
              },
            ]
          : []),
      ],
    }),
    [t, bankStatementRecordSheet, checkPermission, promptEditBankStatement],
  )

  const bankStatementMoney = (value: unknown) => formatInvoiceMoney(typeof value === "number" ? value : null, {
    id: currentBankStatement ? String(currentBankStatement.currencyId) : undefined,
    code: invoiceCurrencyOptions.find((currency) => currency.value === String(currentBankStatement?.currencyId))?.code,
  })
  const bankLinkLines = bankStatementLines.map(bankLineFromQueryRow)
  const bankLinkSource: ReconciliationSource = {
    organizationId, companyId: operatingCompanyId, companyCurrencyId: invoiceCompany?.currencyId,
    state: companyAvailable ? mergeModuleStates([bankStatementsRead.state, bankStatementLinesRead.state, allMovesRead.state,
      accountMoveLinesRead.state, accountsRead.state, currenciesRead.state, companiesRead.state]) : { status: "loading" },
    statement: currentBankStatement,
    line: bankLinkLines.find((row) => String(row.id) === String(bankLineMatchFocus?.id)) ?? null,
    bankLines: bankLinkLines, moves: allMoves, moveLines: accountMoveLines,
    accounts, currencies, suggestions: bankMatchCandidates, partners: contacts,
  }
  const bankLinkAccess = useRef({ source: bankLinkSource, allowed: false, recovery: { abandon: false, resubmit: false, reverse: false }, actorKey: currentUser?.id ?? null })
  // Posting/reconciliation are exact backend payment actions beyond the UI CRUD vocabulary.
  const canCreateBankSettlement = companyAvailable && !missingRequirements(settleStatement.requires, checkPermission).length
  const bankMutationAvailable = !postBankStatement.isPending && !deleteBankStatement.isPending && !deleteBankStatementLine.isPending
    && !createBankStatementLine.isPending && !updateBankStatementLine.isPending && !unreconcileBankLine.isPending
  const canLinkBankRecords = canCreateBankSettlement && bankMutationAvailable
    && !recoverBankSettlement.isPending
  const bankRecoveryPermissions = bankSettlementRecoveryPermissions(companyAvailable && bankMutationAvailable, canCreateBankSettlement, checkPermission)
  bankLinkAccess.current = { source: bankLinkSource, allowed: canLinkBankRecords, recovery: bankRecoveryPermissions, actorKey: currentUser?.id ?? null }
  const confirmBankLink = async (request: ReconciliationRequest): Promise<ReconciliationOutcome> => {
    const current = bankLinkAccess.current
    if (!current.actorKey || !canDispatchReviewedBankLink(current.source, request, current.allowed)) {
      return { status: "rejected", message: "The company, access or bank records changed. Review the current records before linking." }
    }
    if ([request.organizationId, request.companyId, request.lineId, ...request.moveLineIds].some((id) => BigInt(id) > BigInt(Number.MAX_SAFE_INTEGER))) {
      return { status: "rejected", message: "This record identifier is not supported by the current command transport. No link was submitted." }
    }
    try {
      const effect = await reconcileBankLine.mutateAsync({ lineId: BigInt(request.lineId), params: bankReconcileParamsToJson(request.moveLineIds.map((id) => BigInt(id)), 0) })
      if (!current.actorKey || bankLinkAccess.current.actorKey !== current.actorKey) return { status: "unknown", message: "The signed-in user changed. Return to the original user and check this action." }
      if ("attempt" in effect) return { status: "lifecycle", attempt: effect.attempt }
      return effect.status === "awaiting_approval" ? { status: "awaiting_approval", paymentId: effect.paymentId } : { status: "confirmed" }
    } catch {
      // The existing command hook does not retain HTTP status; no error is safe to replay automatically.
      return { status: "unknown", message: "The original bank-line link could not be confirmed. Check its saved result; do not submit it again." }
    }
  }
  const checkBankLink = async (request: ReconciliationRequest, recovery?: BankSettlementRecoveryRequest): Promise<ReconciliationStatusResult> => {
    const actorKey = bankLinkAccess.current.actorKey
    const sameScope = () => String(bankLinkAccess.current.source.organizationId) === request.organizationId
      && String(bankLinkAccess.current.source.companyId) === request.companyId
      && actorKey != null && bankLinkAccess.current.actorKey === actorKey
      && bankLinkAccess.current.source.state.status === "ready"
    if (!sameScope()) return "unconfirmed"
    const [lines, statements, payments, moves, moveLines] = await Promise.all([
      fetchQueryList("/api/query/bank-statement-lines", "Could not check the original bank line"),
      fetchQueryList("/api/query/bank-statements", "Could not check the original statement"),
      fetchQueryList("/api/query/account-payments", "Could not check the original settlement payment"),
      fetchQueryList("/api/query/account-moves", "Could not check the original settlement entries"),
      fetchQueryList("/api/query/account-move-lines", "Could not check the original settlement balances"),
    ])
    if (!sameScope()) return "unconfirmed"
    const lifecycle = resolveBankSettlementLifecycleEffect({ lines, statements, payments, moves, moveLines }, {
      organizationId: request.organizationId, companyId: request.companyId, lineId: request.lineId, request: recovery,
    })
    const expectedMoveIds = recovery?.moveLineIds ?? request.moveLineIds
    if (lifecycle && lifecycle.statementId === request.statementId && lifecycle.attempt.selectedMoveLineIds.length === expectedMoveIds.length
      && lifecycle.attempt.selectedMoveLineIds.every((id) => expectedMoveIds.includes(id))) return { status: "lifecycle", attempt: lifecycle.attempt }
    if (recovery || lines.some((line) => String(line.id) === request.lineId && hasBankSettlementAttempt(line.metadata))) return "unconfirmed"
    const effect = resolveBankStatementSettlementEffect(lines, statements, { payments, moves, moveLines }, {
      organizationId: BigInt(request.organizationId), companyId: BigInt(request.companyId),
      lineId: BigInt(request.lineId), moveIds: request.moveLineIds.map(BigInt), amountResidual: request.amountResidual,
    })
    return effect?.status === "awaiting_approval" ? { status: "awaiting_approval", paymentId: effect.paymentId }
      : effect?.status === "confirmed" ? "confirmed" : "unconfirmed"
  }
  const recoverReviewedBankSettlement = async (request: BankSettlementRecoveryRequest): Promise<ReconciliationOutcome> => {
    const actorKey = bankLinkAccess.current.actorKey
    const mayDispatch = () => {
      const current = bankLinkAccess.current
      if (!actorKey || current.actorKey !== actorKey || !current.recovery[request.action] || current.source.state.status !== "ready"
        || String(current.source.organizationId) !== request.organizationId || String(current.source.companyId) !== request.companyId
        || String(current.source.statement?.id) !== request.statementId || String(current.source.line?.id) !== request.lineId) return false
      const attempt = bankSettlementAttempt(current.source.line?.metadata)
      if (!attempt) return false
      if (bankSettlementRecoveryCorrelates(attempt, request)) return true
      return attempt.attemptId === request.attemptId && attempt.paymentId === request.paymentId && bankSettlementRecoveryAllowed(attempt, request.action)
        && (request.action !== "resubmit" || canDispatchReviewedBankLink(current.source, { organizationId: request.organizationId, companyId: request.companyId,
          statementId: request.statementId, lineId: request.lineId, moveLineIds: request.moveLineIds, amountResidual: 0 }, true))
    }
    if (!mayDispatch()) return { status: "rejected", message: "The original settlement, user, company or access changed. Check its current status before recovering it." }
    try {
      const effect = await recoverBankSettlement.mutateAsync({ request, mayDispatch })
      return { status: "lifecycle", attempt: effect.attempt }
    } catch (error) {
      const status = error != null && typeof error === "object" && "status" in error ? error.status : undefined
      return typeof status === "number" && status >= 400 && status < 500 && ![408, 429].includes(status)
        ? { status: "rejected", message: error instanceof Error ? error.message : "The recovery request was rejected." }
        : { status: "unknown", message: "The settlement recovery is unconfirmed. Keep the original request and check its saved result." }
    }
  }


  return {
    bankStatementsEntityConfig,
    detailStatementLines,
    statementLinesPager,
    statementBalancesMatch,
    promptNewBankStatement,
    promptEditBankStatement,
    bankStatementsActionsConfig,
    bankStatementRecordSheetWithEdit,
    bankStatementMoney,
    bankLinkLines,
    bankLinkSource,
    canCreateBankSettlement,
    bankMutationAvailable,
    canLinkBankRecords,
    bankRecoveryPermissions,
    confirmBankLink,
    checkBankLink,
    recoverReviewedBankSettlement,
  }
}

export type BankReconciliationBundle = ReturnType<typeof useBankReconciliation>
