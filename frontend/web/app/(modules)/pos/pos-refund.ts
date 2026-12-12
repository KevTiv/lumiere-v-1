import { z } from 'zod';
import { getRowField, type RowValueMap } from '@lumiere/erp-shared/row-values';
import { unwrapSome } from '@lumiere/erp-shared/form-coercion';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { normalizedTag } from '@lumiere/erp-workflows';
import { timestampToIso } from '@lumiere/erp-shared/timestamp-values';
import type { CreatePosOrderParams } from '@lumiere/stdb/types';
import { absent } from './pos-effects';

type Scope = { organizationId: bigint; companyId: bigint; configId: bigint };
const id = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => !!parseStrictU64(value));
const units = z.number().int().safe();
const snapshot = z.object({
  posEffects: z.literal(1),
  kind: z.enum(['sale', 'refund']),
  currencyId: id,
  decimals: units.min(0).max(6),
  originalOrderId: id.nullable(),
  stock: z.enum(['not_required', 'delivered', 'restocked']),
  items: z
    .array(
      z.object({
        id,
        productId: id,
        uomId: id,
        taxIds: z.array(id),
        priceUnit: z.number().finite().nonnegative(),
        quantity: units,
        grossMinor: units,
        taxMinor: units,
        originalLineId: id.nullable(),
      }),
    )
    .min(1),
  payments: z.array(z.object({ methodId: id, netMinor: units })).min(1),
});
type Snapshot = z.infer<typeof snapshot>;

function readDetails(row: RowValueMap): Snapshot | null {
  const value = unwrapSome(row.metadata);
  try {
    const parsed = snapshot.safeParse(typeof value === 'string' ? JSON.parse(value) : value);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function orderId(row: RowValueMap, field: string) {
  return parseStrictU64(unwrapSome(getRowField(row, field)));
}

function inScope(row: RowValueMap, scope: Scope) {
  return (
    orderId(row, 'organizationId') === scope.organizationId &&
    orderId(row, 'companyId') === scope.companyId &&
    orderId(row, 'configId') === scope.configId
  );
}

function balances(row: RowValueMap, data: Snapshot) {
  const gross = data.items.reduce((sum, item) => sum + item.grossMinor, 0);
  const net = data.payments.reduce((sum, payment) => sum + payment.netMinor, 0);
  const sign = data.kind === 'sale' ? 1 : -1;
  return (
    Number.isSafeInteger(gross) &&
    gross === net &&
    gross / 10 ** data.decimals === Number(getRowField(row, 'amountTotal')) &&
    data.items.every(
      (item) =>
        item.quantity * sign > 0 &&
        item.grossMinor * sign > 0 &&
        item.taxMinor * sign >= 0 &&
        Math.abs(item.taxMinor) <= Math.abs(item.grossMinor) &&
        (item.originalLineId === null) === (sign === 1),
    ) &&
    data.payments.every((p) => p.netMinor * sign >= 0) &&
    new Set(data.items.map((item) => item.id)).size === data.items.length &&
    new Set(data.payments.map((method) => method.methodId)).size === data.payments.length
  );
}

function validPosting(row: RowValueMap, data: Snapshot, originalId?: bigint) {
  if (
    !orderId(row, 'accountMove') ||
    getRowField(row, 'toInvoice') !== false ||
    data.kind !== (originalId ? 'refund' : 'sale') ||
    data.originalOrderId !== (originalId?.toString() ?? null) ||
    !balances(row, data)
  )
    return false;
  return data.stock === 'not_required'
    ? absent(getRowField(row, 'pickingId'))
    : data.stock === (originalId ? 'restocked' : 'delivered') && !!orderId(row, 'pickingId');
}

export function verifiedPosting(row: RowValueMap, originalId?: bigint) {
  const data = readDetails(row);
  return !!data && validPosting(row, data, originalId);
}

// Mirror the reducer's cumulative rounding. The last unit clears the original residual.
function share(amount: number, sold: number, returned: number, quantity: number) {
  const rounded = (count: number) => (BigInt(amount) * BigInt(count) + BigInt(sold) / 2n) / BigInt(sold);
  return Number(rounded(returned + quantity) - rounded(returned));
}

/** The orders feed is newest first. Only the complete prefix up to the original receipt is relevant. */
export function refundSource(order: RowValueMap, recent: readonly RowValueMap[], scope: Scope, now: number) {
  const original = readDetails(order);
  const saleId = orderId(order, 'id');
  const index = recent.findIndex((row) => orderId(row, 'id') === saleId && inScope(row, scope));
  const until = Date.parse(timestampToIso(unwrapSome(getRowField(order, 'coldEligibleAt'))));
  if (
    !saleId ||
    index < 0 ||
    !Number.isFinite(until) ||
    now >= until ||
    !inScope(order, scope) ||
    normalizedTag(order.state) !== 'paid' ||
    !original ||
    !validPosting(order, original)
  )
    return null;
  const items = original.items.map((item) => ({ ...item, returned: 0 }));
  const payments = original.payments.map(({ methodId, netMinor }) => ({ methodId, available: netMinor }));
  for (let i = index - 1; i >= 0; i--) {
    const row = recent[i]!;
    if (!inScope(row, scope) || Number(getRowField(row, 'amountTotal')) >= 0) continue;
    const refund = readDetails(row);
    if (!refund || refund.kind !== 'refund') return null;
    if (refund.originalOrderId !== String(saleId)) continue;
    if (
      refund.currencyId !== original.currencyId ||
      refund.decimals !== original.decimals ||
      normalizedTag(row.state) !== 'paid' ||
      !validPosting(row, refund, saleId)
    )
      return null;
    for (const line of refund.items) {
      const item = items.find((source) => source.id === line.originalLineId);
      if (
        !item ||
        line.quantity >= 0 ||
        item.returned - line.quantity > item.quantity ||
        line.productId !== item.productId ||
        line.uomId !== item.uomId ||
        line.priceUnit !== item.priceUnit ||
        line.taxIds.join(',') !== item.taxIds.join(',') ||
        -line.grossMinor !== share(item.grossMinor, item.quantity, item.returned, -line.quantity) ||
        -line.taxMinor !== share(item.taxMinor, item.quantity, item.returned, -line.quantity)
      )
        return null;
      item.returned -= line.quantity;
    }
    for (const payment of refund.payments) {
      const source = payments.find((method) => method.methodId === payment.methodId);
      if (!source || payment.netMinor >= 0 || -payment.netMinor > source.available) return null;
      source.available += payment.netMinor;
    }
  }
  return {
    saleId,
    items,
    payments,
    stock: original.stock,
    partnerId: orderId(order, 'partnerId'),
    currencyId: original.currencyId,
    decimals: original.decimals,
  };
}

export type RefundSource = NonNullable<ReturnType<typeof refundSource>>;

export function refundDraft(source: RefundSource, quantities: Readonly<Record<string, number>>) {
  const scale = 10 ** source.decimals;
  const lines: CreatePosOrderParams['lines'] = [];
  let due = 0;
  for (const item of source.items) {
    const quantity = quantities[item.id] ?? 0;
    if (!quantity) {
      if (quantity !== 0) return null;
      continue;
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > item.quantity - item.returned) return null;
    const gross = share(item.grossMinor, item.quantity, item.returned, quantity);
    const tax = share(item.taxMinor, item.quantity, item.returned, quantity);
    if (gross <= 0 || tax > gross) return null;
    due += gross;
    lines.push({
      productId: BigInt(item.productId),
      uomId: BigInt(item.uomId),
      qty: -quantity,
      priceUnit: item.priceUnit,
      taxIds: item.taxIds.map(BigInt),
      taxAmount: -tax / scale,
      refundedOrderlineId: BigInt(item.id),
      discount: 0,
      priceExtra: 0,
      attributeValueIds: [],
      name: undefined,
      fullProductName: undefined,
      customerNote: undefined,
      isRewardLine: false,
      rewardId: undefined,
      couponId: undefined,
      loyaltyPoints: undefined,
    });
  }
  if (!due || !Number.isSafeInteger(due)) return null;
  let remainder = due;
  const payouts = source.payments.flatMap(({ methodId, available }) => {
    const applied = Math.min(remainder, available);
    remainder -= applied;
    return applied > 0 ? [{ methodId, amount: applied / scale }] : [];
  });
  if (remainder !== 0) return null;
  return { total: due / scale, payouts, lines, partnerId: source.partnerId };
}

export function refundParams(
  draft: NonNullable<ReturnType<typeof refundDraft>>,
  sessionId: bigint,
  key: string,
): CreatePosOrderParams {
  return {
    sessionId,
    lines: draft.lines,
    partnerId: draft.partnerId,
    toInvoice: false,
    payments: draft.payouts.map(({ methodId, amount }, index) => ({
      paymentMethodId: BigInt(methodId),
      amount: -amount,
      transactionId: `${key}:${index}`,
      cardNumber: undefined,
      cardType: undefined,
      cardholderName: undefined,
      isChange: false,
      isTip: false,
    })),
  };
}
