"use client"

import { FinanceReviewWorkspace } from "@lumiere/ui/composed/finance-review-workspace"
import { BillSourcePreview } from "../../../../components/finance-source-preview"
import { LedgerSourceAction } from "../ledger-source-action"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { AccountMove as LedgerMove } from "@lumiere/ui/lib/accounting-types"
import { ledgerProductSkus } from "@lumiere/ui/lib/accounting-ledger-references"
import { useCallback, useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  EntityView,
  EntityDetail,
  useRBAC,
  accountPaymentDetailConfig,
  bankStatementDetailConfig,
  accountMoveDetailConfig,
  paymentStateBadges,
  bankStatementStateBadges,
  accountMoveLinesTableConfig,
  type BadgeVariant,
  type EntityRecordSheetConfig,
  EntityRow,
} from "@lumiere/ui"
import { invoiceRecordHref } from "../invoice-record"
import type { AccountMove } from "@lumiere/query-hooks/hooks/accounting"
import { BankStatementImportLinesSection } from "../read-sections"
import {
  bankStatementLineCurrency,
  bankStatementLineDescription,
  bankStatementLineFormattedAmount,
  bankStatementLinePartner,
} from "../bank-statement-line-display"
import { Button } from "@lumiere/ui/components/button"
import type { AccountingDataBundle } from "./use-accounting-data"
import type { AccountingDialogState } from "./use-accounting-dialog-state"
import type { AccountingOptionsBundle } from "./use-accounting-options"

export interface UseAccountingRecordSheetsParams {
  organizationId: number
  orgId: bigint
  operatingCompanyId: bigint
  companyAvailable: boolean
  checkPermission: ReturnType<typeof useRBAC>["checkPermission"]
  data: AccountingDataBundle
  options: AccountingOptionsBundle
  ui: AccountingDialogState
}

export function useAccountingRecordSheets({
  organizationId,
  orgId,
  operatingCompanyId,
  companyAvailable,
  checkPermission,
  data,
  options,
  ui,
}: UseAccountingRecordSheetsParams) {
  const { t } = useTranslation()
  const {
    accountMoveLines, bankStatementLines, currencies, products, productsRead,
  } = data
  const {
    partnerLabelMap, journalLabelMap, accountLabelMap, currencyLabelMap, sourceDocumentLabelMap,
  } = options
  const {
    setBankStatementDetail, setInvoiceSheetRecord, setSelectedInvoice,
  } = ui

  const ledgerProductReadAllowed = checkPermission("product", "read").allowed && productsRead.state.status === "ready"
  const ledgerSkus = useMemo(
    () => ledgerProductSkus(ledgerProductReadAllowed ? products : [], BigInt(organizationId)),
    [ledgerProductReadAllowed, products, organizationId],
  )
  const ledgerDocumentReadAllowed = companyAvailable
    && checkPermission("document", "read").allowed
    && checkPermission("document_version", "read").allowed
  const renderLedgerSources = useCallback((resource: "account_move" | "account_move_line", recordId: unknown, companyId: unknown) => {
    const id = parseStrictU64(recordId)
    if (id == null || id === 0n || parseStrictU64(companyId) !== operatingCompanyId) return null
    return <LedgerSourceAction
      resource={resource}
      recordId={String(id)}
      companyId={String(operatingCompanyId)}
      organizationId={BigInt(organizationId)}
    />
  }, [operatingCompanyId, organizationId])
  const renderMoveSources = useCallback((move: LedgerMove) => (
    renderLedgerSources("account_move", move.id, move.companyId)
  ), [renderLedgerSources])
  const renderLineSources = useCallback((line: { id?: unknown; companyId?: unknown }) => (
    renderLedgerSources("account_move_line", line.id, line.companyId)
  ), [renderLedgerSources])

  const paymentRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = paymentStateBadges(t)
    return {
      titleKey: "name",
      statusKey: "state",
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig: accountPaymentDetailConfig(t, {
        partnerLabelMap,
        journalLabelMap,
        currencyLabelMap,
      }),
      auditTableName: "account_payment",
      discussion: {},
    }
  }, [t, partnerLabelMap, journalLabelMap, currencyLabelMap])

  const bankStatementRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = bankStatementStateBadges(t)
    const currencyCodeMap = new Map<string, string>()
    for (const currency of currencies as EntityRow[]) {
      if (currency.id == null) continue
      const code = String(currency.code ?? currency.name ?? "").trim().toUpperCase()
      if (code) currencyCodeMap.set(String(currency.id), code)
    }
    return {
      titleKey: "name",
      statusKey: "state",
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig: bankStatementDetailConfig(t, { journalLabelMap }),
      auditTableName: "account_bank_statement",
      discussion: {},
      customTabs: [
        {
          id: "lines",
          label: t("accounting.bankStatementDetail.linesHeading"),
          content: (record) => {
            const statementId = String(record.id ?? "")
            const lines = (bankStatementLines as EntityRow[])
              .filter((line) => String(line.statementId ?? line.statement_id) === statementId)
              .map((line) => ({
                ...line,
                descriptionLabel: bankStatementLineDescription(line),
                partnerLabel: bankStatementLinePartner(line, partnerLabelMap),
                currencyLabel: bankStatementLineCurrency(line, record, currencyCodeMap).display,
                formattedAmount: bankStatementLineFormattedAmount(line, record, currencyCodeMap),
              }))
            return (
              <EntityView
                config={{
                  id: "bank-statement-lines-inline",
                  title: "",
                  view: {
                    mode: "table",
                    rowKey: "id",
                    columns: [
                      {
                        key: "date",
                        label: t("accounting.journalEntries.date"),
                        type: "relative-date",
                      },
                      {
                        key: "descriptionLabel",
                        label: t("accounting.bankStatementDetail.columnDescription", { defaultValue: "Description" }),
                      },
                      {
                        key: "partnerLabel",
                        label: t("accounting.bankStatementDetail.columnPartner", { defaultValue: "Partner" }),
                      },
                      {
                        key: "currencyLabel",
                        label: t("accounting.bankStatementDetail.columnCurrency", { defaultValue: "Currency" }),
                      },
                      {
                        key: "formattedAmount",
                        label: t("accounting.bankStatementDetail.candidateAmount"),
                        align: "right",
                      },
                      {
                        key: "isReconciled",
                        label: t("accounting.bankStatementDetail.columnReconciled"),
                        type: "boolean",
                        align: "center",
                      },
                    ],
                    emptyMessage: t("accounting.bankStatementDetail.emptyLines"),
                  },
                }}
                data={lines}
                useCard={false}
              />
            )
          },
        },
        {
          id: "import-lines",
          label: t("accounting.bankStatementImportLines.tab", { defaultValue: "Imported lines" }),
          content: (record) => (
            <BankStatementImportLinesSection
              organizationId={orgId}
              companyId={operatingCompanyId}
              statementId={String(record.id ?? "")}
            />
          ),
        },
        {
          id: "reconcile",
          label: t("accounting.actions.reconcile"),
          content: (record) => (
            <Button type="button" variant="outline" onClick={() => setBankStatementDetail(record)}>
              {t("accounting.bankStatementDetail.manualReconcileHeading")}
            </Button>
          ),
        },
      ],
    }
  }, [t, bankStatementLines, currencies, orgId, operatingCompanyId, journalLabelMap, partnerLabelMap])

  const accountMoveRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const moveStatus = {
      badgeVariants: {
        Draft: "secondary",
        Posted: "default",
        Cancelled: "destructive",
      } as Record<string, BadgeVariant>,
      badgeLabels: {
        Draft: t("accounting.states.draft"),
        Posted: t("accounting.states.posted"),
        Cancelled: t("accounting.states.cancelled"),
      },
    }
    const linesConfig = accountMoveLinesTableConfig(t, {
      accountLabelMap,
      sourceDocumentLabelMap,
      productSkus: ledgerSkus,
      renderSources: ledgerDocumentReadAllowed ? (row) => renderLedgerSources("account_move_line", row.id, row.companyId) : undefined,
    })
    return {
      titleKey: "name",
      statusKey: "state",
      statusBadgeVariants: moveStatus.badgeVariants,
      statusBadgeLabels: moveStatus.badgeLabels,
      detailConfig: accountMoveDetailConfig(t),
      auditTableName: "account_move",
      discussion: {},
      openHref: invoiceRecordHref,
      customTabs: [
        {
          id: "lines",
          label: t("accounting.tabs.moveLines"),
          content: (record) => {
            const moveId = String(record.id ?? "")
            const lines = accountMoveLines.filter(
              (line) => String(line.moveId ?? "") === moveId,
            )
            return (
              <EntityView
                config={{
                  ...linesConfig,
                  title: "",
                  description: undefined,
                }}
                data={lines}
                useCard={false}
              />
            )
          },
        },
      ],
    }
  }, [t, accountMoveLines, accountLabelMap, sourceDocumentLabelMap, ledgerSkus, ledgerDocumentReadAllowed, renderLedgerSources])

  /**
   * Record sheet for invoices and bills: move overview + lines + audit trail,
   * plus an Actions tab that opens the legacy InvoiceDetailModal for
   * workflow actions (post draft, register payment, credit note, PDF, email).
   */
  const invoiceBillRecordSheet = useMemo(
    (): EntityRecordSheetConfig => ({
      ...accountMoveRecordSheet,
      wide: true,
      overviewContent: (record) => <FinanceReviewWorkspace
        editorLabel={t("financeReview.savedDetails", { defaultValue: "Saved details" })}
        editor={<EntityDetail config={accountMoveRecordSheet.detailConfig} data={record} />}
        preview={<BillSourcePreview organizationId={BigInt(organizationId)} companyId={BigInt(operatingCompanyId ?? 0)} recordId={String(record.id)} />}
      />,
      customTabs: [
        ...(accountMoveRecordSheet.customTabs ?? []),
        {
          id: "actions",
          label: t("accounting.invoices.recordSheet.actionsTab"),
          content: (record) => (
            <Button
              type="button"
              variant="outline"
              data-testid="accounting-invoice-record-actions"
              onClick={() => {
                setInvoiceSheetRecord(null)
                // ACC-RI-018 rationale: safe because this generic sheet is installed only on AccountMove tabs.
                setSelectedInvoice(record as unknown as AccountMove)
              }}
            >
              {t("accounting.invoices.recordSheet.openActions")}
            </Button>
          ),
        },
      ],
    }),
    [accountMoveRecordSheet, t, organizationId, operatingCompanyId],
  )


  return {
    ledgerSkus,
    ledgerDocumentReadAllowed,
    renderLedgerSources,
    renderMoveSources,
    renderLineSources,
    paymentRecordSheet,
    bankStatementRecordSheet,
    accountMoveRecordSheet,
    invoiceBillRecordSheet,
  }
}

export type AccountingRecordSheetsBundle = ReturnType<typeof useAccountingRecordSheets>
