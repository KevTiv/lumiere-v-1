import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildNewInvoicePaymentParams,
  eligiblePaymentJournalsForMove,
  findCreatedPaymentId,
  linkedPaymentsForInvoice,
  canReconcilePayment,
  reconcilablePaymentMoves,
  canResetMove,
  canCancelMove,
  canEditMoveLines,
  canRecomputeInvoiceTotals,
  canRegisterPayment,
  paymentJournalOptionLabel,
  paymentOptionLabel,
  registrablePayments,
  registrableInvoicesForPayment,
} from './invoice-actions';

const tag = (value: string) => ({ tag: value });

test('only never-posted cancelled moves can reset to draft', () => {
  assert.equal(canResetMove({ state: tag('Cancelled'), postedBefore: false }), true);
  assert.equal(canResetMove({ state: tag('Cancelled'), posted_before: false }), true);
  assert.equal(canResetMove({ state: tag('Cancelled'), postedBefore: true }), false);
  assert.equal(canResetMove({ state: tag('Posted'), postedBefore: true }), false);
  assert.equal(canResetMove({ state: tag('Draft'), postedBefore: false }), false);
  assert.equal(canResetMove({ state: tag('Cancelled') }), false);
});

test('only draft moves can be cancelled directly', () => {
  assert.equal(canCancelMove({ state: tag('Draft') }), true);
  assert.equal(canCancelMove({ state: tag('Posted') }), false);
  assert.equal(canCancelMove({ state: tag('Cancelled') }), false);
});

test('a payment can be registered on a posted invoice or bill with a balance', () => {
  const open = { state: tag('Posted'), amountResidual: 50 };
  assert.equal(canRegisterPayment(open, 'invoice'), true);
  assert.equal(canRegisterPayment(open, 'bill'), true);
  assert.equal(canRegisterPayment(open, 'creditNote'), false);
  assert.equal(canRegisterPayment({ ...open, amountResidual: 0 }, 'invoice'), false);
  assert.equal(canRegisterPayment({ state: tag('Draft'), amountResidual: 50 }, 'invoice'), false);
});

test('registrable payments are posted payments of the same company, partner, and currency', () => {
  const move = { companyId: 1n, partnerId: 10n, currencyId: 7n };
  const payments = [
    { id: 1, state: tag('Paid'), companyId: 1n, partnerId: 10n, currencyId: 7n },
    { id: 2, state: tag('NotPaid'), companyId: 1n, partnerId: 10n, currencyId: 7n },
    { id: 3, state: tag('Paid'), companyId: 2n, partnerId: 10n, currencyId: 7n },
    { id: 4, state: tag('Paid'), companyId: 1n, partnerId: 99n, currencyId: 7n },
    { id: 5, state: tag('Paid'), companyId: 1n, currencyId: 7n },
    { id: 6, state: tag('Paid'), companyId: 1n, partnerId: 10n, currencyId: 8n },
    { id: 7, state: tag('Paid'), partnerId: 10n },
  ];
  assert.deepEqual(registrablePayments(payments, move).map((p) => p.id), [1, 7]);
});

test('registrable invoices for a payment filter by company, partner, currency, and open balance', () => {
  const payment = { id: 5, companyId: 1n, partnerId: 10n, currencyId: 7n, state: tag('Paid') };
  const moves = [
    { id: 1, companyId: 1n, partnerId: 10n, currencyId: 7n, state: tag('Posted'), moveType: tag('OutInvoice'), amountResidual: 100 },
    { id: 2, companyId: 1n, partnerId: 11n, currencyId: 7n, state: tag('Posted'), moveType: tag('OutInvoice'), amountResidual: 100 },
    { id: 3, companyId: 1n, partnerId: 10n, currencyId: 8n, state: tag('Posted'), moveType: tag('OutInvoice'), amountResidual: 100 },
    { id: 4, companyId: 2n, partnerId: 10n, currencyId: 7n, state: tag('Posted'), moveType: tag('OutInvoice'), amountResidual: 100 },
    { id: 5, companyId: 1n, partnerId: 10n, currencyId: 7n, state: tag('Posted'), moveType: tag('OutInvoice'), amountResidual: 0 },
  ];
  assert.deepEqual(registrableInvoicesForPayment(moves, payment).map((m) => m.id), [1]);
});

test('payment labels show reference, partner name, and formatted currency amount', () => {
  const labels = {
    partnerLabelMap: new Map([['10', 'Acme Corp']]),
    currencyLabelMap: new Map([['7', 'USD']]),
  };
  const formatted = paymentOptionLabel(
    { id: 7, ref: 'PAY/7', partnerId: 10n, currencyId: 7n, amount: 250 },
    labels,
  );
  assert.ok(formatted.includes('PAY/7'), formatted);
  assert.ok(formatted.includes('Acme Corp'), formatted);
  assert.ok(formatted.includes('USD'), formatted);
  assert.ok(formatted.includes('250.00'), formatted);

  assert.equal(paymentOptionLabel({ id: 7, ref: 'PAY/7', amount: 10 }), 'PAY/7 · 10');
  assert.equal(paymentOptionLabel({ id: 8 }), 'Payment #8');
});

test('lines are editable on a draft only, and plain entries have no totals to recompute', () => {
  assert.equal(canEditMoveLines({ state: tag('Draft') }), true);
  assert.equal(canEditMoveLines({ state: tag('Posted') }), false);
  assert.equal(canRecomputeInvoiceTotals('bill'), true);
  assert.equal(canRecomputeInvoiceTotals('entry'), false);
});

test('reconcile is offered only for open posted invoices and bills', () => {
  const open = { state: tag('Posted'), amountResidual: 50 };
  assert.equal(canReconcilePayment(open, 'invoice'), true);
  assert.equal(canReconcilePayment(open, 'bill'), true);
  assert.equal(canReconcilePayment(open, 'entry'), false);
  assert.equal(canReconcilePayment({ ...open, amountResidual: 0 }, 'invoice'), false);
  assert.equal(canReconcilePayment({ state: tag('Draft'), amountResidual: 50 }, 'invoice'), false);
});

test('reconcilable payment moves are posted entries of the same company, partner, and currency with a balance', () => {
  const invoice = { id: 1, companyId: 7, partnerId: 3, currencyId: 2, state: tag('Posted'), moveType: tag('OutInvoice') };
  const entry = (over: Record<string, unknown>) => ({ id: 2, companyId: 7, partnerId: 3, currencyId: 2, state: tag('Posted'), moveType: tag('Entry'), amountResidual: 20, ...over });
  const ids = (rows: Record<string, unknown>[]) => reconcilablePaymentMoves(rows, invoice).map((r) => r.id);
  assert.deepEqual(ids([entry({})]), [2]);
  assert.deepEqual(ids([entry({ state: tag('Draft') })]), []);
  assert.deepEqual(ids([entry({ companyId: 8 })]), []);
  assert.deepEqual(ids([entry({ partnerId: 4 })]), []);
  assert.deepEqual(ids([entry({ partnerId: null })]), []);
  assert.deepEqual(ids([entry({ currencyId: 9 })]), []);
  assert.deepEqual(ids([entry({ amountResidual: 0 })]), []);
  assert.deepEqual(ids([entry({ moveType: tag('OutInvoice') })]), []);
  assert.deepEqual(ids([entry({ id: 1 })]), []);
});


test('linked payments use exact document relations and company scope without inferring links from Paid', () => {
  const invoice = { id: '9007199254740993', companyId: 7n, moveType: 'OutInvoice' };
  const payments = [
    { id: 1, companyId: 7n, reconciledInvoiceIds: [9007199254740993n] },
    { id: 2, companyId: 8n, reconciledInvoiceIds: [9007199254740993n] },
    { id: 3, companyId: 7n, reconciledBillIds: [9007199254740993n] },
    { id: 4, state: 'Paid', reconciledInvoiceIds: [9007199254740993n] },
    { id: 5, companyId: 7n, state: 'Paid' },
    { id: 6, company_id: '7', reconciled_invoice_ids: ['9007199254740993'] },
  ];
  assert.deepEqual(linkedPaymentsForInvoice(payments, invoice).map((row) => row.id), [1, 6]);
  assert.deepEqual(linkedPaymentsForInvoice(payments, { ...invoice, moveType: 'InInvoice' }).map((row) => row.id), [3]);
  assert.deepEqual(linkedPaymentsForInvoice(payments, { ...invoice, companyId: undefined }), []);
});

test('malformed invoice states never authorize changes or payment', () => {
  assert.ok(canCancelMove({ state: { draft: [] } }));
  for (const state of [{ Draft: [1] }, { tag: 'Draft', Posted: [] }, { tag: 'Posted', metadata: 1 }, 'Unknown']) {
    assert.equal(canCancelMove({ state }), false);
    assert.equal(canEditMoveLines({ state }), false);
    assert.equal(canRegisterPayment({ state, amountResidual: 1 }, 'invoice'), false);
  }
});

test('eligible payment journals filter by active bank/cash/check, company, and currency, preferring bank first', () => {
  const move = { companyId: 1n, currencyId: 7n };
  const journals = [
    { id: 1, code: 'SAL1', name: 'Sales', type: tag('Sale'), companyId: 1n, active: true },
    { id: 2, code: 'CSH1', name: 'Petty Cash', type: tag('Cash'), companyId: 1n, currencyId: 7n, active: true },
    { id: 3, code: 'BNK1', name: 'Main Bank', type: tag('Bank'), companyId: 1n, active: true },
    { id: 4, code: 'BNK2', name: 'Other Company Bank', type: tag('Bank'), companyId: 2n, active: true },
    { id: 5, code: 'BNK3', name: 'Wrong Currency Bank', type: tag('Bank'), companyId: 1n, currencyId: 8n, active: true },
    { id: 6, code: 'BNK4', name: 'Inactive Bank', type: tag('Bank'), companyId: 1n, active: false },
    { id: 7, code: 'CHK1', name: 'Checks', type: tag('Check'), companyId: 1n, active: true },
  ];
  const eligible = eligiblePaymentJournalsForMove(journals, move);
  assert.deepEqual(eligible.map((j) => j.id), [3, 2, 7]);
  assert.equal(paymentJournalOptionLabel(eligible[0]!), 'BNK1 — Main Bank');
});

test('buildNewInvoicePaymentParams validates inputs and builds inbound customer or outbound supplier payments', () => {
  const move = { id: 10n, companyId: 2n, partnerId: 50n, currencyId: 7n, amountResidual: 320 };
  const okInvoice = buildNewInvoicePaymentParams(move, false, {
    journalId: '11',
    amount: '320',
    date: '2026-10-20',
    ref: 'INV/001',
    memo: 'Wire',
    idempotencyKey: 'invoice-payment:10:test-1',
  });
  assert.equal(okInvoice.ok, true);
  if (okInvoice.ok) {
    assert.equal(okInvoice.params.companyId, 2n);
    assert.equal(okInvoice.params.partnerId, 50n);
    assert.equal(okInvoice.params.currencyId, 7n);
    assert.equal(okInvoice.params.journalId, 11n);
    assert.equal(okInvoice.params.amount, 320);
    assert.equal(okInvoice.params.paymentType.tag, 'InBound');
    assert.equal(okInvoice.params.partnerType.tag, 'Customer');
    assert.equal(okInvoice.params.ref, 'INV/001');
    assert.equal(okInvoice.params.memo, 'Wire');
    assert.equal(okInvoice.params.idempotencyKey, 'invoice-payment:10:test-1');
  }

  const okBill = buildNewInvoicePaymentParams(move, true, {
    journalId: '12',
    amount: 100.5,
    date: '2026-10-20',
  });
  assert.equal(okBill.ok, true);
  if (okBill.ok) {
    assert.equal(okBill.params.paymentType.tag, 'OutBound');
    assert.equal(okBill.params.partnerType.tag, 'Supplier');
  }

  // Validation failures return clear error messages rather than silently dropping fields.
  assert.equal(buildNewInvoicePaymentParams(move, false, { journalId: '', amount: '100', date: '2026-10-20' }).ok, false);
  assert.equal(buildNewInvoicePaymentParams(move, false, { journalId: '11', amount: '0', date: '2026-10-20' }).ok, false);
  assert.equal(buildNewInvoicePaymentParams(move, false, { journalId: '11', amount: '-5', date: '2026-10-20' }).ok, false);
  assert.equal(buildNewInvoicePaymentParams(move, false, { journalId: '11', amount: '100', date: '2026-02-30' }).ok, false);
  assert.equal(buildNewInvoicePaymentParams({ companyId: 2n, currencyId: 7n }, false, { journalId: '11', amount: '100', date: '2026-10-20' }).ok, false);
});

test('findCreatedPaymentId locates only a unique newly created payment matching submitted attributes', () => {
  const move = { id: 10n, companyId: 2n, partnerId: 50n, currencyId: 7n };
  const built = buildNewInvoicePaymentParams(move, false, {
    journalId: '11',
    amount: '250',
    date: '2026-10-20',
    ref: 'INV/001',
    memo: 'Settled',
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;

  const matchingRow = {
    id: 9007199254740993n,
    companyId: 2n,
    partnerId: 50n,
    currencyId: 7n,
    journalId: 11n,
    paymentType: tag('InBound'),
    partnerType: tag('Customer'),
    amount: 250,
    date: built.params.date,
    ref: 'INV/001',
    memo: 'Settled',
    state: tag('NotPaid'),
  };

  const found = findCreatedPaymentId(new Set(['1']), [{ id: 1n }, matchingRow], built.params);
  assert.deepEqual(found, { ok: true, paymentId: 9007199254740993n, state: 'NotPaid' });

  // Existing payment in beforeIds is ignored.
  const alreadyPresent = findCreatedPaymentId(new Set(['9007199254740993']), [matchingRow], built.params);
  assert.equal(alreadyPresent.ok, false);

  // Ambiguous duplicate rows are rejected rather than guessed.
  const ambiguous = findCreatedPaymentId(new Set(), [matchingRow, { ...matchingRow, id: 9007199254740994n }], built.params);
  assert.equal(ambiguous.ok, false);
});
