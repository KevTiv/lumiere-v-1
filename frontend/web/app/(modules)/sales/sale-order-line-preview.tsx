import { parseRecordId } from '@lumiere/erp-shared/u64';
import { isSaleOrderEditable } from '@lumiere/erp-workflows';
import { HistoryFieldDiff, type HistoryFieldDiffRow } from '@lumiere/ui/entity-views/history-field-diff';
import type { EntityPermissionChecker, EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { TFunction } from 'i18next';

interface LinePreview {
  organizationId: bigint;
  companyId: bigint;
  orders: readonly EntityRow[];
  lines: readonly EntityRow[];
  currencies: readonly EntityRow[];
  lineId: unknown;
  edit: { quantity?: unknown; priceUnit?: unknown; discount?: unknown } | null;
  locale?: string;
  inline?: boolean;
}

export function canPreviewLine(ready: boolean | undefined, check: EntityPermissionChecker) {
  return ready === true && check('sale_order', 'read').allowed &&
    check('sale_order_line', 'read').allowed && check('sale_order', 'write').allowed;
}

function exact(rows: readonly EntityRow[], key: unknown) {
  const id = parseRecordId(key);
  if (!id) return;
  const matches = rows.filter((row) => parseRecordId(row.id) === id);
  return matches.length === 1 ? matches[0] : undefined;
}

function amount(raw: unknown) {
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The line reducer accepts manual edits. Pricing, tax and recorded history stay server-owned. */
export function saleOrderLinePreview(t: TFunction, context: LinePreview) {
  const { organizationId, companyId, orders, lines, currencies, lineId, edit, locale, inline } = context;
  if (!edit || companyId <= 0n || organizationId <= 0n) return null;
  const line = exact(lines, lineId);
  if (!line) return null;
  const order = exact(orders, line.orderId ?? line.order_id);
  if (!order || !isSaleOrderEditable(order)) return null;
  for (const row of [order, line]) {
    if (parseRecordId(row.organizationId ?? row.organization_id) !== organizationId ||
        parseRecordId(row.companyId ?? row.company_id) !== companyId) return null;
  }
  const currencyId = parseRecordId(order.currencyId ?? order.currency_id);
  const currencyCode = exact(currencies, currencyId)?.code;
  const code = typeof currencyCode === 'string' ? currencyCode.trim().toUpperCase() : '';
  const pricelist = parseRecordId(order.pricelistId ?? order.pricelist_id);
  if (!pricelist || !currencyId || parseRecordId(line.currencyId ?? line.currency_id) !== currencyId ||
      !/^[A-Z]{3}$/.test(code)) return null;

  // Avoid the grid's display defaults. An unavailable amount is different from zero.
  const quantity = amount(line.productUomQty ?? line.product_uom_qty);
  const price = amount(line.priceUnit ?? line.price_unit);
  const discount = amount(line.discount);
  if (quantity == null || price == null || discount == null) return null;
  // Keep the full unit price even when its precision exceeds the cash currency's.
  let number: Intl.NumberFormat;
  try {
    number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 });
  } catch {
    number = new Intl.NumberFormat('en', { maximumSignificantDigits: 17 });
  }
  const fields: HistoryFieldDiffRow[] = [];
  const comparisons = [
    ['quantity', t('sales.orderLines.quantity'), quantity, ''],
    ['priceUnit', t('sales.orderLines.unitPrice'), price, ` ${code}`],
    ['discount', t('sales.orderLines.discountPercent'), discount, '%'],
  ] as const;
  for (const [id, label, before, unit] of comparisons) {
    const next = edit[id];
    if (next === undefined || next === before) continue;
    if (typeof next !== 'number' || !Number.isFinite(next) || next < 0 ||
        (id === 'discount' && next > 100) || (id === 'quantity' && next === 0)) return null;
    fields.push({
      id, label,
      before: { kind: 'value', value: number.format(before) + unit },
      after: { kind: 'value', value: number.format(next) + unit },
    });
  }
  if (!fields.length) return null;

  return (
    <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
      <p className="text-xs text-muted-foreground">
        {t('sales.orderLines.columns.orderId')} #{String(order.id)} · {t('sales.forms.editSaleOrderLine.fields.lineId')} #{String(line.id)}
        {` · ${t('sales.forms.newSaleOrder.fields.pricelistId')} #${pricelist} · ${code}`}
        {edit.quantity == null || edit.quantity === quantity ? ` · ${t('sales.orderLines.quantity')} ${number.format(quantity)}` : null}
      </p>
      <HistoryFieldDiff fields={fields} beforeLabel={t('recordChanges.before')} afterLabel={t('sales.orderLines.manualEdit')} />
      {inline && <p className="text-xs text-muted-foreground">{t('sales.orderLines.inlineSave')}</p>}
    </div>
  );
}
