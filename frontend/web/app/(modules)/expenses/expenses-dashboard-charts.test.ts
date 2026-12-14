import assert from 'node:assert/strict';
import test from 'node:test';

import type { HrExpense, HrExpenseSheet } from '@lumiere/stdb/types';

import { expensePatterns } from './expense-patterns';
import { approvalBacklog, monthlySpend, spendByCategory } from './expenses-dashboard-charts';

const now = new Date(2026, 9, 18, 12);
type Ts = HrExpense['date'];
const at = (y: number, m: number, d: number) =>
  ({ microsSinceUnixEpoch: BigInt(new Date(y, m, d).getTime()) * 1000n }) as unknown as Ts;

let nextId = 1n;
function expense(fields: Partial<HrExpense>): HrExpense {
  return {
    id: nextId++,
    state: { tag: 'Approved' },
    lineKind: { tag: 'Standard' },
    paymentMode: { tag: 'OutOfPocket' },
    totalAmount: 100,
    date: at(2026, 9, 5),
    ...fields,
  } as HrExpense;
}

const october = { startMs: new Date(2026, 9, 1).getTime(), endMs: now.getTime() };
const september = { startMs: new Date(2026, 8, 1).getTime(), endMs: new Date(2026, 9, 1).getTime() - 1 };

test('spend by category uses the product name, else the line kind', () => {
  const products = new Map([['5', 'Travel']]);
  const items = spendByCategory(
    [
      expense({ productId: 5n, totalAmount: 300 }),
      expense({ productId: 5n, totalAmount: 100, date: at(2026, 8, 3) }),
      expense({ lineKind: { tag: 'Mileage' }, totalAmount: 40 }),
      expense({ state: { tag: 'Draft' }, totalAmount: 999 }),
      expense({ state: { tag: 'Approved', invalid: true } as HrExpense['state'], totalAmount: 900 }),
      expense({ state: { tag: 'Approuvé' } as unknown as HrExpense['state'], totalAmount: 800 }),
    ],
    products,
    october,
    september,
  );
  assert.deepEqual(items, [
    { label: 'Travel', value: 300, change: 200, hint: '1 expense' },
    { label: 'Mileage', value: 40, change: undefined, hint: '1 expense' },
  ]);
});

test('monthly spend splits out-of-pocket and card spend', () => {
  const rows = monthlySpend(
    [
      expense({ totalAmount: 100 }),
      expense({ totalAmount: 60, paymentMode: { tag: 'CorporateCard' } }),
      expense({ totalAmount: 5, state: { tag: 'Refused' } }),
    ],
    now,
    2,
  );
  assert.deepEqual(rows, [
    { month: 'Sep', outOfPocket: 0, corporateCard: 0, count: 0 },
    { month: 'Oct', outOfPocket: 100, corporateCard: 60, count: 2 },
  ]);
});

test('approval backlog lists in-flight reports oldest first', () => {
  const sheets = [
    { id: 1n, name: 'Trip', employeeId: 7n, state: { tag: 'Approved' }, totalAmount: 50, currencyId: 1n, createdAt: at(2026, 9, 10) },
    { id: 2n, name: 'Dinner', employeeId: 8n, state: { tag: 'Submitted' }, totalAmount: 20, currencyId: 1n, createdAt: at(2026, 9, 1) },
    { id: 3n, name: 'Done', employeeId: 8n, state: { tag: 'Posted' }, totalAmount: 20, currencyId: 1n, createdAt: at(2026, 9, 1) },
  ] as unknown as HrExpenseSheet[];
  const rows = approvalBacklog(sheets, new Map([['7', 'Ada']]), new Map([['1', 'USD']]), now.getTime());
  assert.deepEqual(rows.map((row) => row.report), ['Dinner', 'Trip']);
  assert.deepEqual(rows.map((row) => row.status), ['Submitted', 'Approved']);
  assert.deepEqual(rows[0]!.tabIds, ['all', 'awaiting-approval']);
  assert.equal(rows[0]!.ageDays, 17);
  assert.equal(rows[1]!.employee, 'Ada');
  assert.equal(rows[0]!.employee, 'Employee #8');
});

test('expense review preserves evidence and separates departments, currencies and companies', () => {
  const base = { organizationId: 7n, companyId: 8n, employeeId: 9n, currencyId: 10n, merchantKey: 'Market',
    totalAmount: 125, state: 'Posted', date: '2026-01-14' };
  const rows = [
    base, { ...base, date: '2026-02-11' }, { ...base, date: '2026-03-10' },
    { ...base, date: '2026-03-10' }, { ...base, date: '2026-04-04', totalAmount: 300 },
    { ...base, state: 'Draft' }, { ...base, companyId: 12n }, { ...base, currencyId: 2n },
    { ...base, employeeId: 3n }, { ...base, merchantKey: 'Other' },
  ].map((row, i) => ({ ...row, id: String(i + 1) }));
  const employees = [{ id: 9n, departmentId: 50n, companyId: 8n, organizationId: 7n },
    { id: 3n, departmentId: 51n, companyId: 12n, organizationId: 7n }];
  const groups = expensePatterns(rows, employees, 7n, 8n);
  assert.deepEqual(groups?.find((g) => g.kind === 'duplicate')?.entries.map((row) => row.id), ['3', '4']);
  assert.equal(groups?.find((g) => g.kind === 'repeated')?.entries.length, 4);
  assert.equal(groups?.find((g) => g.kind === 'increase')?.reference, 125);
  assert.deepEqual(groups?.filter((g) => g.kind === 'department').map((g) => [g.departmentId, g.entries.length]), [['50', 6], ['50', 1]]);
  assert.equal(expensePatterns([...rows, rows[0]!], employees, 7n, 8n), null);
  assert.deepEqual(expensePatterns(rows, [], 7n, 8n)?.filter((g) => g.kind === 'department'), []);
});
