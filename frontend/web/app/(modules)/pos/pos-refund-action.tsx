'use client';

import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
import { normalizedTag } from '@lumiere/erp-workflows';
import type { RowValueMap } from '@lumiere/erp-shared/row-values';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { useProducts } from '@lumiere/query-hooks/hooks/inventory';
import { usePosPaymentMethods } from '@lumiere/query-hooks/hooks/sales';
import { PosOrderRejectedError, useCreatePosOrder, usePosSessions } from '@lumiere/query-hooks/hooks/pos';
import type { PosSession } from '@lumiere/stdb/types';
import { Button } from '@lumiere/ui/components/button';
import { Dialog, DialogDescription, DialogTitle } from '@lumiere/ui/components/dialog';
import { ErpModalContent, ErpModalBody, ErpModalHeader, ErpModalFooter } from '@lumiere/ui/components/erp-modal';
import { Input } from '@lumiere/ui/components/input';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { posActorHex, posSessionOwner, readPosReceipt } from './pos-checkout';
import { checkoutFingerprint } from './pos-recovery';
import { orderId, refundDraft, refundParams, refundSource } from './pos-refund';

interface Props {
  order: RowValueMap;
  recent: readonly RowValueMap[];
  session: PosSession;
  organizationId: bigint;
  companyId: bigint;
}

const recovery = z.object({
  key: z.string().regex(/^pos:post:[a-f0-9-]{36}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  sessionId: z.string().regex(/^[1-9]\d*$/),
  total: z.number().finite().positive(),
  quantities: z.record(z.string().regex(/^[1-9]\d*$/), z.number().int().safe().nonnegative()),
  payouts: z.array(z.object({ methodId: z.string(), amount: z.number().finite().positive() })).nonempty(),
});
type Recovery = z.infer<typeof recovery>;

function readSaved(scope: string) {
  const saved = localStorage.getItem(scope);
  return saved === null ? null : recovery.parse(JSON.parse(saved));
}

export function PosRefundAction(props: Props) {
  const [open, setOpen] = useState(false);
  const { identity, activeCompanyId } = useErpSession();
  const { checkPermission } = useRBAC();
  const { t } = useTranslation();
  const id = orderId(props.order, 'id');
  const configId = parseStrictU64(props.session.configId);
  if (
    !identity ||
    !configId ||
    !id ||
    parseStrictU64(activeCompanyId) !== props.companyId ||
    !checkPermission('pos_order', 'write').allowed ||
    !checkPermission('pos_order', 'create').allowed
  )
    return null;
  const scope = `pos:refund:v1:${props.organizationId}:${props.companyId}:${posActorHex(identity)}:${id}`;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        {t('pos.refund.title')}
      </Button>
      {open && (
        <RefundDialog
          key={scope}
          {...props}
          id={id}
          identity={identity}
          configId={configId}
          scope={scope}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function RefundDialog({
  order,
  recent,
  organizationId,
  companyId,
  id,
  configId,
  identity,
  scope,
  close,
}: Props & {
  id: bigint;
  configId: bigint;
  identity: string;
  scope: string;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const create = useCreatePosOrder(organizationId);
  const sessions = usePosSessions(organizationId);
  const products = useProducts(organizationId);
  const currencies = useCurrencies();
  const methods = usePosPaymentMethods(companyId);
  const [pending, setPending] = useState<Recovery | null | undefined>(() => {
    try {
      return readSaved(scope);
    } catch {
      return undefined;
    }
  });
  const [quantities, setQuantities] = useState<Record<string, number>>(pending?.quantities ?? {});
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [processing, setProcessing] = useState(false);
  const [checked, setChecked] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const busy = useRef(false);
  const open =
    sessions.data?.filter(
      (s) =>
        parseStrictU64(s.configId) === configId &&
        posSessionOwner(s, identity) &&
        normalizedTag(s.state) === 'opened',
    ) ?? [];
  const sessionId = open.length === 1 ? parseStrictU64(open[0]?.id) : undefined;
  const sale = refundSource(order, recent, { organizationId, companyId, configId }, Date.now());
  const draft = sale ? refundDraft(sale, quantities) : null;
  const currency = currencies.data?.find((row) => String(row.id) === sale?.currencyId)?.code;
  const code = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null;
  const fmt = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: sale?.decimals,
    maximumFractionDigits: sale?.decimals,
  });
  const label = (method: string) => methods.data?.find((m) => String(m.id) === method)?.name ?? `#${method}`;
  const available = sale?.items.filter((item) => item.quantity > item.returned) ?? [];
  const settlement =
    draft && sale
      ? JSON.stringify([String(sessionId), code, sale.items, sale.payments, quantities, draft.payouts])
      : '';
  const confirmed = !!settlement && confirmation === settlement;
  const allowed =
    !!draft &&
    !!sessionId &&
    !!code &&
    confirmed &&
    !sessions.error &&
    !methods.error &&
    draft.payouts.every((p) =>
      methods.data?.some(
        (m) =>
          m.active &&
          !m.usePaymentTerminal &&
          String(m.id) === p.methodId &&
          parseStrictU64(m.companyId) === companyId,
      ),
    );

  async function find(saved: Recovery) {
    const receipt = await readPosReceipt(
      {
        companyId,
        sessionId: BigInt(saved.sessionId),
        identity,
        checkoutKey: saved.key,
        total: -saved.total,
        amount: -saved.total,
        change: 0,
        cart: [],
        posting: { originalId: id },
        paymentMethod: 'split',
        tenders: saved.payouts.map((p) => ({ label: label(p.methodId), amount: -p.amount })),
      },
      true,
    );
    if (!receipt) return false;
    if (readSaved(scope)?.key === saved.key) localStorage.removeItem(scope);
    setDone(receipt.orderNumber);
    return true;
  }

  async function submit(checkOnly: boolean) {
    if (busy.current || pending === undefined) return;
    busy.current = true;
    setProcessing(true);
    setError('');
    try {
      const current = readSaved(scope);
      if (current?.key !== pending?.key) throw new Error(t('pos.refund.changed'));
      if (current && (await find(current))) return;
      if (checkOnly) {
        setChecked(true);
        throw new Error(t('pos.refund.unverified'));
      }
      if (!active.current || !draft || !allowed || !sessionId || (current && !checked)) return;
      const key = current?.key ?? `pos:post:${crypto.randomUUID()}`;
      const params = refundParams(draft, sessionId, key);
      const fingerprint = await checkoutFingerprint(params);
      if (current && current.fingerprint !== fingerprint) throw new Error(t('pos.refund.changed'));
      if (!active.current || readSaved(scope)?.key !== current?.key) throw new Error(t('pos.refund.changed'));
      const saved =
        current ??
        recovery.parse({
          key,
          fingerprint,
          sessionId: String(sessionId),
          quantities,
          total: draft.total,
          payouts: draft.payouts,
        });
      localStorage.setItem(scope, JSON.stringify(saved));
      setPending(saved);
      try {
        await create.mutateAsync(params);
      } catch (reason) {
        if (!current && reason instanceof PosOrderRejectedError && readSaved(scope)?.key === key) {
          localStorage.removeItem(scope);
          setPending(null);
        }
        throw reason;
      }
      if (!(await find(saved))) throw new Error(t('pos.refund.unverified'));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.current = false;
      setProcessing(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !processing) close();
      }}
    >
      <ErpModalContent onClick={(event) => event.stopPropagation()}>
        <ErpModalHeader>
          <DialogTitle>{t('pos.refund.title')}</DialogTitle>
          <DialogDescription>{t('pos.refund.explain', { id: String(id) })}</DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {done ? (
            <p role="status">{t('pos.refund.saved', { ticket: done })}</p>
          ) : (
            <div className="space-y-3 text-sm">
              {pending === undefined ? (
                <p role="alert">{t('pos.refund.storage')}</p>
              ) : !sale || !available.length ? (
                <p role="status">{t('pos.refund.unavailable')}</p>
              ) : !sessionId ? (
                <p role="status">{t('pos.refund.session')}</p>
              ) : (
                <>
                  {available.map((item) => {
                    const left = item.quantity - item.returned;
                    const name =
                      products.data?.find((product) => String(product.id) === item.productId)?.name ??
                      `#${item.productId}`;
                    return (
                      <label key={item.id} className="flex items-center justify-between gap-3">
                        <span>
                          {name}
                          <span className="block text-xs text-muted-foreground">
                            {t('pos.refund.remaining', { left })}
                          </span>
                        </span>
                        <Input
                          className="w-24"
                          type="number"
                          min={0}
                          step={1}
                          max={left}
                          disabled={processing || !!pending}
                          value={quantities[item.id] ?? ''}
                          onChange={(event) => {
                            setQuantities({ ...quantities, [item.id]: Number(event.target.value) });
                            setConfirmation('');
                          }}
                        />
                      </label>
                    );
                  })}
                  {draft && (
                    <div className="space-y-2 border-t pt-3">
                      {draft.payouts.map(({ methodId, amount }) => (
                        <p key={methodId} className="flex justify-between gap-2">
                          <span>{label(methodId)}</span>
                          <span className="tabular-nums">
                            {fmt.format(amount)} {code}
                          </span>
                        </p>
                      ))}
                      <p className="font-semibold">
                        {t('pos.refund.total')} {fmt.format(draft.total)} {code}
                      </p>
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={confirmed}
                          disabled={processing}
                          onChange={(event) => setConfirmation(event.target.checked ? settlement : '')}
                        />
                        {t('pos.refund.confirm')}
                      </label>
                    </div>
                  )}
                </>
              )}
              {pending && <p role="status">{t('pos.refund.pending')}</p>}
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
            </div>
          )}
        </ErpModalBody>
        <ErpModalFooter>
          <Button variant="outline" disabled={processing} onClick={close}>
            {t('common.close')}
          </Button>
          {!done && pending && (
            <Button disabled={processing} onClick={() => void submit(true)}>
              {t('pos.payment.checkReceipt')}
            </Button>
          )}
          {!done && pending !== undefined && (!pending || checked) && (
            <Button disabled={!allowed || processing} onClick={() => void submit(false)}>
              {pending ? t('pos.refund.retry') : t('pos.refund.record')}
            </Button>
          )}
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  );
}
