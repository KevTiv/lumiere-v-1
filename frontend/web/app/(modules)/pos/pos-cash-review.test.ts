import assert from 'node:assert/strict';
import test from 'node:test';
import { cashReportMessageId, closingCashAmount, drawerCashMethods, drawerCurrency, matchesDrawerScope, minorInput, registerEntries, reviewDrawer, suggestedCashCount, worksheetEntries, type RegisterHistory } from './pos-cash-review';

const rwf = { code: 'RWF', decimals: 0 };
const entries = { counted: '485000', receipts: '460000', added: '10000', removed: '30000' };

test('drawer review stays within the session, register, organization and operating company', () => {
  const session = { organization_id: 17, config_id: '9007199254740993' };
  const config = { organizationId: 17, companyId: 8, id: '9007199254740993' };
  assert.equal(matchesDrawerScope(session, config, 17n, 8n), true);
  assert.equal(matchesDrawerScope(session, { ...config, id: '9007199254740992' }, 17n, 8n), false);
  assert.equal(matchesDrawerScope(session, { ...config, organizationId: 10 }, 17n, 8n), false);
  assert.equal(matchesDrawerScope(session, config, 17n, 11n), false);
  assert.equal(matchesDrawerScope(session, undefined, 17n, 8n), false);
  assert.equal(matchesDrawerScope(session, config, 17n), false);
});

test('missing, ambiguous and unscoped currency rows cannot silently default to cents', () => {
  const row = { id: 2, code: 'RWF', decimal_places: 0 };
  assert.deepEqual(drawerCurrency([row], 2n), rwf);
  assert.equal(drawerCurrency([row], null), null);
  assert.equal(drawerCurrency([row, row], 2), null);
  assert.equal(drawerCurrency([{ ...row, decimal_places: undefined }], 2), null);
  assert.equal(drawerCurrency([{ ...row, id: 0 }], 0), null);
});

test('only visible cash-counting methods from this register and company are suggested', () => {
  const cash = { id: 8, name: 'Cash drawer', companyId: 2, paymentMethodType: { tag: 'Cash' }, isCashCount: true };
  assert.deepEqual(drawerCashMethods([
    cash, { ...cash, id: 9, paymentMethodType: 'DigitalWallet' }, { ...cash, id: 10, companyId: 1 },
    { ...cash, id: 11, isCashCount: undefined }, { ...cash, id: 12, isCardPayment: true }, { ...cash, id: 13 },
  ], [8, 9, 10, 11, 12], 2n), ['Cash drawer']);
});

test('one explicit matching report can suggest a count without importing store IDs or dates', () => {
  assert.equal(suggestedCashCount('Kigali Central, till 2, evening shift, 14 May, counted RWF 485,000.', rwf), '485000');
  assert.equal(suggestedCashCount('Cash counted: USD 49.25', { code: 'USD', decimals: 2 }), '49.25');
  for (const text of ['485k', 'Till 2 14 May 485000', 'Sales RWF 485000', 'Counted USD 5', 'Counted RWF 50.5',
    'Counted RWF 485,00', 'Counted RWF 485000 yesterday', 'Counted RWF -12', 'Counted RWF 4\nCounted RWF 5',
    'Originally RWF 485000, counted RWF 490000', 'Counted RWF 1e5']) {
    assert.equal(suggestedCashCount(text, rwf), null, text);
  }
});

test('cash-only worksheet compares confirmed net receipts and cash movements to the actual count', () => {
  assert.deepEqual(reviewDrawer(50000, entries, 0), { expected: 490000n, counted: 485000n, variance: -5000n, closingBalance: 485000 });
  assert.equal(reviewDrawer(50000, { ...entries, counted: '490000' }, 0)?.variance, 0n);
  assert.equal(reviewDrawer(50000, { ...entries, counted: '492000' }, 0)?.variance, 2000n);
  const decimal = { receipts: '-10.03', added: '0.01', removed: '1.98', counted: '10' };
  assert.equal(reviewDrawer(22, decimal, 2)?.variance, 0n);
  assert.equal(reviewDrawer(22, { ...decimal, counted: '10.123' }, 3)?.variance, 123n);
});

test('no variance on missing movements, malformed inputs, unsafe amounts or an impossible expected cash', () => {
  for (const key of Object.keys(entries)) {
    assert.equal(reviewDrawer(50000, { ...entries, [key]: '' }, 0), null);
  }
  assert.equal(reviewDrawer(undefined, entries, 0), null);
  assert.equal(reviewDrawer(50, { ...entries, counted: '1e3' }, 0), null);
  assert.equal(reviewDrawer(50, { ...entries, added: '-2' }, 0), null);
  assert.equal(reviewDrawer(50, { ...entries, removed: '-2' }, 0), null);
  assert.equal(reviewDrawer(50, { ...entries, removed: '540000' }, 0), null);
  assert.equal(reviewDrawer(50, { ...entries, counted: '9007199254740992' }, 0), null);
  assert.equal(reviewDrawer(50, { ...entries, counted: '0.001' }, 2), null);
});

test('zero is an explicit closing count while invalid or missing balances cannot be posted', () => {
  assert.equal(closingCashAmount(0), 0);
  assert.equal(closingCashAmount('149.99'), 149.99);
  for (const value of ['', undefined, ' ', '1e4', '145abc', null, false, NaN, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(closingCashAmount(value), null);
  }
});

test('fixed-point inputs preserve the payment source and reject edited payment totals', () => {
  const history: RegisterHistory = {
    actorId: 'operator', companyId: '7', organizationId: '3', configId: '8', sessionId: '11',
    canSave: true, canReview: false, canPrefill: false, orderCount: 2, openingMinor: 1225,
    code: 'USD', currencyId: '2', decimals: 2, source: null, events: [], netCashMinor: -1025,
  };
  assert.equal(minorInput(-1, 2), '-0.01');
  assert.equal(minorInput(9007199254740991, 6), '9007199254.740991');
  assert.equal(worksheetEntries(history).receipts, '-10.25');
  const draft = { counted: '2.00', receipts: '-10.25', added: '0', removed: '0' };
  const expected = { countedMinor: 200, receiptsMinor: -1025, addedMinor: 0, removedMinor: 0, fromPayments: true };
  assert.deepEqual(registerEntries(draft, history), expected);
  assert.equal(registerEntries({ ...draft, receipts: '0' }, history), null);
  assert.equal(registerEntries({ ...draft, counted: '' }, history), null);
  assert.equal(worksheetEntries({ ...history, netCashMinor: null }).receipts, '');
  assert.deepEqual(registerEntries(draft, { ...history, netCashMinor: null }), { ...expected, fromPayments: false });
});


test('direct, Meta group and imported message references retain their own canonical ID ranges', () => {
  for (const id of ['123', '18446744073709551615', 'group-123', 'group-9223372036854775807', 'history-123', 'history-9223372036854775807']) {
    assert.equal(cashReportMessageId(id), id);
  }
  for (const id of [null, '', '0', '01', '-3', ' 3 ', '18446744073709551616', 'group-', 'group-0', 'group-01',
    'history-01', 'history-group-1', 'history-9223372036854775808', 'history-0', 'group-9223372036854775808', 'group-3.1', 'group-3&messageId=4', 'group-+3', 'group-3\n', 'group--3']) {
    assert.equal(cashReportMessageId(id), null);
  }
});
