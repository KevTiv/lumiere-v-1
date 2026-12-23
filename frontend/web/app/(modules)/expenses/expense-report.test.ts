import assert from 'node:assert/strict';
import test from 'node:test';
import { i18n } from '@lumiere/i18n/config';

import { currentReportLine, expenseReportHref, expenseReportStatusBar, expensesOfReport, reportMoveIds } from './expense-report';

const t = i18n.getFixedT('en');

test('receipt review follows the current line and closes when its report or scope changes', () => {
  const sheet = { id: 8, organizationId: 7, companyId: 2, state: 'Submitted' };
  const line = { id: '9007199254740993', sheet_id: 8, organization_id: 7, company_id: 2, attachmentIds: [9] };
  const resolve = (rows: Parameters<typeof currentReportLine>[0], report = sheet) =>
    currentReportLine(rows, report, BigInt(line.id), 7n, 2n);
  const updated = { ...line, attachmentIds: [11] };
  assert.equal(resolve([updated]), updated);
  assert.equal(resolve([line], { ...sheet, state: 'Refused' }), null);
  assert.equal(resolve([line], { ...sheet, companyId: 3 }), null);
  assert.equal(resolve([line, updated]), null);
  for (const patch of [
    { sheet_id: null }, { sheet_id: 9 }, { id: Number(line.id) },
    { company_id: 3 }, { organization_id: 9 }, { company_id: undefined },
  ]) assert.equal(resolve([{ ...line, ...patch }]), null);
});

test('a report links to its own page', () => {
  assert.equal(expenseReportHref({ id: 4 }), '/expenses/reports/4');
  assert.equal(expenseReportHref({}), undefined);
});

test('the status bar runs draft to done and puts a refused report outside the flow', () => {
  const bar = expenseReportStatusBar({ state: { tag: 'Submitted' } }, t);

  assert.deepEqual(bar.steps.map((s) => s.id), ['Draft', 'Submitted', 'Approved', 'Posted', 'Done']);
  assert.equal(bar.current, 'Submitted');
  const french = expenseReportStatusBar({ state: { posted: [] } }, i18n.getFixedT('fr'));
  assert.equal(french.current, 'Posted');
  assert.equal(french.steps.find((step) => step.id === french.current)?.label, 'Comptabilisé');
  assert.equal(expenseReportStatusBar({ state: 'Comptabilisé' }, t).current, '');
  const refused = expenseReportStatusBar({ state: 'Refused' }, t);
  assert.equal(refused.current, '');
  assert.equal(refused.terminal?.label, 'Refused');
});

test('expenses are matched to their report whichever way the id is spelled', () => {
  const rows = [{ id: 1, sheetId: 7 }, { id: 2, sheet_id: '7' }, { id: 3, sheetId: 8 }, { id: 4 }];

  assert.deepEqual(expensesOfReport(rows, '7').map((r) => r.id), [1, 2]);
});

test('only the accounting entries that exist are listed', () => {
  assert.deepEqual(reportMoveIds({ accountMoveId: 5, reimbursement_move_id: 6, rebillMoveId: null }), [
    { key: 'post', id: '5' },
    { key: 'reimbursement', id: '6' },
  ]);
  assert.deepEqual(reportMoveIds({}), []);
});
