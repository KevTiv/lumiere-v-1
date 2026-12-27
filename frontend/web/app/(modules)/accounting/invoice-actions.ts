import { toCreatePaymentParamsFromManualForm } from '@lumiere/erp-shared/accounting-create-params';
import { optionalBigIntU64, unwrapSome } from '@lumiere/erp-shared/form-coercion';
import { accountMoveState } from '@lumiere/erp-shared/state-registry';
import { stbTimestampMicros } from '@lumiere/erp-shared/stb-timestamp';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { isPaymentRegistrable } from '@lumiere/erp-workflows';
import type { CreatePaymentParams } from '@lumiere/stdb/types';
import { invoiceKind } from './invoice-status';

type Row = Record<string, unknown>;

/** Cancellation does not undo posting effects, so an ever-posted move cannot reset. */
export function canResetMove(move: Row): boolean {
  return accountMoveState.id(move.state) === 'Cancelled' && (move.postedBefore ?? move.posted_before) === false;
}

/** Direct cancellation is draft-only. Posted moves require a credit note or reversal. */
export function canCancelMove(move: Row): boolean {
  return accountMoveState.id(move.state) === 'Draft';
}

/** `add_`, `update_` and `delete_account_move_line` accept only lines of a draft move. */
export function canEditMoveLines(move: Row): boolean {
  return accountMoveState.id(move.state) === 'Draft';
}

/** `compute_invoice_totals` rejects plain journal entries; invoices, bills and their refunds can recompute. */
export function canRecomputeInvoiceTotals(kind: string): boolean {
  return kind !== 'entry';
}

/** A posted customer invoice or vendor bill that still has an open balance can take a payment. */
export function canRegisterPayment(move: Row, kind: string): boolean {
  return (
    accountMoveState.id(move.state) === 'Posted' &&
    Number(move.amountResidual ?? move.amount_residual ?? 0) > 0 &&
    (kind === 'invoice' || kind === 'bill')
  );
}

function companyOf(row: Row): string {
  const value = row.companyId ?? row.company_id;
  return value == null ? '' : String(value);
}

function partnerOf(row: Row): string {
  const value = row.commercialPartnerId ?? row.commercial_partner_id ?? row.partnerId ?? row.partner_id;
  return value == null ? '' : String(value);
}

function currencyOf(row: Row): string {
  const value = row.currencyId ?? row.currency_id;
  return value == null ? '' : String(value);
}

export interface PaymentOptionLabelContext {
  partnerLabelMap?: ReadonlyMap<string, string>;
  currencyLabelMap?: ReadonlyMap<string, string>;
}

/**
 * Posted payments (`Paid`) that can be applied to this document. Payments of another company,
 * partner, or currency are excluded because the server rejects cross-company, cross-partner,
 * and cross-currency reconciliation.
 */
export function registrablePayments(payments: readonly Row[], move: Row): Row[] {
  const company = companyOf(move);
  const partner = partnerOf(move);
  const currency = currencyOf(move);
  return payments.filter((payment) => {
    if (!isPaymentRegistrable(payment)) return false;
    const paymentCompany = companyOf(payment);
    if (company !== '' && paymentCompany !== '' && company !== paymentCompany) return false;
    const paymentPartner = partnerOf(payment);
    if (partner !== '' && paymentPartner !== partner) return false;
    const paymentCurrency = currencyOf(payment);
    if (currency !== '' && paymentCurrency !== '' && currency !== paymentCurrency) return false;
    return true;
  });
}

/**
 * Open posted invoices/bills that can accept a given posted payment: same company, same partner,
 * same currency, and remaining open residual.
 */
export function registrableInvoicesForPayment(moves: readonly Row[], payment: Row): Row[] {
  const company = companyOf(payment);
  const partner = partnerOf(payment);
  const currency = currencyOf(payment);
  return moves.filter((move) => {
    const kind = invoiceKind(move);
    if (!canRegisterPayment(move, kind)) return false;
    const moveCompany = companyOf(move);
    if (company !== '' && moveCompany !== '' && company !== moveCompany) return false;
    const movePartner = partnerOf(move);
    if (partner !== '' && movePartner !== partner) return false;
    const moveCurrency = currencyOf(move);
    if (currency !== '' && moveCurrency !== '' && currency !== moveCurrency) return false;
    return true;
  });
}

function formatPaymentOptionAmount(rawAmount: unknown, currencyCode: string): string {
  if (rawAmount == null || rawAmount === '') return '';
  const num = Number(rawAmount);
  if (!Number.isFinite(num)) return '';
  if (currencyCode && /^[A-Z]{3}$/.test(currencyCode)) {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currencyCode,
      currencyDisplay: 'code',
    }).format(num);
  }
  if (currencyCode) {
    return `${currencyCode} ${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return String(rawAmount);
}

export function paymentOptionLabel(payment: Row, labels?: PaymentOptionLabelContext): string {
  const id = String(payment.id ?? '');
  const ref = String(payment.ref ?? payment.name ?? '').trim() || `Payment #${id}`;
  const partnerId = partnerOf(payment);
  const partnerName = (
    (partnerId ? labels?.partnerLabelMap?.get(partnerId) : undefined)
    ?? String(
      payment.partnerName
        ?? payment.partner_name
        ?? payment.invoicePartnerDisplayName
        ?? payment.invoice_partner_display_name
        ?? '',
    ).trim()
  );
  const currencyId = currencyOf(payment);
  const currencyCode = (
    (currencyId ? labels?.currencyLabelMap?.get(currencyId) : undefined)
    ?? String(payment.currencyCode ?? payment.currency_code ?? '').trim()
  ).toUpperCase();
  const rawAmount = payment.amount ?? payment.amountResidual ?? payment.amount_residual ?? payment.amountTotal ?? payment.amount_total;
  const amountText = formatPaymentOptionAmount(rawAmount, currencyCode);

  const parts = [ref];
  if (partnerName) parts.push(partnerName);
  if (amountText) parts.push(amountText);
  else if (currencyCode) parts.push(currencyCode);
  return parts.join(' · ');
}

/** `reconcile_payment_with_invoice` needs a posted document with an open balance; refunds and entries are not targets. */
export function canReconcilePayment(move: Row, kind: string): boolean {
  return canRegisterPayment(move, kind);
}

/**
 * Posted journal entries (payment moves) that can be reconciled against this invoice: same company,
 * same partner, same currency, and not already fully applied. The backend applies
 * min(payment residual, invoice residual); there is no amount argument.
 */
export function reconcilablePaymentMoves(moves: readonly Row[], invoice: Row): Row[] {
  const company = companyOf(invoice);
  const partner = partnerOf(invoice);
  const currency = currencyOf(invoice);
  return moves.filter((candidate) => {
    if (String(candidate.id) === String(invoice.id)) return false;
    if (accountMoveState.id(candidate.state) !== 'Posted') return false;
    if (invoiceKind(candidate) !== 'entry') return false;
    const candidateCompany = companyOf(candidate);
    if (company !== '' && candidateCompany !== '' && company !== candidateCompany) return false;
    const candidatePartner = partnerOf(candidate);
    if (partner !== '' && candidatePartner !== partner) return false;
    const candidateCurrency = currencyOf(candidate);
    if (currency !== '' && candidateCurrency !== '' && currency !== candidateCurrency) return false;
    const residual = candidate.amountResidual ?? candidate.amount_residual;
    return residual == null || Number(residual) > 0;
  });
}

/** Read only exact, same-company payment links; never infer a link from payment status. */
export function linkedPaymentsForInvoice<T extends Row>(payments: readonly T[], move: Row): T[] {
  const company = companyOf(move);
  const kind = invoiceKind(move);
  if (!company || (kind !== 'invoice' && kind !== 'bill') || move.id == null) return [];
  return payments.filter((payment) => {
    if (companyOf(payment) !== company) return false;
    const ids = kind === 'bill'
      ? payment.reconciledBillIds ?? payment.reconciled_bill_ids
      : payment.reconciledInvoiceIds ?? payment.reconciled_invoice_ids;
    return Array.isArray(ids) && ids.some((id) => String(id) === String(move.id));
  });
}

function variantTag(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && !Array.isArray(value) && 'tag' in value) {
    return String((value as { tag?: unknown }).tag ?? '');
  }
  return String(value);
}

const PAYMENT_JOURNAL_PRIORITY: Record<string, number> = {
  bank: 0,
  cash: 1,
  check: 2,
};

/**
 * Active Bank/Cash/Check journals belonging to the document's company with a compatible currency.
 * Ordered Bank -> Cash -> Check so bank journals serve as the sensible default.
 */
export function eligiblePaymentJournalsForMove<T extends Row>(journals: readonly T[], move: Row): T[] {
  const company = companyOf(move);
  const moveCurrency = currencyOf(move);
  return journals
    .filter((journal) => {
      if (journal.id == null) return false;
      if (journal.active === false) return false;
      const typeKey = variantTag(journal.type ?? journal.type_).trim().toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(PAYMENT_JOURNAL_PRIORITY, typeKey)) return false;
      const journalCompany = companyOf(journal);
      if (company !== '' && journalCompany !== '' && company !== journalCompany) return false;
      const journalCurrency = currencyOf(journal);
      if (moveCurrency !== '' && journalCurrency !== '' && journalCurrency !== moveCurrency) return false;
      return true;
    })
    .sort((a, b) => {
      const pa = PAYMENT_JOURNAL_PRIORITY[variantTag(a.type ?? a.type_).trim().toLowerCase()] ?? 9;
      const pb = PAYMENT_JOURNAL_PRIORITY[variantTag(b.type ?? b.type_).trim().toLowerCase()] ?? 9;
      return pa - pb;
    });
}

export function paymentJournalOptionLabel(journal: Row): string {
  const code = String(journal.code ?? '').trim();
  const name = String(journal.name ?? '').trim();
  if (code && name) return `${code} — ${name}`;
  return name || code || `Journal #${String(journal.id ?? '')}`;
}

export interface NewInvoicePaymentInput {
  journalId: string;
  amount: string | number;
  date: string;
  ref?: string;
  memo?: string;
  idempotencyKey?: string;
}

export type NewInvoicePaymentBuildResult =
  | { ok: true; params: CreatePaymentParams }
  | { ok: false; error: string };

function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Validate and build `CreatePaymentParams` for recording a new payment directly from an invoice
 * or vendor bill. Never silently drops invalid fields; returns a descriptive error instead.
 */
export function buildNewInvoicePaymentParams(
  move: Row,
  isBill: boolean,
  input: NewInvoicePaymentInput,
): NewInvoicePaymentBuildResult {
  const companyId = optionalBigIntU64(move.companyId ?? move.company_id);
  if (!companyId || companyId <= 0n) {
    return { ok: false, error: 'Document company is unavailable. Reload and try again.' };
  }
  const partnerId = optionalBigIntU64(
    move.commercialPartnerId ?? move.commercial_partner_id ?? move.partnerId ?? move.partner_id,
  );
  if (!partnerId || partnerId <= 0n) {
    return { ok: false, error: 'Document has no customer or vendor assigned.' };
  }
  const currencyId = optionalBigIntU64(move.currencyId ?? move.currency_id);
  if (!currencyId || currencyId <= 0n) {
    return { ok: false, error: 'Document currency is unavailable.' };
  }
  const journalId = optionalBigIntU64(input.journalId);
  if (!journalId || journalId <= 0n) {
    return { ok: false, error: 'Select a bank or cash payment journal.' };
  }
  const amount = typeof input.amount === 'number' ? input.amount : Number(String(input.amount).trim());
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Enter a payment amount greater than zero.' };
  }
  const dateText = String(input.date ?? '').trim();
  if (!isValidIsoCalendarDate(dateText)) {
    return { ok: false, error: 'Enter a valid payment date.' };
  }
  let params: CreatePaymentParams | null;
  try {
    params = toCreatePaymentParamsFromManualForm(
      {
        journalId: journalId.toString(),
        partnerId: partnerId.toString(),
        currencyId: currencyId.toString(),
        date: dateText,
        amount,
        paymentType: isBill ? 'OutBound' : 'InBound',
        partnerType: isBill ? 'Supplier' : 'Customer',
        ref: input.ref ?? '',
        memo: input.memo ?? '',
      },
      companyId,
    );
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : 'Invalid payment fields.' };
  }
  if (!params) {
    return { ok: false, error: 'Complete all required payment fields before submitting.' };
  }
  return {
    ok: true,
    params: input.idempotencyKey ? { ...params, idempotencyKey: input.idempotencyKey } : params,
  };
}

export type CreatedPaymentLookupResult =
  | { ok: true; paymentId: bigint; state: string }
  | { ok: false; error: string };

/**
 * Identify the exact newly created `account_payment` row after `create_payment` returns.
 * Requires a unique new row matching all submitted attributes; never guesses an ambiguous record.
 */
export function findCreatedPaymentId(
  beforeIds: ReadonlySet<string>,
  afterRows: readonly Row[],
  params: CreatePaymentParams,
): CreatedPaymentLookupResult {
  const expectedDateMicros = stbTimestampMicros(params.date);
  const expectedRef = (params.ref ?? '').trim();
  const expectedMemo = (params.memo ?? '').trim();

  const matches = afterRows.filter((row) => {
    const id = parseStrictU64(row.id);
    if (id == null || beforeIds.has(String(id))) return false;
    if (parseStrictU64(row.companyId ?? row.company_id) !== params.companyId) return false;
    if (parseStrictU64(row.partnerId ?? row.partner_id) !== params.partnerId) return false;
    if (parseStrictU64(row.currencyId ?? row.currency_id) !== params.currencyId) return false;
    if (parseStrictU64(row.journalId ?? row.journal_id) !== params.journalId) return false;
    if (variantTag(row.paymentType ?? row.payment_type).toLowerCase() !== params.paymentType.tag.toLowerCase()) return false;
    if (variantTag(row.partnerType ?? row.partner_type).toLowerCase() !== params.partnerType.tag.toLowerCase()) return false;
    if (Math.abs(Number(row.amount ?? Number.NaN) - params.amount) > 1e-6) return false;
    if (expectedDateMicros != null && stbTimestampMicros(row.date) !== expectedDateMicros) return false;
    const rowRef = String(unwrapSome(row.ref ?? row.ref_) ?? '').trim();
    const rowMemo = String(unwrapSome(row.memo) ?? '').trim();
    if (rowRef !== expectedRef || rowMemo !== expectedMemo) return false;
    return true;
  });

  if (matches.length === 1) {
    const row = matches[0]!;
    const paymentId = parseStrictU64(row.id);
    if (paymentId != null) {
      return {
        ok: true,
        paymentId,
        state: variantTag(row.state),
      };
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: 'Multiple matching payments were found after saving. Open Payments to post and link the intended payment.',
    };
  }
  return {
    ok: false,
    error: 'The new payment could not be verified immediately. Open Payments to check its status before trying again.',
  };
}
