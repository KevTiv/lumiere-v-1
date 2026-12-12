import { variantTag } from '@lumiere/erp-workflows';
import { timestampToIso } from '@lumiere/erp-shared/timestamp-values';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { apiFetch, fetchQueryList } from '@lumiere/query-hooks/http';
import { buildPosOrdersPath, parsePosOrdersPage } from '@lumiere/query-hooks/hooks/pos-orders-pages';
import type { CreatePosOrderParams, Product } from '@lumiere/stdb/types';
import type { POSCartItem, POSOrder } from '@lumiere/ui/lib/finance-types';
import { posOrderDisplayRow } from './pos-order-rows';

type PosReceiptRow = Parameters<typeof posOrderDisplayRow>[0];
type PosActor = { userId?: unknown; user_id?: unknown };

export function posActorHex(value: unknown): string {
  if (typeof value === 'string') return value.replace(/^0x/i, '').toLowerCase();
  if (value && typeof value === 'object') {
    const row = value as { __identity__?: unknown; hex?: unknown; Hex?: unknown; };
    return posActorHex(row.__identity__ ?? row.hex ?? row.Hex);
  }
  return '';
}

export function posSessionOwner(row: PosActor, identity: string | null | undefined): boolean {
  const actor = posActorHex(identity);
  return actor !== '' && actor === posActorHex(row.userId ?? row.user_id);
}

function grossAmount(item: POSCartItem, scale: number) {
  const net = item.product.price * item.quantity;
  return Math.round((net * (1 + item.product.taxRate / 100) + Number.EPSILON) * scale) / scale;
}

export function posCheckoutTotals(cart: readonly POSCartItem[], scale: number) {
  const subtotal = cart.reduce((total, item) => total + item.product.price * item.quantity, 0);
  const gross = cart.reduce((total, item) => total + grossAmount(item, scale), 0);
  const total = Math.round(gross * scale) / scale;
  return { subtotal, tax: total - subtotal, total };
}

export function posCheckoutParams({
  sessionId,
  methodId,
  amount,
  cart,
  products,
  scale,
}: {
  sessionId: bigint;
  methodId: bigint;
  amount: number;
  cart: readonly POSCartItem[];
  products: readonly Pick<Product, "id" | "uomId" | "taxesId">[];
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
    payments: [{
      paymentMethodId: methodId,
      amount,
      transactionId: undefined,
      cardType: undefined,
      cardholderName: undefined,
      cardNumber: undefined,
      isChange: false,
      isTip: false,
    }],
    toInvoice: false,
  };
}

export async function readPosSessionOrderIds(sessionId: bigint): Promise<Set<string> | null> {
  const rows = await fetchQueryList('/api/query/pos-sessions', 'Failed to read POS sessions');
  const session = rows.find((row) => parseStrictU64(row.id) === sessionId);
  const ids = session?.orderIds;
  return Array.isArray(ids) ? new Set(ids.map(String)) : null;
}

type ReceiptInput = {
  sessionId: bigint;
  companyId: bigint;
  identity: string;
  before: Set<string>;
  amount: number;
  total: number;
  cart: readonly POSCartItem[];
  cash: boolean;
};

export function resolvePosReceipt(
  rows: readonly PosReceiptRow[],
  added: ReadonlySet<string>,
  input: Omit<ReceiptInput, 'before'>,
): POSOrder | null {
  const order = rows.find((row) =>
    added.has(String(row.id)) &&
    parseStrictU64(row.sessionId ?? row.session_id) === input.sessionId &&
    parseStrictU64(row.companyId ?? row.company_id) === input.companyId &&
    posSessionOwner({ userId: row.userId ?? row.user_id }, input.identity) &&
    variantTag(row.state).toLowerCase() === 'paid' &&
    Math.abs(Number(row.amountPaid ?? row.amount_paid) - input.amount) < 0.0001 &&
    Math.abs(Number(row.amountTotal ?? row.amount_total) - input.total) < 0.0001,
  );
  if (!order || added.size !== 1) return null;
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
    paymentMethod: input.cash ? 'cash' : 'card',
    status: 'paid',
    createdAt,
  };
}

export async function readPosReceipt(input: ReceiptInput): Promise<POSOrder | null> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const ids = await readPosSessionOrderIds(input.sessionId);
    if (!ids) return null;
    const added = new Set([...ids].filter((id) => !input.before.has(id)));
    if (added.size > 1) return null;
    if (added.size === 1) {
      const response = await apiFetch(buildPosOrdersPath({ companyId: input.companyId, limit: 50 }));
      if (!response.ok) return null;
      const receipt = resolvePosReceipt(parsePosOrdersPage(await response.json()).rows, added, input);
      if (receipt) return receipt;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return null;
}
