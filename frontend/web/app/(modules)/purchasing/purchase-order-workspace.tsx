'use client';

import type { ReactNode } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { Button } from '@lumiere/ui';
import type { PurchaseOrderNextStep } from './purchase-order-next-step';

const guidance: Record<PurchaseOrderNextStep, [string, string, string?]> = {
  'add-products': [
    'Add products to this purchase order',
    'Choose products, quantities and unit prices below before confirming the order.',
    'Add products',
  ],
  confirm: [
    'Confirm the purchase order',
    'Confirm this order to lock pricing, create the incoming receipt, and enable goods receipt.',
    'Confirm',
  ],
  approval: [
    'Awaiting approval',
    'Review the approval request before continuing with this purchase order.',
    'View approvals',
  ],
  receive: [
    'Receive goods',
    'Record received quantities as items arrive from the vendor.',
    'Receive goods',
  ],
  bill: [
    'Create vendor bill',
    'Generate a vendor bill from the confirmed and received quantities on this order.',
    'Create bill',
  ],
  done: [
    'Order complete',
    'Goods have been received and billed. Review linked receipts and vendor bills for payment status.',
    'View linked records',
  ],
  cancelled: [
    'This purchase order is cancelled',
    'Review its history and linked records for earlier activity.',
  ],
  locked: [
    'This purchase order is locked',
    'Unlock the order before making changes, if your role permits it.',
    'Unlock',
  ],
  unavailable: [
    'Order lines are unavailable',
    'Wait for loading to finish or refresh before continuing.',
  ],
};

export function PurchaseOrderNextAction({
  step,
  actionLabel,
  blockedReason,
  pending,
  onContinue,
  error,
}: {
  step: PurchaseOrderNextStep;
  actionLabel?: string;
  blockedReason?: string;
  pending?: boolean;
  onContinue?: () => void;
  error?: string;
}) {
  const { t } = useTranslation();
  const [title, description, defaultAction] = guidance[step];
  return (
    <section
      aria-labelledby="purchase-order-next-step-title"
      className="rounded-(--panel-radius) border bg-card p-(--panel-padding)"
      data-testid="purchase-order-next-step"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted-foreground">
            {t('purchasing.workspace.nextStep', { defaultValue: 'Next step' })}
          </p>
          <h2 id="purchase-order-next-step-title" className="mt-1 font-semibold">
            {t(`purchasing.workspace.steps.${step}.title`, { defaultValue: title })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(`purchasing.workspace.steps.${step}.description`, { defaultValue: description })}
          </p>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {blockedReason ? (
            <p role="status" className="mt-2 text-sm text-destructive">
              {blockedReason}
            </p>
          ) : null}
        </div>
        {onContinue ? (
          <Button
            disabled={pending || !!blockedReason}
            onClick={onContinue}
            data-testid="purchase-order-next-action"
          >
            {actionLabel ??
              t(`purchasing.workspace.steps.${step}.action`, {
                defaultValue: defaultAction ?? title,
              })}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export function PurchaseOrderWorkspace({
  totals,
  lines,
  handoffs,
  details,
}: {
  totals: readonly { label: string; value: string }[];
  lines: ReactNode;
  handoffs: ReactNode;
  details: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-5" data-testid="purchase-order-workspace">
      <dl
        className="grid grid-cols-1 gap-4 rounded-(--panel-radius) border p-(--panel-padding) sm:grid-cols-3"
        data-testid="purchase-order-totals"
      >
        {totals.map((total) => (
          <div key={total.label}>
            <dt className="text-sm text-muted-foreground">{total.label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{total.value}</dd>
          </div>
        ))}
      </dl>
      <section className="min-w-0 space-y-3">
        <h2 className="font-semibold">
          {t('purchasing.workspace.products', { defaultValue: 'Products' })}
        </h2>
        {lines}
      </section>
      <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
        <h2 className="font-semibold">
          {t('purchasing.workspace.linkedRecords', { defaultValue: 'Receipts and vendor bills' })}
        </h2>
        {handoffs}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">
          {t('purchasing.workspace.orderDetails', { defaultValue: 'Order details' })}
        </h2>
        {details}
      </section>
    </div>
  );
}
