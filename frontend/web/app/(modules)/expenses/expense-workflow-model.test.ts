import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildEmployeeNameMap,
  cardMatchCandidates,
  companyWorkflowRows,
  eligibleExpenseReports,
  reportCurrencyTotals,
  resolveInboxItemDisplay,
  workflowOptions,
} from './expense-workflow-model'

test('record choices require exact organization and company without losing large IDs', () => {
  const rows = [
    { id: '9007199254740993', organizationId: 1n, companyId: 2n, name: 'Travel' },
    { id: 2, organizationId: 1n, companyId: 3n },
    { id: 3, organizationId: 9n, companyId: 2n },
    { id: 4, organizationId: 1n },
  ]
  assert.deepEqual(workflowOptions(companyWorkflowRows(rows, 1n, 2n)), [{ value: '9007199254740993', label: 'Travel' }])
  assert.deepEqual(companyWorkflowRows(rows, 1n, 0n), [])
})

test('reports offered to an expense match its employee, currency and draft state', () => {
  const rows = [
    { id: '1', employeeId: 4n, currencyId: 5n, state: { tag: 'Draft' } },
    { id: '2', employeeId: 4n, currencyId: 6n, state: 'Draft' },
    { id: '3', employeeId: 7n, currencyId: 5n, state: 'Draft' },
    { id: '4', employeeId: 4n, currencyId: 5n, state: 'Submitted' },
  ]
  assert.deepEqual(eligibleExpenseReports(rows, { employeeId: 4n, currencyId: 5n }).map(row => row.id), ['1'])
  assert.deepEqual(eligibleExpenseReports(rows, { employeeId: 4n }), [])
})

test('dashboard separates currencies and never labels missing amounts as dollars or zero', () => {
  const codes = new Map([['1', 'USD'], ['2', 'EUR']])
  const value = reportCurrencyTotals([{ currencyId: 1, totalAmount: 10 }, { currencyId: 2, totalAmount: 20 }, { currencyId: 1, totalAmount: 5 }], codes, 'en-US', 'Unavailable')
  assert.match(value, /USD.*15\.00/)
  assert.match(value, /EUR.*20\.00/)
  assert.equal(reportCurrencyTotals([{ totalAmount: 10 }], codes, 'en-US', 'Unavailable'), 'Unavailable')
  assert.equal(reportCurrencyTotals([{ currencyId: 1 }], codes, 'en-US', 'Unavailable'), 'Unavailable')
  assert.equal(reportCurrencyTotals([{ currencyId: 1, totalAmount: 0 }], codes, 'en-US', 'Unavailable').includes('0.00'), true)
  assert.equal(reportCurrencyTotals([], codes, 'en-US', 'Unavailable'), '—')
})

test('card candidates match payment mode, currency, amount tolerance and merchant', () => {
  const line = { currencyId: 1, amount: 12, merchantKey: 'Cafe' }
  const valid = { id: 'good', currencyId: 1, totalAmount: 12, paymentMode: { tag: 'CorporateCard' }, merchantKey: 'Cafe' }
  const rows = [valid, { ...valid, id: 'cash', paymentMode: 'OutOfPocket' }, { ...valid, id: 'other-currency', currencyId: 2 }, { ...valid, id: 'wrong-amount', totalAmount: 22 }, { ...valid, id: 'other-merchant', merchantKey: 'Taxi' }]
  assert.deepEqual(cardMatchCandidates(rows, line).map(row => row.id), ['good'])
})

test('approval inbox resolves employee name, formatted currency amount, and expense date without exposing raw IDs or USD fallback', () => {
  const employeeNames = buildEmployeeNameMap([
    { id: 42n, name: 'Aline Mukamana' },
    { id: 99n, name: '   ' },
  ])
  const currencyCodes = new Map([['1', 'RWF'], ['2', 'EUR']])
  const oct12Micros = { microsSinceUnixEpoch: BigInt(Date.UTC(2026, 9, 12, 12, 0, 0)) * 1000n }
  const oct14Micros = { microsSinceUnixEpoch: BigInt(Date.UTC(2026, 9, 14, 12, 0, 0)) * 1000n }

  const sheetDisplay = resolveInboxItemDisplay(
    'to-approve',
    {
      id: 7n,
      name: 'Kigali client visit',
      employeeId: 42n,
      currencyId: 1n,
      totalAmount: 45000,
      createdAt: oct14Micros,
    },
    {
      employeeNames,
      currencyCodes,
      companyCurrencyCode: 'EUR',
      locale: 'en-US',
      unknownEmployeeLabel: 'Employee unavailable',
      amountUnavailableLabel: 'Amount unavailable',
      dateUnavailableLabel: 'Date unavailable',
      sheetExpenses: [{ id: 100n, sheetId: 7n, date: oct12Micros }],
    },
  )
  assert.equal(sheetDisplay.title, 'Kigali client visit')
  assert.equal(sheetDisplay.employeeName, 'Aline Mukamana')
  assert.match(sheetDisplay.amountLabel, /RWF|RF/)
  assert.match(sheetDisplay.amountLabel, /45,000/)
  assert.ok(!sheetDisplay.amountLabel.includes('$'), sheetDisplay.amountLabel)
  assert.match(sheetDisplay.dateLabel, /2026/)

  // Missing employee name must never expose raw employee ID; unknown currency must never fall back to USD.
  const missingDisplay = resolveInboxItemDisplay(
    'missing-receipt',
    {
      id: 8n,
      name: 'Airport taxi',
      employeeId: 99n,
      currencyId: 777n,
      totalAmount: 18.5,
      date: oct12Micros,
    },
    {
      employeeNames,
      currencyCodes,
      companyCurrencyCode: 'EUR',
      locale: 'en-US',
      unknownEmployeeLabel: 'Employee unavailable',
      amountUnavailableLabel: 'Amount unavailable',
      dateUnavailableLabel: 'Date unavailable',
    },
  )
  assert.equal(missingDisplay.employeeName, 'Employee unavailable')
  assert.ok(!missingDisplay.employeeName.includes('99'))
  assert.match(missingDisplay.amountLabel, /18\.50/)
  assert.match(missingDisplay.amountLabel, /currency unavailable/)
  assert.ok(!missingDisplay.amountLabel.includes('$') && !missingDisplay.amountLabel.includes('USD'))
  assert.match(missingDisplay.dateLabel, /2026/)

  // Unmatched card statement line displays merchant, ref, amount, and transaction date.
  const cardDisplay = resolveInboxItemDisplay(
    'unmatched-card',
    {
      id: 11n,
      externalRef: 'STMT-009',
      merchantKey: 'Kigali Coffee Co',
      amount: 24.75,
      currencyId: 2n,
      transactionDate: oct14Micros,
    },
    {
      employeeNames,
      currencyCodes,
      locale: 'en-US',
      unknownEmployeeLabel: 'Employee unavailable',
      amountUnavailableLabel: 'Amount unavailable',
      dateUnavailableLabel: 'Date unavailable',
    },
  )
  assert.equal(cardDisplay.title, 'Kigali Coffee Co')
  assert.equal(cardDisplay.secondaryLabel, 'STMT-009')
  assert.equal(cardDisplay.employeeName, null)
  assert.match(cardDisplay.amountLabel, /24\.75/)
  assert.match(cardDisplay.amountLabel, /€|EUR/)
  assert.match(cardDisplay.dateLabel, /2026/)
})
