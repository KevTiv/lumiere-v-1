import { purchaseOrderState } from '@lumiere/erp-shared/state-registry';
import {
  isPurchaseOrderBillable,
  isPurchaseOrderConfirmed,
  isPurchaseOrderReceivable,
  type RowValueMap,
} from '@lumiere/erp-workflows';
import { isPurchaseOrderLocked } from './purchase-order-forms';

export type PurchaseOrderNextStep =
  | 'add-products'
  | 'confirm'
  | 'approval'
  | 'receive'
  | 'bill'
  | 'done'
  | 'cancelled'
  | 'locked'
  | 'unavailable';

export type PurchaseOrderHeaderPrimaryAction = 'confirm' | 'receive' | 'bill' | null;

/**
 * Presentation advice guiding Draft → Confirm → Receive goods → Create vendor bill → Done.
 * Canonical workflow actions and reducers still decide eligibility.
 */
export function purchaseOrderNextStep(
  order: RowValueMap,
  lines: readonly RowValueMap[],
  linesReady: boolean,
): PurchaseOrderNextStep {
  const state = purchaseOrderState.id(order.state);
  if (!state) return 'unavailable';
  if (state === 'Cancelled') return 'cancelled';
  if (state === 'ToApprove') return 'approval';
  if (isPurchaseOrderLocked(order) && (state === 'Draft' || state === 'Sent')) return 'locked';
  if (!linesReady) return 'unavailable';
  if (state === 'Draft' || state === 'Sent') {
    return lines.length === 0 ? 'add-products' : 'confirm';
  }
  if (isPurchaseOrderConfirmed(order)) {
    if (isPurchaseOrderReceivable(order, lines)) return 'receive';
    if (isPurchaseOrderBillable(order)) return 'bill';
    return 'done';
  }
  return 'done';
}

export const purchaseNextStepActionIds: Partial<Record<PurchaseOrderNextStep, string>> = {
  confirm: 'purchasing.order.confirm',
  bill: 'purchasing.order.create-bill',
};

/**
 * Resolves the single primary header action for a purchase order so the header never shows
 * competing filled primary buttons.
 */
export function purchaseOrderPrimaryHeaderAction(
  step: PurchaseOrderNextStep,
): PurchaseOrderHeaderPrimaryAction {
  if (step === 'confirm') return 'confirm';
  if (step === 'receive') return 'receive';
  if (step === 'bill') return 'bill';
  return null;
}
