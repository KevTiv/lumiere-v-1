/**
 * Maps Reports module form payloads to SpacetimeDB `create_financial_report` params.
 */

import type {
  CreateFinancialReportParams,
  CreateTrialBalanceEntryParams,
  ReportType,
} from '@lumiere/stdb/types'

import { formValue as field } from "./form-coercion"
import { recordIdFromForm } from "./u64"
import { stbTimestampFromValue } from "./stb-timestamp"


/** Account hierarchy depth allowed by the backend (0–9). */
function parseHierarchyLevel(v: unknown, fallback = 2): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(9, Math.max(0, Math.trunc(n)))
}

function toReportType(raw: unknown): ReportType {
  const s = String(raw ?? "trialBalance")
  switch (s) {
    case "balanceSheet":
      return { tag: "BalanceSheet" }
    case "profitAndLoss":
      return { tag: "ProfitAndLoss" }
    case "cashFlow":
      return { tag: "CashFlow" }
    case "trialBalance":
      return { tag: "TrialBalance" }
    case "generalLedger":
      return { tag: "GeneralLedger" }
    case "agedReceivable":
      return { tag: "AgedReceivable" }
    case "agedPayable":
      return { tag: "AgedPayable" }
    case "partnerBalance":
      return { tag: "PartnerBalance" }
    default:
      return { tag: "TrialBalance" }
  }
}

/**
 * @returns Params for `create_financial_report`, or `null` if required fields are invalid.
 */
export function toCreateFinancialReportParams(
  formData: Record<string, unknown>,
): CreateFinancialReportParams | null {
  const name = String(formData.name ?? '').trim()
  if (!name) return null

  const dateFrom = stbTimestampFromValue(formData.dateFrom)
  const dateTo = stbTimestampFromValue(formData.dateTo)
  if (!dateFrom || !dateTo) return null
  if (dateTo.microsSinceUnixEpoch <= dateFrom.microsSinceUnixEpoch) return null

  const targetMoveRaw = String(formData.targetMove ?? 'posted').toLowerCase()
  const targetMove = targetMoveRaw === 'all' ? 'all' : 'posted'

  const comparisonRaw = String(formData.comparisonMode ?? 'none')
  const comparisonMode = ['none', 'previous_period', 'previous_year'].includes(comparisonRaw)
    ? comparisonRaw
    : 'none'

  const currencyId = recordIdFromForm(formData.currencyId)
  const resultCurrencyId = recordIdFromForm(formData.resultCurrencyId)
  if (currencyId == null || resultCurrencyId === null) return null
  const hierarchyLevel = parseHierarchyLevel(formData.hierarchyLevel, 2)

  return {
    name,
    reportType: toReportType(formData.reportType),
    dateFrom,
    dateTo,
    currencyId,
    targetMove,
    comparisonMode,
    filterAnalyticAccountIds: [],
    filterAccountIds: [],
    filterPartnerIds: [],
    filterJournalIds: [],
    hierarchyLevel,
    showZeroLines: Boolean(formData.showZeroLines),
    showHierarchy: Boolean(formData.showHierarchy),
    showPercentage: Boolean(formData.showPercentage),
    showDebitCredit: Boolean(formData.showDebitCredit ?? true),
    reportData: undefined,
    exportFormat: undefined,
    exportedFileUrl: undefined,
    resultCurrencyId: resultCurrencyId ?? currencyId,
    metadata: undefined,
  }
}

/** Normalize API row state (sum type or string) to a lowercase tag for filters and KPIs. */
export function reportStateTag(state: unknown): string {
  if (state == null) return ''
  if (typeof state === 'object' && !Array.isArray(state)) {
    const keys = Object.keys(state as object)
    if (keys.length === 1) return keys[0]?.toLowerCase()
  }
  return String(state).toLowerCase()
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function toCreateTrialBalanceEntryParams(
  formData: Record<string, unknown>,
): CreateTrialBalanceEntryParams | null {
  const reportId = recordIdFromForm(field(formData, 'reportId', 'report_id'))
  const accountId = recordIdFromForm(field(formData, 'accountId', 'account_id'))
  const accountCode = String(field(formData, 'accountCode', 'account_code') ?? '').trim()
  const accountName = String(field(formData, 'accountName', 'account_name') ?? '').trim()
  const currencyId = recordIdFromForm(field(formData, 'currencyId', 'currency_id'))
  const parentId = recordIdFromForm(field(formData, 'parentId', 'parent_id'))
  if (reportId == null || accountId == null || !accountCode || !accountName || currencyId == null || parentId === null) {
    return null
  }

  const levelRaw = field(formData, 'level', 'level')
  const level =
    levelRaw == null || levelRaw === ''
      ? 0
      : Math.min(255, Math.max(0, Math.trunc(num(levelRaw))))

  return {
    reportId,
    accountId,
    accountCode,
    accountName,
    openingDebit: num(field(formData, 'openingDebit', 'opening_debit'), 0),
    openingCredit: num(field(formData, 'openingCredit', 'opening_credit'), 0),
    periodDebit: num(field(formData, 'periodDebit', 'period_debit'), 0),
    periodCredit: num(field(formData, 'periodCredit', 'period_credit'), 0),
    currencyId,
    parentId,
    level,
    isLeaf: field(formData, 'isLeaf', 'is_leaf') === true,
  }
}
