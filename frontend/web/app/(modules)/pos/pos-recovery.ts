import { z } from 'zod';
import type { CreatePosOrderParams } from '@lumiere/stdb/types';
import type { POSCartItem, POSProduct } from '@lumiere/ui/lib/finance-types';
import type { PosTender } from '@lumiere/erp-shared/pos-tenders';
import { posActorHex } from './pos-checkout';

const positiveId = z.string().regex(/^[1-9]\d*$/);
const checkpoint = z.object({
  key: z.string().regex(/^pos:(?:post:)?[a-f0-9-]{36}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  total: z.number().finite().positive(),
  change: z.number().finite().nonnegative(),
  amount: z.number().finite().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  items: z.array(z.object({ id: positiveId, quantity: z.number().int().positive() })).nonempty(),
  tenders: z
    .array(
      z.object({
        methodId: positiveId,
        amount: z.number().finite().positive(),
        kind: z.enum(['cash', 'card', 'bank', 'digitalwallet']),
      }),
    )
    .nonempty(),
});

export type PosCheckpoint = z.infer<typeof checkpoint>;

export function checkoutScope(org: bigint, company: bigint, actor: string, session: bigint) {
  return `pos:pending:v1:${org}:${company}:${posActorHex(actor)}:${session}`;
}

export async function checkoutFingerprint(params: CreatePosOrderParams) {
  const serialized = JSON.stringify(params, (_, value) => (typeof value === 'bigint' ? String(value) : value));
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
}

// No customer, product description, card data or provider credentials in browser storage.
export function readCheckpoint(storage: Storage, scope: string): PosCheckpoint | null {
  const saved = storage.getItem(scope);
  return saved === null ? null : checkpoint.parse(JSON.parse(saved));
}

export function saveCheckpoint(
  storage: Storage,
  scope: string,
  input: {
    key: string;
    fingerprint: string;
    total: number;
    change: number;
    amount: number;
    currency: string;
    items: { id: string; quantity: number }[];
    tenders: (PosTender & { kind: string })[];
  },
) {
  if (storage.getItem(scope) !== null) throw new Error('Review the pending checkout first.');
  const saved = checkpoint.parse(input);
  storage.setItem(scope, JSON.stringify(saved));
  return saved;
}

export function finishCheckpoint(storage: Storage, scope: string, key: string) {
  if (readCheckpoint(storage, scope)?.key === key) storage.removeItem(scope);
}

export function recoverCart(saved: PosCheckpoint, products: readonly POSProduct[]): POSCartItem[] {
  return saved.items.map(({ id, quantity }) => {
    const product = products.find((item) => item.id === id);
    if (!product) throw new Error('The saved product is unavailable.');
    return {
      product,
      quantity,
      discountPct: 0,
      lineTotal: product.price * quantity * (1 + product.taxRate / 100),
    };
  });
}
