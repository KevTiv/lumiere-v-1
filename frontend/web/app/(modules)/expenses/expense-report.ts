import { expenseSheetState } from '@lumiere/erp-shared/state-registry';
import { expenseSheetLabels } from '@lumiere/i18n/state-labels';
import type { TFunction } from 'i18next';

type Row = Record<string, unknown>;

/** Where an expense report's page lives. */
export function expenseReportHref(sheet: Row): string | undefined {
  return sheet.id == null ? undefined : `/expenses/reports/${String(sheet.id)}`;
}

/** Draft → submitted → approved → posted → done; a refused report is shown outside the flow. */
export function expenseReportStatusBar(
  sheet: Row,
  t: TFunction,
): { steps: Array<{ id: string; label: string }>; current: string; terminal?: { label: string } } {
  const state = expenseSheetState.id(sheet.state);
  const steps = expenseSheetState.ids
    .filter((id) => id !== 'Refused')
    .map((id) => ({ id, label: expenseSheetLabels.label(id, t) }));
  if (state === 'Refused') {
    return { steps, current: '', terminal: { label: expenseSheetLabels.label(state, t) } };
  }
  return { steps, current: state ?? '' };
}

/** The expenses on one report. */
export function expensesOfReport(expenses: ReadonlyArray<Row>, sheetId: string): Row[] {
  return expenses.filter((row) => String(row.sheetId ?? row.sheet_id ?? '') === sheetId);
}

/** The accounting entries a report has produced: its journal entry, reimbursement and rebill. */
export function reportMoveIds(sheet: Row): Array<{ key: 'post' | 'reimbursement' | 'rebill'; id: string }> {
  const pick = (camel: string, snake: string) => {
    const value = sheet[camel] ?? sheet[snake];
    return value != null && value !== '' ? String(value) : undefined;
  };
  const entries: Array<{ key: 'post' | 'reimbursement' | 'rebill'; id: string | undefined }> = [
    { key: 'post', id: pick('accountMoveId', 'account_move_id') },
    { key: 'reimbursement', id: pick('reimbursementMoveId', 'reimbursement_move_id') },
    { key: 'rebill', id: pick('rebillMoveId', 'rebill_move_id') },
  ];
  return entries.filter((entry): entry is { key: 'post' | 'reimbursement' | 'rebill'; id: string } => entry.id != null);
}
