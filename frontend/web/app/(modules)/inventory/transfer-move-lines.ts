import { variantTag } from '@lumiere/erp-workflows';
import type { CreateStockMoveParams } from '@lumiere/stdb/types';
import { toCreateStockMoveParams } from '@/lib/inventory-ext-params';
import { field, idOf, numberOf, textOf, type ReadRow } from '@/lib/row-field';

export interface DetailedOperationRow {
  id: string;
  product: string | null;
  lot: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  quantityDone: number | null;
  quantityReserved: number | null;
}

export interface MoveLineLookups {
  productNameById: ReadonlyMap<string, string>;
  locationNameById: ReadonlyMap<string, string>;
  /** Lot or serial names keyed by id. */
  lotNameById: ReadonlyMap<string, string>;
}

/** Move lines of a transfer: those pointing at the picking, plus those of its moves. */
export function moveLinesForTransfer(
  transferId: string,
  lines: ReadonlyArray<ReadRow>,
  transferMoveIds: ReadonlySet<string>,
): ReadRow[] {
  return lines.filter((line) => {
    if (idOf(line, 'pickingId') === transferId) return true;
    const moveId = idOf(line, 'moveId');
    return moveId != null && transferMoveIds.has(moveId);
  });
}

/** Done quantity falls back across the two done columns the table carries; reserved likewise. */
function firstNumber(row: ReadRow, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = numberOf(row, key);
    if (value != null) return value;
  }
  return null;
}

/**
 * Rows for the "Detailed operations" tab. Names that cannot be resolved stay empty (the embedded
 * location names on the line are used as a fallback); raw ids are never shown.
 */
export function detailedOperationRows(lines: ReadonlyArray<ReadRow>, lookups: MoveLineLookups): DetailedOperationRow[] {
  const named = (map: ReadonlyMap<string, string>, id: string | null) => (id != null ? (map.get(id) ?? null) : null);
  return lines.map((line) => ({
    id: String(field(line, 'id')),
    product: named(lookups.productNameById, idOf(line, 'productId')),
    lot: named(lookups.lotNameById, idOf(line, 'lotId') ?? idOf(line, 'displayLotId')),
    fromLocation: named(lookups.locationNameById, idOf(line, 'locationId')) ?? textOf(line, 'locationIdName'),
    toLocation: named(lookups.locationNameById, idOf(line, 'locationDestId')) ?? textOf(line, 'locationDestIdName'),
    quantityDone: firstNumber(line, ['qtyDone', 'quantityDone']),
    quantityReserved: firstNumber(line, ['reservedUomQty', 'reservedQty']),
  }));
}

export interface BuildTransferLineMoveInput {
  companyId: bigint;
  transfer: ReadRow;
  productId: unknown;
  quantity: unknown;
  productUom?: unknown;
  products: ReadonlyArray<ReadRow>;
}

/**
 * Build a validated `CreateStockMoveParams` payload for adding a product line
 * to a draft transfer (stock picking).
 */
export function buildTransferLineMoveParams(
  input: BuildTransferLineMoveInput,
): CreateStockMoveParams {
  const state = variantTag(field(input.transfer, 'state')).toLowerCase();
  if (state !== 'draft') {
    throw new Error('Products can only be added while a transfer is in draft.');
  }
  const pickingId = idOf(input.transfer, 'id');
  const locationId = idOf(input.transfer, 'locationId');
  const locationDestId = idOf(input.transfer, 'locationDestId');
  if (!pickingId || !locationId || !locationDestId) {
    throw new Error('Transfer is missing required source or destination locations.');
  }
  const productIdStr =
    input.productId != null && String(input.productId).trim() !== ''
      ? String(input.productId).trim()
      : null;
  if (!productIdStr) {
    throw new Error('Select a product to add to this transfer.');
  }
  const product = input.products.find((row) => idOf(row, 'id') === productIdStr);
  if (!product) {
    throw new Error('Selected product is no longer available.');
  }
  const qty = Number(input.quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Enter a quantity greater than zero.');
  }
  const requestedUom =
    input.productUom != null && String(input.productUom).trim() !== ''
      ? String(input.productUom).trim()
      : null;
  const resolvedUom = requestedUom ?? idOf(product, 'uomId') ?? idOf(product, 'uomPoId');
  if (!resolvedUom) {
    throw new Error('Select a unit of measure for this product.');
  }
  const pickingTypeId = idOf(input.transfer, 'pickingTypeId');
  const productName = textOf(product, 'name') ?? `Product #${productIdStr}`;
  const origin = textOf(input.transfer, 'origin') ?? textOf(input.transfer, 'name') ?? undefined;
  return toCreateStockMoveParams({
    companyId: input.companyId,
    name: productName,
    productId: productIdStr,
    productUom: resolvedUom,
    quantity: qty,
    locationId,
    locationDestId,
    pickingId,
    pickingTypeId: pickingTypeId ?? undefined,
    origin,
  });
}
