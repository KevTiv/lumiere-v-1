"use client"

import { journalImportReadinessAction } from "../journal-import-readiness"
import { useCallback } from "react"
import {
  CSV_IMPORT_CONTRACTS,
  useRBAC,
  evaluateAccountingSetupReadiness,
  type EntityAction,
  type EntityViewConfig,
} from "@lumiere/ui"
import {
  ACCOUNT_MOVE_IMPORT_BUNDLE,
  accountMoveBundleMappings,
  accountMoveBundleToken,
  buildBundleParentCsv,
  markAccountMoveBundleParentCsv,
  parseCsvText,
  splitAccountMoveImportCsv,
  type ColumnMappingMap,
  type SplitAccountMoveImportResult,
} from "@lumiere/erp-shared"
import {
  HISTORICAL_PAYMENT_REPLAY_IMPORT_COLUMNS,
  OUTSTANDING_DOCUMENT_IMPORT_COLUMNS,
  outstandingDocumentSplitArgs,
  prepareOutstandingDocumentImport,
  type OutstandingDocumentImportMode,
} from "@lumiere/erp-shared/outstanding-document-import"
import { lookupCsvImportReceipt } from "@lumiere/query-hooks/hooks/csv-import-request"
import { runAccountMoveBundleImport } from "../account-move-bundle-import"
import {
  buildHistoricalPaymentReplayBatches,
  resolveHistoricalImportResume,
  validateHistoricalPaymentReplayCapability,
  validateHistoricalPaymentReplaySources,
  type HistoricalImportResume,
} from "../historical-payment-import"
import { apiFetch, fetchQueryList } from "@lumiere/query-hooks/http"
import type { AccountingMutationsBundle } from "./use-accounting-mutations"
import type { AccountingOptionsBundle } from "./use-accounting-options"

export interface UseAccountingCsvImportParams {
  orgId: bigint
  operatingCompanyId: bigint
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  mutations: AccountingMutationsBundle
  options: AccountingOptionsBundle
}

export function useAccountingCsvImport({
  orgId,
  operatingCompanyId,
  checkPermission,
  mutations,
  options,
}: UseAccountingCsvImportParams) {
  const { trackedBundleImport, postMove, applyHistoricalPaymentAllocations } = mutations
  const { accountingSetup, accountingSetupDataState, manualInvoiceCurrencyId } = options

  const canImportCsv = useCallback(
    (kind: "account" | "accountMove" | "accountMoveLine" | "budget" | "budgetLine") =>
      checkPermission(CSV_IMPORT_CONTRACTS[kind].resource, "create").allowed,
    [checkPermission],
  )

  const addCsvToolbar = useCallback(
    (ec: EntityViewConfig, actions: EntityAction[]): EntityViewConfig => {
      if (ec.view.mode !== "table") return ec
      return {
        ...ec,
        view: {
          ...ec.view,
          rowSelectionToggleOnClick: false,
          actions,
        },
      }
    },
    [],
  )

  const submitAccountMoveBundle = useCallback(
    async ({
      headers,
      split,
      parentMapping,
      lineMapping,
      fileNamePrefix,
      resume,
    }: {
      headers: string[]
      split: SplitAccountMoveImportResult
      parentMapping: ColumnMappingMap
      lineMapping: ColumnMappingMap
      fileNamePrefix: string
      resume?: HistoricalImportResume
    }) => {
      const canonicalParentCsv = buildBundleParentCsv(
        split.parentHeaders,
        split.parentRows,
        parentMapping,
      )
      const bundleToken = accountMoveBundleToken(canonicalParentCsv)
      if (resume?.phase === "complete") {
        return { bundleToken, moveIdByRef: resume.moveIdByReference }
      }
      const company = encodeURIComponent(String(operatingCompanyId))
      const moveIdByRef = await runAccountMoveBundleImport({
        organizationId: orgId,
        companyId: operatingCompanyId,
        fileNamePrefix,
        bundleToken,
        markedParentCsv: markAccountMoveBundleParentCsv(canonicalParentCsv),
        headers,
        lineRows: split.lineRows,
        lineMapping,
        resumeIds: resume?.phase === "lines_pending" ? resume.moveIdByReference : undefined,
        lookup: (request, hash) => lookupCsvImportReceipt(request, apiFetch, hash),
        submit: trackedBundleImport.mutateAsync,
        readMoves: () => fetchQueryList(`/api/query/account-moves?companyId=${company}`, "Failed to verify saved journal entries"),
        readLines: () => fetchQueryList(`/api/query/account-move-lines?companyId=${company}`, "Failed to verify saved journal lines"),
      })
      return { bundleToken, moveIdByRef }
    },
    [operatingCompanyId, orgId, trackedBundleImport],
  )

  const importAccountMoveBundle = useCallback(
    async (text: string) => {
      const parsed = parseCsvText(text)
      const headers = parsed.headers.map((header) => header.trim().toLowerCase())
      if (new Set(headers).size !== headers.length) {
        throw new Error("The journal import contains duplicate column names.")
      }

      const readiness = evaluateAccountingSetupReadiness(
        accountingSetup, journalImportReadinessAction(headers, parsed.rows),
      )
      if (accountingSetupDataState.status !== "ready" || !readiness.isReady) {
        throw new Error(readiness.blockingItems[0]?.reason ?? "Accounting setup data must be ready before importing.")
      }

      const { parentMapping, lineMapping } = accountMoveBundleMappings(headers)
      const split = splitAccountMoveImportCsv({
        headers,
        rows: parsed.rows,
        parentMapping,
        lineMapping,
        parentLinkSourceColumn: ACCOUNT_MOVE_IMPORT_BUNDLE.parentLinkField,
      })
      await submitAccountMoveBundle({
        headers,
        split,
        parentMapping,
        lineMapping,
        fileNamePrefix: "journal-entry",
      })
    },
    [accountingSetup, accountingSetupDataState.status, submitAccountMoveBundle],
  )

  const importOutstandingDocuments = useCallback(
    async (text: string, mode: OutstandingDocumentImportMode) => {
      const parsed = parseCsvText(text)
      const headers = parsed.headers.map((header) => header.trim().toLowerCase())
      if (new Set(headers).size !== headers.length) {
        throw new Error("The outstanding-document import contains duplicate column names.")
      }
      const supportedColumns: ReadonlySet<string> = new Set([
        ...(mode === "reconstruct_original_total"
          ? HISTORICAL_PAYMENT_REPLAY_IMPORT_COLUMNS.required
          : OUTSTANDING_DOCUMENT_IMPORT_COLUMNS.required),
        ...(mode === "reconstruct_original_total"
          ? HISTORICAL_PAYMENT_REPLAY_IMPORT_COLUMNS.optional
          : OUTSTANDING_DOCUMENT_IMPORT_COLUMNS.optional),
      ])
      const mapping = Object.fromEntries(
        headers
          .filter((header) => supportedColumns.has(header))
          .map((header) => [header, header]),
      )
      const prepared = prepareOutstandingDocumentImport({
        headers,
        rows: parsed.rows,
        mapping,
        mode,
        companyCurrencyId: manualInvoiceCurrencyId,
        importBatchIdentity:
          mode === "reconstruct_original_total"
            ? accountMoveBundleToken(text)
            : undefined,
      })
      let resume: HistoricalImportResume | undefined
      if (mode === "reconstruct_original_total") {
        const capabilityResponse = await apiFetch(
          "/api/accounting/historical-payment-allocations/capability",
        )
        if (!capabilityResponse.ok) {
          throw new Error(
            `Historical payment replay capability check failed (${capabilityResponse.status})`,
          )
        }
        validateHistoricalPaymentReplayCapability(await capabilityResponse.json())
        validateHistoricalPaymentReplaySources({
          groups: prepared.paymentReplayGroups,
          paymentTransactions: await fetchQueryList<"payment-transactions">(
            `/api/query/payment-transactions?companyId=${encodeURIComponent(String(operatingCompanyId))}`,
            "Failed to validate historical payment transactions",
          ),
          companyId: operatingCompanyId,
        })
      }
      const split = splitAccountMoveImportCsv(outstandingDocumentSplitArgs(prepared))
      if (mode === "reconstruct_original_total") {
        const canonicalParentCsv = buildBundleParentCsv(
          split.parentHeaders,
          split.parentRows,
          prepared.parentMapping,
        )
        const bundleToken = accountMoveBundleToken(canonicalParentCsv)
        const [existingMoves, existingLines] = await Promise.all([
          fetchQueryList<"account-moves">(
            `/api/query/account-moves?companyId=${encodeURIComponent(String(operatingCompanyId))}`,
            "Failed to inspect existing historical documents",
          ),
          fetchQueryList<"account-move-lines">(
            `/api/query/account-move-lines?companyId=${encodeURIComponent(String(operatingCompanyId))}`,
            "Failed to inspect existing historical document lines",
          ),
        ])
        resume = resolveHistoricalImportResume({
          checks: prepared.documentResumeChecks,
          existingMoves,
          existingLines,
          companyId: operatingCompanyId,
          bundleToken,
          markedParentCsv: markAccountMoveBundleParentCsv(canonicalParentCsv),
          importBatchIdentity: prepared.importBatchIdentity,
        })
      }
      const imported = await submitAccountMoveBundle({
        headers: prepared.headers,
        split,
        parentMapping: prepared.parentMapping,
        lineMapping: prepared.lineMapping,
        fileNamePrefix:
          mode === "reconstruct_original_total"
            ? "historical-document-payment-replay"
            : "outstanding-document",
        resume,
      })
      if (mode === "reconstruct_original_total") {
        const moveIds = [...new Set(imported.moveIdByRef.values())].sort((left, right) =>
          BigInt(left) < BigInt(right) ? -1 : 1,
        )
        for (const moveId of moveIds) {
          try {
            await postMove.mutateAsync(moveId)
          } catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause)
            throw new Error(
              `Original-total document ${moveId} was imported but could not be posted before payment replay. Complete any required approval, then retry this file. ${detail}`,
            )
          }
        }
        const batches = buildHistoricalPaymentReplayBatches({
          groups: prepared.paymentReplayGroups,
          moveIdByReference: imported.moveIdByRef,
          companyId: operatingCompanyId,
          bundleToken: imported.bundleToken,
        })
        for (const batch of batches) {
          try {
            await applyHistoricalPaymentAllocations.mutateAsync(batch)
          } catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause)
            throw new Error(
              `Documents were imported and posted, but payment transaction ${batch.paymentTransactionId} could not be replayed. Correct the payment and retry this file; completed batches are idempotent. ${detail}`,
            )
          }
        }
      }
    },
    [
      applyHistoricalPaymentAllocations,
      manualInvoiceCurrencyId,
      operatingCompanyId,
      postMove,
      submitAccountMoveBundle,
    ],
  )


  return {
    canImportCsv,
    addCsvToolbar,
    submitAccountMoveBundle,
    importAccountMoveBundle,
    importOutstandingDocuments,
  }
}

export type AccountingCsvImportBundle = ReturnType<typeof useAccountingCsvImport>
