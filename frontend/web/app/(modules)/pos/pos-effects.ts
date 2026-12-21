import { accountMoveState } from '@lumiere/erp-shared/state-registry';
import { ticketState } from './pos-order-state';
import { unwrapSome } from '@lumiere/erp-shared/form-coercion';
import { getRowField, type RowValueMap } from '@lumiere/erp-shared/row-values';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { normalizedTag } from '@lumiere/erp-workflows';

type Scope = { organizationId: bigint; companyId: bigint };
type ReceiptKind = 'sale' | 'refund' | 'legacy' | 'unknown' | 'inactive';
type Effect = 'missing' | 'unknown' | 'mismatch' | 'notRequired' | 'incomplete';
type Link = bigint | null | undefined;

export interface PosReceipt {
  order: RowValueMap;
  id: bigint;
  kind: ReceiptKind;
  originalId?: bigint;
  moveId: Link;
  pickingId: Link;
  stockRequired?: boolean;
  toInvoice?: boolean;
}

export interface PosEffects {
  receipt: PosReceipt;
  posting: Effect | 'posted';
  stock: Effect | 'delivered' | 'restocked' | 'noLink';
  invoice: 'unresolved' | 'issued' | 'notRequested' | 'unknown';
  review: boolean;
  refundEligible: boolean;
}

function inScope(row: RowValueMap, scope: Scope) {
  return (
    parseStrictU64(getRowField(row, 'organizationId')) === scope.organizationId &&
    parseStrictU64(getRowField(row, 'companyId')) === scope.companyId
  );
}

// Hot rows may carry SATS options. A null link is different from an omitted or malformed field.
export function absent(value: unknown) {
  return (
    value === null ||
    (typeof value === 'object' &&
      value != null &&
      'none' in value &&
      Object.keys(value).length === 1 &&
      Array.isArray(value.none) &&
      !value.none.length)
  );
}

function link(value: unknown): Link {
  return absent(value) ? null : parseStrictU64(value) || undefined;
}

function metadata(value: unknown): RowValueMap | undefined {
  const raw = unwrapSome(value);
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as RowValueMap;
  } catch {
    // Unknown versions and invalid historical data must never enable a refund.
  }
}

function receipt(order: RowValueMap, id: bigint): PosReceipt {
  const state = ticketState(order.state);
  const info = metadata(order.metadata);
  const invoice = getRowField(order, 'toInvoice');
  const base = {
    order,
    id,
    moveId: link(getRowField(order, 'accountMove')),
    pickingId: link(getRowField(order, 'pickingId')),
    toInvoice: state.id === 'Invoiced' ? true : typeof invoice === 'boolean' ? invoice : undefined,
  };
  if (state.group === 'inactive') return { ...base, kind: 'inactive' };
  if (state.group === 'recorded') {
    if (absent(order.metadata) || (info && info.posEffects == null)) return { ...base, kind: 'legacy' };
    if (info?.posEffects === 1) {
      if (
        info.kind === 'sale' &&
        info.originalOrderId == null &&
        (info.stock === 'delivered' || info.stock === 'not_required')
      ) {
        return { ...base, kind: 'sale', stockRequired: info.stock === 'delivered' };
      }
      const originalId = parseStrictU64(info.originalOrderId);
      if (
        info.kind === 'refund' &&
        originalId &&
        originalId !== id &&
        (info.stock === 'restocked' || info.stock === 'not_required')
      ) {
        return { ...base, kind: 'refund', originalId, stockRequired: info.stock === 'restocked' };
      }
    }
  }
  return { ...base, kind: 'unknown' };
}

/** Keep newer refunds in other sessions for the original receipt's return preview. */
export function sessionReceipts(rows: readonly RowValueMap[], scope: Scope, sessionId?: bigint) {
  const recent: RowValueMap[] = [];
  const receipts: PosReceipt[] = [];
  for (const order of rows) {
    if (!inScope(order, scope)) continue;
    recent.push(order);
    const id = parseStrictU64(order.id);
    if (id && sessionId && parseStrictU64(getRowField(order, 'sessionId')) === sessionId) {
      receipts.push(receipt(order, id));
    }
  }
  return { recent, receipts };
}

// Only unique, scoped records can substantiate a link. Do not match by display name or amount.
function indexReadback(rows: readonly RowValueMap[], scope: Scope) {
  const index = new Map<bigint, RowValueMap | undefined>();
  for (const row of rows) {
    const id = parseStrictU64(row.id);
    if (id && inScope(row, scope)) index.set(id, index.has(id) ? undefined : row);
  }
  return index;
}

function checkPosting(r: PosReceipt, move?: RowValueMap): PosEffects['posting'] {
  if (r.moveId === undefined) return 'unknown';
  if (r.kind === 'inactive') return r.moveId === null ? 'notRequired' : 'mismatch';
  if (r.moveId === null) return 'missing';
  if (!move || r.kind === 'unknown') return 'unknown';
  const reference = unwrapSome(move.ref ?? move.ref_);
  const type = normalizedTag(getRowField(move, 'moveType'));
  const state = accountMoveState.decode(move.state);
  // The account-moves list does not project ref_. Integrated records carry
  // an exact reverse link in the posted journal metadata instead.
  if (!type || state.kind === 'unknown' || (!reference && r.kind === 'legacy')) return 'unknown';
  if (reference != null && reference !== `POS/${r.id}`) return 'mismatch';
  if (r.kind !== 'legacy') {
    const journal = parseStrictU64(getRowField(move, 'journalId'));
    const source = parseStrictU64(getRowField(r.order, 'saleJournal'));
    if (!journal || !source) return 'unknown';
    if (type !== 'entry' || journal !== source) return 'mismatch';
    const info = metadata(move.metadata);
    const orderId = parseStrictU64(info?.pos_order_id);
    if (!info || !orderId) return 'unknown';
    if (orderId !== r.id) return 'mismatch';
    if (r.kind === 'refund') {
      const reversal = parseStrictU64(info.reverses_pos_order_id);
      if (!reversal) return 'unknown';
      if (reversal !== r.originalId) return 'mismatch';
    } else if (info.reverses_pos_order_id != null) return 'mismatch';
  } else if (type !== 'entry' && type !== 'outinvoice') return 'mismatch';
  return state.id === 'Posted' ? 'posted' : 'incomplete';
}

function checkStock(r: PosReceipt, picking?: RowValueMap): PosEffects['stock'] {
  if (r.kind === 'inactive' || r.stockRequired === false) {
    if (r.pickingId === undefined) return 'unknown';
    return r.pickingId === null ? 'notRequired' : 'mismatch';
  }
  if (r.pickingId === null) return r.stockRequired ? 'missing' : 'noLink';
  if (!picking || r.kind === 'unknown') return 'unknown';
  const origin = unwrapSome(picking.origin);
  const state = normalizedTag(picking.state);
  const isReturn = getRowField(picking, 'isReturn');
  if (!origin || !state || typeof isReturn !== 'boolean') return 'unknown';
  if (origin !== `POS/${r.id}` || (r.kind !== 'legacy' && isReturn !== (r.kind === 'refund')))
    return 'mismatch';
  if (r.kind !== 'legacy') {
    const source = parseStrictU64(metadata(picking.metadata)?.pos_order_id);
    if (!source) return 'unknown';
    if (source !== r.id) return 'mismatch';
  }
  if (state !== 'done') return 'incomplete';
  return isReturn ? 'restocked' : 'delivered';
}

/** A posted journal entry alone never satisfies a request for a customer invoice. */
export function posEffectsReport(
  receipts: readonly PosReceipt[],
  scope: Scope,
  moves: readonly RowValueMap[],
  pickings: readonly RowValueMap[],
): PosEffects[] {
  const accounting = indexReadback(moves, scope);
  const transfers = indexReadback(pickings, scope);
  return receipts.map((r) => {
    const move = r.moveId ? accounting.get(r.moveId) : undefined;
    const posting = checkPosting(r, move);
    const stock = checkStock(r, r.pickingId ? transfers.get(r.pickingId) : undefined);
    const issued =
      posting === 'posted' && move && normalizedTag(getRowField(move, 'moveType')) === 'outinvoice';
    const invoice = issued
      ? 'issued'
      : r.kind === 'inactive' || r.toInvoice === false
        ? 'notRequested'
        : r.toInvoice
          ? 'unresolved'
          : 'unknown';
    return {
      receipt: r,
      posting,
      stock,
      invoice,
      review:
        !['posted', 'notRequired'].includes(posting) ||
        !['delivered', 'restocked', 'notRequired'].includes(stock) ||
        invoice === 'unresolved' ||
        invoice === 'unknown',
      refundEligible:
        r.kind === 'sale' &&
        !!r.moveId &&
        r.toInvoice === false &&
        ticketState(r.order.state).id === 'Paid' &&
        posting !== 'mismatch' &&
        posting !== 'incomplete' &&
        (r.stockRequired ? !!r.pickingId : r.pickingId === null) &&
        stock !== 'mismatch' &&
        stock !== 'incomplete',
    };
  });
}

export type DrawerMethod = { methodId: bigint; net: number };

type DrawerSummary =
  | { status: 'legacy' | 'unknown' }
  | { status: 'open'; expected: number }
  | { status: 'closed'; expected: number; variance: number; methods: DrawerMethod[] };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Before drawerVersion 1 the entry total could include non-cash payments. */
export function drawerSummary(session: RowValueMap): DrawerSummary {
  const details = metadata(session.metadata);
  if (absent(session.metadata) || (details && details.drawerVersion == null)) return { status: 'legacy' };
  const unknown = { status: 'unknown' } as const;
  const opening = getRowField(session, 'cashRegisterBalanceStart');
  const net = getRowField(session, 'cashRegisterTotalEntryEncoding');
  if (details?.drawerVersion !== 1 || !finite(opening) || opening < 0 || !finite(net)) return unknown;
  const expected = opening + net;
  if (!finite(expected)) return unknown;
  const state = normalizedTag(session.state);
  if (state === 'opened' || state === 'closingcontrol') return { status: 'open', expected };
  const counted = getRowField(session, 'cashRegisterBalanceEndReal');
  if (
    state !== 'closed' ||
    !finite(counted) ||
    counted < 0 ||
    !finite(details.expectedBalance) ||
    !finite(details.variance) ||
    !Array.isArray(details.methods)
  )
    return unknown;
  // Allow floating-point addition noise. Keep the saved, currency-rounded close values.
  const noise = Number.EPSILON * 4 * Math.max(1, Math.abs(opening), Math.abs(net), Math.abs(counted));
  if (
    Math.abs(expected - details.expectedBalance) > noise ||
    Math.abs(counted - expected - details.variance) > noise
  )
    return unknown;
  if (net !== 0 && !details.methods.length) return unknown;
  const methods: DrawerMethod[] = [];
  const seen = new Set<bigint>();
  for (const row of details.methods) {
    const methodId = parseStrictU64(row?.methodId);
    if (!methodId || seen.has(methodId) || !finite(row?.net)) return unknown;
    methods.push({ methodId, net: row.net });
    seen.add(methodId);
  }
  return { status: 'closed', expected: details.expectedBalance, variance: details.variance, methods };
}
