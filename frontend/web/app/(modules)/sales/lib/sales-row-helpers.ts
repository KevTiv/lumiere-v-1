import { getRowField } from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui';
import type {
  SaleOrder,
  SaleOrderLine,
  ProductPricelist,
  ProductPricelistItem,
  StockPickingBatch,
  DeliveryCarrier,
  DeliveryPriceRule,
  ShippingMethod,
  PosPaymentMethod,
  PosLoyaltyProgram,
  PosLoyaltyCard,
  ReturnOrder,
  ReturnOrderLine,
} from '@lumiere/query-hooks/hooks/sales';
import type { StockPicking } from '@lumiere/stdb/types';
import type { Contact } from '@lumiere/query-hooks/hooks/crm';
import { enumTag } from '@/lib/accounting-post-draft';

export interface SalesClientProps {
  initialOrders?: SaleOrder[];
  initialOrderLines?: SaleOrderLine[];
  initialPricelists?: ProductPricelist[];
  initialPricelistItems?: ProductPricelistItem[];
  initialDeliveries?: StockPickingBatch[];
  initialDeliveryCarriers?: DeliveryCarrier[];
  initialDeliveryPriceRules?: DeliveryPriceRule[];
  initialShippingMethods?: ShippingMethod[];
  initialPosPaymentMethods?: PosPaymentMethod[];
  initialLoyaltyPrograms?: PosLoyaltyProgram[];
  initialLoyaltyCards?: PosLoyaltyCard[];
  initialContacts?: Contact[];
  initialStockPickings?: StockPicking[];
  initialReturnOrders?: ReturnOrder[];
  initialReturnOrderLines?: ReturnOrderLine[];
  organizationId?: number;
}

export type SalesClientLoadedProps = Omit<SalesClientProps, 'organizationId'> & {
  organizationId: number;
};

export type SalesCsvImportKind = 'order' | 'orderLine';

export interface SalesQuotationDocumentTarget {
  orderId: string;
  companyId: number;
  identity: string;
}

export const INLINE_ERROR_TRANSITIONS: ReadonlySet<string> = new Set([
  'sales.order.create-invoice',
  'sales.return.create-credit-note',
  'sales.order.update',
  'sales.order-line.create',
  'sales.order-line.update',
  'inventory.picking.partial-validate',
  'inventory.picking.cancel',
  'sales.return.create',
]);

export function deliveryBatchState(row: EntityRow): string {
  const v = row.state;
  if (v != null && typeof v === 'object' && 'tag' in v)
    return String((v as { tag: string }).tag);
  return String(v ?? '');
}

export function moveTypeTag(row: EntityRow): string {
  return enumTag(row.moveType ?? row.move_type);
}

export function pickingIsReturn(row: EntityRow): boolean {
  return row.isReturn === true || row.is_return === true;
}

export function pickingIsFulfillment(row: EntityRow): boolean {
  if (pickingIsReturn(row)) return false;
  if (row.saleId != null || row.sale_id != null) return true;
  const code = String(row.pickingCode ?? row.picking_code ?? '').toLowerCase();
  return code === 'outgoing';
}

export function pickingRowId(row: EntityRow): string | number | bigint | null {
  const id = getRowField(row, 'id');
  if (id == null) return null;
  if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') return id;
  return String(id);
}

export function stockMoveState(row: EntityRow): string {
  return enumTag(getRowField(row, 'state')).toLowerCase();
}

export function stockMovePickingId(row: EntityRow): string | null {
  const pid = row.pickingId ?? row.picking_id;
  return pid == null ? null : String(pid);
}

export function returnOrderRowId(row: EntityRow): string | null {
  const id = getRowField(row, 'id');
  return id == null ? null : String(id);
}
