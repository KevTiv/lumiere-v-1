'use client';

import { useEffect, useRef, useState } from 'react';
import { useCreatePosOrder, PosOrderRejectedError } from '@lumiere/query-hooks/hooks/pos';
import { tenderBalance, type PosTender, type RegisterMethod } from '@lumiere/erp-shared/pos-tenders';
import type { Product } from '@lumiere/stdb/types';
import type { POSCartItem, POSOrder, POSProduct } from '@lumiere/ui/lib/finance-types';
import { posCheckoutParams, readPosReceipt } from './pos-checkout';
import {
  checkoutFingerprint,
  checkoutScope,
  finishCheckpoint,
  readCheckpoint,
  recoverCart,
  saveCheckpoint,
  type PosCheckpoint,
} from './pos-recovery';

export function useRegisterCheckout({
  organizationId,
  companyId,
  identity,
  sessionId,
  currency,
  scale,
  total,
  cart,
  products,
  liveProducts,
  methods,
  postReceipts,
  enabled,
  closeDialog,
  onReceipt,
}: {
  organizationId: bigint;
  companyId: bigint;
  identity: string;
  sessionId: bigint;
  currency: string | null;
  scale: number;
  total: number;
  cart: POSCartItem[];
  products: Product[];
  liveProducts: POSProduct[];
  methods: RegisterMethod[];
  postReceipts: boolean;
  enabled: boolean;
  closeDialog: () => void;
  onReceipt: (receipt: POSOrder) => void;
}) {
  const scope = checkoutScope(organizationId, companyId, identity, sessionId);
  const create = useCreatePosOrder(organizationId);
  const busy = useRef(false);
  const [isCharging, setCharging] = useState(false);
  const [checkoutError, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PosCheckpoint | null>(null);
  const [loaded, setLoaded] = useState('');
  const [retryKey, setRetryKey] = useState('');
  const active = useRef(scope);

  useEffect(() => {
    active.current = scope;
    const refresh = () => {
      setError(null);
      setRetryKey('');
      try {
        setPending(readCheckpoint(localStorage, scope));
        setLoaded(scope);
      } catch {
        setLoaded('');
        setError('Checkout storage is unavailable. Review orders before continuing.');
      }
    };
    const sync = (event: StorageEvent) => {
      if (event.key === scope || event.key === null) refresh();
    };
    refresh();
    window.addEventListener('storage', sync);
    return () => {
      active.current = '';
      window.removeEventListener('storage', sync);
    };
  }, [scope]);

  const ready = loaded === scope && !!sessionId && !!identity && !!currency;
  const canCharge = ready && enabled && !pending;

  async function submit(tenders?: readonly PosTender[], retry = false) {
    if (busy.current || !ready || !currency || (tenders && !canCharge)) return;
    busy.current = true;
    setCharging(true);
    setError(null);
    const build = (key: string, items: POSCartItem[], payments: readonly PosTender[]) =>
      posCheckoutParams({ sessionId, checkoutKey: key, tenders: payments, cart: items, products, scale });
    const check = async (saved: PosCheckpoint, items: POSCartItem[], recovering: boolean) => {
      const first = saved.tenders[0];
      const receipt = await readPosReceipt(
        {
          sessionId,
          companyId,
          identity,
          posting: postReceipts || saved.key.startsWith('pos:post:') ? {} : undefined,
          cart: items,
          amount: saved.amount,
          total: saved.total,
          change: saved.change,
          checkoutKey: saved.key,
          paymentMethod: saved.tenders.length > 1 ? 'split' : first.kind,
          tenders: saved.tenders.map(({ methodId, amount, kind }) => ({
            label: methods.find((m) => m.id === methodId)?.label ?? kind,
            amount,
          })),
        },
        recovering,
      );
      if (!receipt) return false;
      finishCheckpoint(localStorage, scope, saved.key);
      if (active.current === scope) onReceipt(receipt);
      return true;
    };
    try {
      if (tenders) {
        const balance = tenderBalance(total, scale, methods, tenders);
        if (
          !balance ||
          balance.remaining ||
          !cart.length ||
          cart.some(
            ({ product }) =>
              !liveProducts.some(
                (p) => p.id === product.id && p.price === product.price && p.taxRate === product.taxRate,
              ),
          )
        )
          throw new Error('Check the current products, prices and payment amounts.');
        const key = `pos:${postReceipts ? 'post:' : ''}${crypto.randomUUID()}`;
        const params = build(key, cart, tenders);
        const fingerprint = await checkoutFingerprint(params);
        if (active.current !== scope) return;
        const saved = saveCheckpoint(localStorage, scope, {
          key,
          fingerprint,
          total,
          currency,
          amount: balance.amount,
          change: balance.change,
          items: cart.map(({ product, quantity }) => ({ id: product.id, quantity })),
          tenders: tenders.map((tender) => ({
            ...tender,
            kind: methods.find((m) => m.id === tender.methodId)!.kind,
          })),
        });
        try {
          await create.mutateAsync(params);
        } catch (error) {
          if (error instanceof PosOrderRejectedError) finishCheckpoint(localStorage, scope, key);
          throw error;
        }
        if (!(await check(saved, cart, false))) throw new Error('Waiting for the saved order.');
      } else {
        const saved = readCheckpoint(localStorage, scope);
        if (!saved || saved.key !== pending?.key || currency !== saved.currency) {
          throw new Error('The pending checkout changed. Review the session orders.');
        }
        let items: POSCartItem[] = [];
        try {
          const restored = recoverCart(saved, liveProducts);
          if ((await checkoutFingerprint(build(saved.key, restored, saved.tenders))) === saved.fingerprint)
            items = restored;
        } catch {
          // A price or catalog change cannot prevent read-only receipt recovery.
        }
        if (await check(saved, items, true)) return;
        if (!retry || retryKey !== saved.key) {
          setRetryKey(saved.key);
          throw new Error('No matching receipt yet. Check the session before retrying.');
        }
        if (
          !enabled ||
          !items.length ||
          !saved.tenders.every((t) => methods.some((m) => m.id === t.methodId && m.kind === t.kind))
        )
          throw new Error('The original checkout cannot be repeated. Review the session orders.');
        if (active.current !== scope || readCheckpoint(localStorage, scope)?.key !== saved.key) return;
        await create.mutateAsync(build(saved.key, items, saved.tenders));
        if (!(await check(saved, items, false))) throw new Error('Waiting for the saved order.');
      }
    } catch (error) {
      if (active.current === scope) setError(error instanceof Error ? error.message : String(error));
    } finally {
      busy.current = false;
      setCharging(false);
      if (active.current === scope) {
        try {
          const saved = readCheckpoint(localStorage, scope);
          setPending(saved);
          if (saved) closeDialog();
        } catch {
          setLoaded('');
          setError('Checkout storage is unavailable. Review orders before continuing.');
        }
      }
    }
  }

  return {
    handlePaymentComplete: (tenders: readonly PosTender[]) => submit(tenders),
    registerState: {
      canCharge,
      isCharging,
      checkoutError,
      needsReconciliation: ready && !!pending,
      pendingTotal: pending?.total,
      checkReceipt: () => submit(),
      retryCheckout: enabled && pending && retryKey === pending.key ? () => submit(undefined, true) : undefined,
    },
  };
}
