import { ticketState } from './pos-order-state';
import { timestampToIso } from '@lumiere/erp-shared/timestamp-values';
import { parseRecordId, parseStrictU64 } from '@lumiere/erp-shared/u64';
import { apiFetch } from '@lumiere/query-hooks/http';
import { buildPosOrdersPath, parsePosOrdersPage } from '@lumiere/query-hooks/hooks/pos-orders-pages';
import type { CreatePosOrderParams, Product } from '@lumiere/stdb/types';
import type { POSCartItem, POSOrder } from '@lumiere/ui/lib/finance-types';
import type { PosTender } from '@lumiere/erp-shared/pos-tenders';
import { posOrderDisplayRow } from './pos-order-rows';
import { unwrapSome } from '@lumiere/erp-shared/form-coercion';
import { verifiedPosting } from './pos-refund';
import { posActorHex } from '@lumiere/query-hooks/hooks/pos-drawer';

export { posActorHex };

type PosReceiptRow = Parameters<typeof posOrderDisplayRow>[0];
type PosActor = { userId?: unknown; user_id?: unknown };

export function posSessionOwner(row: PosActor, identity: string | null | undefined): boolean {
  const actor = posActorHex(identity);
  return actor !== '' && actor === posActorHex(row.userId ?? row.user_id);
}

/** Resolve a product's category ID to its human-readable name for POS filter buttons. */
export function posProductCategoryLabel(
  categId: unknown,
  categoryNameById: ReadonlyMap<string, string>,
  fallback = 'Uncategorized',
): string {
  if (categId == null) return fallback;
  const key = String(categId).trim();
  if (!key) return fallback;
  const resolved = categoryNameById.get(key)?.trim();
  return resolved ? resolved : fallback;
}

/** Hide unsupported products before the cashier takes an external payment.
 * The database still rechecks the price, tax rules and inventory on submit. */
export function canPostPosProduct(product: Pick<Product, 'type' | 'tracking' | 'taxesId' | 'listPrice'>) {
  if (!(Number(product.listPrice) > 0) || !Array.isArray(product.taxesId) || product.taxesId.length > 1)
    return false;
  return (
    product.type === 'service' ||
    (['product', 'storable', 'consumable', 'consu'].includes(product.type) && product.tracking === 'none')
  );
}

function grossAmount(item: POSCartItem, scale: number) {
  const net = item.product.price * item.quantity;
  return Math.round((net * (1 + item.product.taxRate / 100) + Number.EPSILON) * scale) / scale;
}

export function posCheckoutTotals(cart: readonly POSCartItem[], scale: number) {
  const subtotal =
    cart.reduce((total, item) => total + Math.round(item.product.price * item.quantity * scale), 0) / scale;
  const gross = cart.reduce((total, item) => total + grossAmount(item, scale), 0);
  const total = Math.round(gross * scale) / scale;
  return { subtotal, tax: total - subtotal, total };
}

export function posCheckoutParams({
  sessionId,
  checkoutKey,
  tenders,
  cart,
  products,
  scale,
}: {
  sessionId: bigint;
  checkoutKey: string;
  tenders: readonly PosTender[];
  cart: readonly POSCartItem[];
  products: readonly Pick<Product, 'id' | 'uomId' | 'taxesId'>[];
  scale: number;
}): CreatePosOrderParams {
  return {
    sessionId,
    partnerId: undefined,
    lines: cart.map((item) => {
      const row = products.find((product) => String(product.id) === item.product.id);
      const productId = parseStrictU64(row?.id);
      const uomId = parseStrictU64(row?.uomId);
      if (!productId || !uomId) throw new Error(`Missing product or unit of measure for ${item.product.name}`);
      const taxIds = row?.taxesId;
      return {
        productId,
        qty: item.quantity,
        uomId,
        priceUnit: item.product.price,
        discount: 0,
        taxIds: Array.isArray(taxIds) ? taxIds.flatMap((id) => parseStrictU64(id) ?? []) : [],
        taxAmount: grossAmount(item, scale) - item.product.price * item.quantity,
        priceExtra: 0,
        name: item.product.name,
        fullProductName: item.product.name,
        customerNote: undefined,
        attributeValueIds: [],
        isRewardLine: false,
        rewardId: undefined,
        couponId: undefined,
        refundedOrderlineId: undefined,
        loyaltyPoints: undefined,
      };
    }),
    payments: tenders.map(({ methodId, amount }, index) => {
      const paymentMethodId = parseStrictU64(methodId);
      if (!paymentMethodId) throw new Error('Invalid payment method');
      return {
        paymentMethodId,
        amount,
        transactionId: `${checkoutKey}:${index}`,
        cardType: undefined,
        cardholderName: undefined,
        cardNumber: undefined,
        isChange: false,
        isTip: false,
      };
    }),
    toInvoice: false,
  };
}

export type ReceiptInput = {
  sessionId: bigint;
  companyId: bigint;
  identity: string;
  checkoutKey: string;
  amount: number;
  total: number;
  change: number;
  cart: readonly POSCartItem[];
  paymentMethod: POSOrder['paymentMethod'];
  tenders: NonNullable<POSOrder['tenders']>;
  posting?: { originalId?: bigint };
};

export function resolvePosReceipt(rows: readonly PosReceiptRow[], input: ReceiptInput): POSOrder | null {
  const matches = rows.filter(
    (row) =>
      unwrapSome(row.posReference ?? row.pos_reference) === input.checkoutKey &&
      parseStrictU64(row.sessionId ?? row.session_id) === input.sessionId &&
      parseStrictU64(row.companyId ?? row.company_id) === input.companyId &&
      posSessionOwner({ userId: row.userId ?? row.user_id }, input.identity),
  );
  const [order] = matches;
  if (
    !order ||
    matches.length !== 1 ||
    !parseStrictU64(order.id) ||
    ticketState(order.state).id !== 'Paid' ||
    Number(order.amountPaid ?? order.amount_paid) !== input.amount ||
    Number(order.amountTotal ?? order.amount_total) !== input.total ||
    Number(order.amountReturn ?? order.amount_return) !== input.change
  )
    return null;
  const ids = order.statementIds ?? order.statement_ids;
  if (!Array.isArray(ids) || !ids.length || ids.length !== input.tenders.length) return null;
  // A receipt must identify distinct persisted payments, even across mixed JSON ID types.
  const paymentIds = ids.map(parseRecordId);
  if (paymentIds.includes(undefined) || new Set(paymentIds).size !== paymentIds.length) return null;
  if (input.posting && !verifiedPosting(order, input.posting.originalId)) return null;
  const display = posOrderDisplayRow(order);
  const createdAt = timestampToIso(order.dateOrder ?? order.date_order);
  if (!createdAt) return null;
  return {
    id: String(order.id),
    orderNumber: String(display.reference),
    cashier: '',
    items: [...input.cart],
    subtotal: Number(order.amountSubtotal ?? order.amount_subtotal),
    taxTotal: Number(order.amountTax ?? order.amount_tax),
    discountTotal: Number(order.amountDiscount ?? order.amount_discount),
    total: Number(display.amountTotal),
    amountTendered: input.amount,
    change: Number(order.amountReturn ?? order.amount_return),
    paymentMethod: input.paymentMethod,
    tenders: input.tenders,
    status: 'paid',
    createdAt,
  };
}

/** A retry must identify its own receipt even if another register sold the same amount. */
export async function readPosReceipt(input: ReceiptInput, recovering = false): Promise<POSOrder | null> {
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (let attempt = 0; attempt < (recovering ? 20 : 6); attempt += 1) {
    const response = await apiFetch(buildPosOrdersPath({ companyId: input.companyId, cursor, limit: 50 }));
    if (!response.ok) throw new Error('Could not read the register orders.');
    const { rows, nextCursor } = parsePosOrdersPage(await response.json());
    const receipt = resolvePosReceipt(rows, input);
    if (receipt) return receipt;
    if (rows.some((row) => unwrapSome(row.posReference ?? row.pos_reference) === input.checkoutKey)) {
      throw new Error('The saved order differs from this checkout. Review the session orders.');
    }
    if (recovering) {
      if (!nextCursor || cursors.has(nextCursor)) break;
      cursors.add(nextCursor);
      cursor = nextCursor;
    } else {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  return null;
}
