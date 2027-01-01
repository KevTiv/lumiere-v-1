import type { EntityRow, FormConfig } from '@lumiere/ui';
import type { QueryResourceState } from '@lumiere/api-client';
import type { Product, Uom } from '@lumiere/stdb/types';
import type {
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseRequisition,
  ResPartnerBank,
} from '@lumiere/query-hooks/hooks/purchasing';
import type { ProductPricelist } from '@lumiere/query-hooks/hooks/sales';
import type { Contact } from '@lumiere/query-hooks/hooks/crm';
import type { HrDepartment } from '@lumiere/query-hooks/hooks/hr';
import { isIntakeOpen, isIntakeReviewable, isLandedCostDraft } from '@lumiere/erp-workflows';
import type { StockDraft } from '../../inventory/whatsapp-stock';

export interface PurchasingClientProps {
  initialOrders?: PurchaseOrder[];
  initialLines?: PurchaseOrderLine[];
  initialRequisitions?: PurchaseRequisition[];
  initialContactsState?: QueryResourceState<Contact>;
  initialPricelists?: ProductPricelist[];
  initialProducts?: Product[];
  initialUoms?: Uom[];
  initialPartnerBanks?: ResPartnerBank[];
  initialDepartments?: HrDepartment[];
  organizationId?: number;
}

export type PurchasingClientLoadedProps = Omit<PurchasingClientProps, 'organizationId'> & {
  organizationId: number;
  operatingCompanyId: bigint;
};

export type PurchasingClientWithCompanyProps = Omit<
  PurchasingClientLoadedProps,
  'operatingCompanyId'
>;

export type PurchasingCsvImportKind = 'order' | 'orderLine' | 'supplierInfo';

export interface PurchasingQuickActionState {
  form: FormConfig;
  action: string;
  history?: StockDraft;
  preserveForm?: boolean;
}

/** Forms that render their own failure inline instead of a toast. */
export const INLINE_ERROR_TRANSITIONS: ReadonlySet<string> = new Set([
  'purchasing.order.create-bill',
]);

/** Copy for the confirmation shown before destructive/confirm-kind workflow actions. */
export const WORKFLOW_CONFIRMATION = (t: (key: string) => string) => ({
  description: t('erpWorkflow.confirm.description'),
  confirmLabel: t('erpWorkflow.confirm.confirm'),
  cancelLabel: t('erpWorkflow.confirm.dismiss'),
});

export function optionalFormString(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  return String(v);
}

export function draftLandedCostRowsToSelectOptions(
  rows: EntityRow[],
): Array<{ value: string; label: string }> {
  return rows.filter(isLandedCostDraft).map((row) => ({
    value: String(row.id),
    label: String(row.description ?? `Landed cost ${row.id}`),
  }));
}

export function supplierIntakeRowsToSelectOptions(
  rows: EntityRow[],
  opts?: { reviewableOnly?: boolean },
): Array<{ value: string; label: string }> {
  const list =
    opts?.reviewableOnly === true ? rows.filter(isIntakeReviewable) : rows.filter(isIntakeOpen);
  return list.map((row) => ({
    value: String(row.id),
    label: String(row.companyName ?? row.company_name ?? `Intake ${row.id}`),
  }));
}

export function stockPickingRowsToSelectOptions(
  rows: EntityRow[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? `Transfer ${row.id}`),
  }));
}

export function isDropshipPo(row: EntityRow): boolean {
  const origin = String(row.origin ?? '');
  if (origin.toLowerCase().startsWith('dropship:')) return true;
  const metaRaw = row.metadata;
  if (typeof metaRaw === 'string' && metaRaw.trim()) {
    try {
      const parsed = JSON.parse(metaRaw) as EntityRow;
      if (parsed.dropship === true) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

export function poLineMatchBadges(t: (key: string) => string) {
  return {
    badgeVariants: {
      unavailable: 'destructive',
      matched: 'default',
      pending: 'secondary',
      under_received: 'outline',
      under_billed: 'outline',
      over_received: 'destructive',
      over_billed: 'destructive',
    },
    badgeLabels: {
      unavailable: t('purchasing.orderLines.matchStatus.unavailable'),
      matched: t('purchasing.orderLines.matchStatus.matched'),
      pending: t('purchasing.orderLines.matchStatus.pending'),
      under_received: t('purchasing.orderLines.matchStatus.under_received'),
      under_billed: t('purchasing.orderLines.matchStatus.under_billed'),
      over_received: t('purchasing.orderLines.matchStatus.over_received'),
      over_billed: t('purchasing.orderLines.matchStatus.over_billed'),
    },
  } as const;
}

export function poLineMatchTooltip(
  t: (key: string, opts?: { variance?: string }) => string,
  raw: string,
): string {
  const [key, variancePart] = raw.split(':var=');
  if (variancePart != null) {
    return t(key, { variance: variancePart });
  }
  return t(key);
}
