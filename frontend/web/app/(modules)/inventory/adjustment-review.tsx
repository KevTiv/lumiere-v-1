'use client';

import { parseRecordId } from '@lumiere/erp-shared/u64';
import { useTranslation } from '@lumiere/i18n';
import { HistoryFieldDiff } from '@lumiere/ui/entity-views/history-field-diff';
import { entityScalarText, getRowField, unwrapEntityValue } from '@lumiere/ui/lib/entity-row-values';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import { rowState } from './inventory-tab-actions';

interface AdjustmentReviewProps {
  selectedId: unknown;
  organizationId: bigint;
  companyId: bigint;
  state: ModuleDataState;
  rows: readonly EntityRow[];
  products: readonly EntityRow[];
  locations: readonly EntityRow[];
  units: readonly EntityRow[];
}

// A restricted adjustment list can contain only the draft's name and state.
// Read both quantities and their unit from one saved draft, never from live stock.
export function adjustmentSnapshot(props: AdjustmentReviewProps) {
  const { selectedId, organizationId, companyId, state, rows, products, locations, units } = props;
  const id = parseRecordId(selectedId);
  if (!id || state.status !== 'ready') return;
  const matches = rows.filter((row) => parseRecordId(row.id) === id);
  const row = matches[0];
  if (!row || matches.length !== 1 || rowState(row) !== 'draft' ||
    parseRecordId(getRowField(row, 'organizationId')) !== organizationId ||
    parseRecordId(getRowField(row, 'companyId')) !== companyId) return;

  const before = getRowField(row, 'quantityBefore');
  const after = getRowField(row, 'quantityAfter');
  if (typeof before !== 'number' || !Number.isFinite(before) || before < 0 ||
    typeof after !== 'number' || !Number.isFinite(after) || after < 0) return;

  function reference(records: readonly EntityRow[], value: unknown) {
    const key = parseRecordId(value);
    if (!key) return;
    const matches = records.filter((item) => parseRecordId(item.id) === key);
    const record = matches[0];
    if (!record || matches.length !== 1) return;
    const organization = getRowField(record, 'organizationId');
    if (organization != null && parseRecordId(organization) !== organizationId) return;
    const owner = unwrapEntityValue(getRowField(record, 'companyId'));
    if (owner != null && parseRecordId(owner) !== companyId) return;
    return record;
  }
  const product = reference(products, getRowField(row, 'productId'));
  const location = reference(locations, getRowField(row, 'locationId'));
  const unit = reference(units, getRowField(row, 'uomId'));
  const productName = entityScalarText(product?.name);
  const locationName = location && (entityScalarText(getRowField(location, 'completeName')) ?? entityScalarText(location.name));
  const unitName = entityScalarText(unit?.name);
  if (!productName || !locationName || !unitName) return;

  const lot = unwrapEntityValue(getRowField(row, 'lotId'));
  const pack = unwrapEntityValue(getRowField(row, 'packageId'));
  // An explicitly empty dimension is different from a withheld field.
  if ((lot !== null && !parseRecordId(lot)) || (pack !== null && !parseRecordId(pack))) return;
  return {
    id, name: entityScalarText(row.name), productName, locationName, unitName,
    lotId: parseRecordId(lot), packageId: parseRecordId(pack), before, after,
    reason: entityScalarText(getRowField(row, 'reasonCode')),
    notes: entityScalarText(getRowField(row, 'reasonNotes')),
  };
}

export function AdjustmentReview(props: AdjustmentReviewProps) {
  const { t, i18n } = useTranslation();
  const review = adjustmentSnapshot(props);
  if (!review) return null;
  const quantity = new Intl.NumberFormat(i18n.language, { maximumSignificantDigits: 17 });
  const title = t('inventory.offlineWarehouse.postingLoad');
  const details = [
    review.productName,
    review.locationName,
    review.lotId && t('inventory.offlineWarehouse.reviewLot', { id: String(review.lotId) }),
    review.packageId && `${t('inventory.stockPackages.columns.name')} #${review.packageId}`,
  ].filter(Boolean);
  return (
    <section aria-label={title} className="mb-(--section-gap) min-w-0 space-y-3 rounded-(--panel-radius) border bg-card p-(--panel-padding) text-sm [overflow-wrap:anywhere]">
      <header className="space-y-1">
        <h3 className="font-semibold">{title} · {review.name ?? `#${review.id}`}</h3>
        <p className="text-muted-foreground">{details.join(' · ')}</p>
      </header>
      <HistoryFieldDiff
        fields={[{
          id: 'quantity',
          label: t('inventory.stockMoveActions.quantityPrompt'),
          before: { kind: 'value', value: `${quantity.format(review.before)} ${review.unitName}` },
          after: { kind: 'value', value: `${quantity.format(review.after)} ${review.unitName}` },
        }]}
        beforeLabel={t('inventory.forms.newInventoryAdjustment.fields.bookQuantity')}
        afterLabel={t('inventory.stockActions.quantityPrompt')}
      />
      {(review.reason || review.notes) && (
        <p className="whitespace-pre-wrap">
          <span className="text-muted-foreground">{t('inventory.historyDraft.reason')} · </span>
          {[review.reason, review.notes].filter(Boolean).join(' — ')}
        </p>
      )}
    </section>
  );
}
