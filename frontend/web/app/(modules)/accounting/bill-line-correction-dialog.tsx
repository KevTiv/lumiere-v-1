'use client';

import { useTranslation } from '@lumiere/i18n';
import { HistoryFieldDiff, type HistoryFieldDiffRow } from '@lumiere/ui/entity-views/history-field-diff';
import { FormModal } from '@lumiere/ui/forms/form-modal';
import { billLineCorrectionParams, type BillLineReview } from './bill-line-correction';

interface Props {
  review: BillLineReview;
  companyId: bigint;
  currencyCode?: string;
  isPending: boolean;
  onClose: () => void;
  onSave: (params: ReturnType<typeof billLineCorrectionParams>) => Promise<void>;
}

export function BillLineCorrectionDialog({ review, companyId, currencyCode, isPending, onClose, onSave }: Props) {
  const { t } = useTranslation();
  const currency = currencyCode || ('#' + review.currencyId);
  const quantityLabel = t('accounting.billCorrection.quantity');
  const priceLabel = t('accounting.billCorrection.price');
  const missing = t('recordChanges.valueUnavailable');
  const invalid = t('accounting.billCorrection.invalid');
  return (
    <FormModal
      open
      draft={false}
      isPending={isPending}
      onOpenChange={(open) => { if (!open) onClose(); }}
      config={{
        id: 'correct-po-bill-line',
        title: t('accounting.billCorrection.action'),
        description: t('accounting.billCorrection.source', {
          bill: review.billId, line: review.lineId, order: review.order, orderLine: review.orderLineId,
        }),
        sections: [{ id: 'main', fields: [
          { id: 'quantity', name: 'quantity', type: 'number', label: quantityLabel, required: true, defaultValue: review.quantity },
          { id: 'priceUnit', name: 'priceUnit', type: 'number', label: priceLabel, required: true, defaultValue: review.priceUnit },
        ] }],
      }}
      renderPreview={(values) => {
        let params: ReturnType<typeof billLineCorrectionParams>;
        try {
          params = billLineCorrectionParams(review, values, companyId);
        } catch {
          return <p role="status" className="text-sm text-destructive">{invalid}</p>;
        }
        const fields: HistoryFieldDiffRow[] = [];
        for (const [id, label, unit] of [['quantity', quantityLabel, ''], ['priceUnit', priceLabel, ' ' + currency]] as const) {
          if (review[id] === params[id]) continue;
          fields.push({
            id, label,
            before: { kind: 'value', value: String(review[id]) + unit },
            after: { kind: 'value', value: String(params[id]) + unit },
          });
        }
        return (
          <div className="min-w-0 space-y-3 text-sm" data-testid="bill-correction-review">
            <p>{t('accounting.billCorrection.description', { received: review.received ?? missing, price: review.orderPrice ?? missing })}</p>
            <HistoryFieldDiff fields={fields} beforeLabel={t('accounting.billCorrection.saved')} afterLabel={t('accounting.billCorrection.proposed')} />
            <p className="text-muted-foreground">{t('accounting.billCorrection.effect')}</p>
          </div>
        );
      }}
      onSubmit={async (values) => {
        let params: ReturnType<typeof billLineCorrectionParams>;
        try {
          params = billLineCorrectionParams(review, values, companyId);
        } catch {
          throw new Error(invalid);
        }
        await onSave(params);
      }}
    />
  );
}
