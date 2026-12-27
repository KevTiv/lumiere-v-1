import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { entityEnumTag, entityScalarText, getRowField, unwrapEntityValue } from '@lumiere/ui/lib/entity-row-values';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';

export const CATALOG_QUALITY_REVIEW_PARAM = 'reviewDataQuality';

const MAX_CATALOG_ROWS = 500;
const MAX_FINDINGS = 60;

type CatalogProduct = {
  id: string;
  name: string;
  sku: string | null | undefined;
  category: string | null;
  unit: string | null;
  active: boolean | undefined;
  identityGroup: string | null;
  nameTokens: string[];
};

export type CatalogFinding = {
  kind: 'duplicate-sku' | 'similar-name' | 'historical-sku' | 'missing-sku';
  products: readonly CatalogProduct[];
};

export function catalogQualityReviewHref(
  search: string,
  open: boolean,
  basePath = '/products',
): string {
  const params = new URLSearchParams(search);
  if (open) {
    if (basePath === '/products') {
      params.delete('tab');
    } else {
      params.set('tab', 'products');
    }
    params.set(CATALOG_QUALITY_REVIEW_PARAM, '1');
  } else {
    params.delete(CATALOG_QUALITY_REVIEW_PARAM);
  }
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

export function catalogQualityProductId(value: unknown): string | undefined {
  const id = parseStrictU64(value);
  return id && id > 0n ? String(id) : undefined;
}

function normalizedNameTokens(name: string): string[] {
  return name.length <= 160
    ? (name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []).sort()
    : [];
}

function productForReview(row: EntityRow, organizationId: bigint): CatalogProduct | undefined {
  const id = catalogQualityProductId(row.id);
  const rowOrg = getRowField(row, 'organizationId');
  if (!id || (rowOrg !== undefined && catalogQualityProductId(rowOrg) !== String(organizationId))) return;

  const name = entityScalarText(row.name);
  if (!name) return;

  const rawSku = unwrapEntityValue(getRowField(row, 'defaultCode'));
  const sku = typeof rawSku === 'string' ? rawSku.trim() || null : rawSku === null ? null : undefined;
  const categoryId = catalogQualityProductId(getRowField(row, 'categId'));
  const unitId = catalogQualityProductId(getRowField(row, 'uomId'));
  const type = entityEnumTag(getRowField(row, 'type')) ?? entityEnumTag(getRowField(row, 'type_'));
  const active = unwrapEntityValue(row.active);
  return {
    id,
    name,
    sku,
    category: entityScalarText(row.categoryName),
    unit: entityScalarText(row.unitName),
    active: typeof active === 'boolean' ? active : undefined,
    identityGroup: categoryId && unitId && type ? `${categoryId}:${unitId}:${type.toLowerCase()}` : null,
    nameTokens: normalizedNameTokens(name),
  };
}

function oneTypo(left: string, right: string): boolean {
  if (!/^\p{L}+$/u.test(left) || !/^\p{L}+$/u.test(right)) return false;
  const leftLetters = [...left];
  const rightLetters = [...right];
  const delta = leftLetters.length - rightLetters.length;
  if (Math.min(leftLetters.length, rightLetters.length) < 4 || Math.abs(delta) > 1) return false;
  const offset = leftLetters.findIndex((letter, index) => letter !== rightLetters[index]);
  if (offset === -1) return delta !== 0;
  const tail = (letters: string[], skipped = 0) => letters.slice(offset + skipped).join('');
  if (delta < 0) return tail(leftLetters) === tail(rightLetters, 1);
  if (delta > 0) return tail(leftLetters, 1) === tail(rightLetters);
  return tail(leftLetters, 1) === tail(rightLetters, 1)
    || (leftLetters[offset] === rightLetters[offset + 1]
      && leftLetters[offset + 1] === rightLetters[offset] && tail(leftLetters, 2) === tail(rightLetters, 2));
}

function possiblySameName(left: string[], right: string[]): boolean {
  if (left.length === 0 || left.length !== right.length) return false;
  const index = left.findIndex((token, position) => token !== right[position]);
  if (index === -1) return true;
  return left.length > 1 && left.slice(index + 1).every((token, position) => token === right[index + position + 1])
    && oneTypo(left[index]!, right[index]!);
}

export function scanCatalogQuality(
  rows: readonly EntityRow[],
  organizationId: bigint,
  selectedIds: readonly string[] = [],
) {
  const selected = new Set(selectedIds);
  const catalog = new Map<string, CatalogProduct>();
  const ambiguousIds = new Set<string>();
  for (const row of rows) {
    const product = productForReview(row, organizationId);
    if (!product || ambiguousIds.has(product.id)) continue;
    if (catalog.has(product.id)) {
      catalog.delete(product.id);
      ambiguousIds.add(product.id);
    } else {
      catalog.set(product.id, product);
    }
  }
  const catalogProducts = [...catalog.values()];
  const selectedProducts = catalogProducts.filter((product) => selected.has(product.id));
  const scannedProducts = [
    ...selectedProducts,
    ...catalogProducts.filter((product) => !selected.has(product.id)),
  ].slice(0, MAX_CATALOG_ROWS);
  const findings: CatalogFinding[] = [];
  let findingCount = 0;
  const addFinding = (kind: CatalogFinding['kind'], products: readonly CatalogProduct[]) => {
    if (selected.size > 0 && !products.some((product) => selected.has(product.id))) return;
    findingCount += 1;
    if (findings.length < MAX_FINDINGS) findings.push({ kind, products });
  };
  const bySku = new Map<string, CatalogProduct[]>();
  const byIdentityGroup = new Map<string, CatalogProduct[]>();
  for (const product of scannedProducts) {
    if (product.sku) {
      const sku = product.sku.toUpperCase();
      const group = bySku.get(sku);
      if (group) group.push(product);
      else bySku.set(sku, [product]);
    }
    if (product.identityGroup) {
      const group = byIdentityGroup.get(product.identityGroup);
      if (group) group.push(product);
      else byIdentityGroup.set(product.identityGroup, [product]);
    }
  }
  for (const [sku, group] of bySku) {
    if (group.length > 1 && !sku.startsWith('HIST-')) addFinding('duplicate-sku', group);
  }
  for (const group of byIdentityGroup.values()) {
    for (const [index, product] of group.entries()) {
      for (const other of group.slice(index + 1)) {
        if (possiblySameName(product.nameTokens, other.nameTokens)) addFinding('similar-name', [product, other]);
      }
    }
  }
  for (const product of scannedProducts) {
    if (product.sku?.toUpperCase().startsWith('HIST-')) addFinding('historical-sku', [product]);
    else if (product.sku === null) addFinding('missing-sku', [product]);
  }
  return {
    findings,
    findingCount,
    scannedCount: scannedProducts.length,
    selectedCount: selectedProducts.length,
    partial: scannedProducts.length < catalogProducts.length || catalogProducts.length < rows.length,
  };
}
