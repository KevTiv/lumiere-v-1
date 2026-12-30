'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useTranslation } from '@lumiere/i18n';
import { Badge } from '@lumiere/ui/components/badge';
import { Button } from '@lumiere/ui/components/button';
import { Dialog, DialogDescription, DialogTitle } from '@lumiere/ui/components/dialog';
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from '@lumiere/ui/components/erp-modal';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { historyRecordHref } from '@/lib/history-record-href';
import { scanCatalogQuality } from './catalog-quality-review';

const MAX_GROUP_RECORDS = 20;

export function CatalogQualityReviewDialog({
  organizationId,
  rows,
  selectedIds,
  onClose,
}: {
  organizationId: bigint;
  rows: readonly EntityRow[];
  selectedIds: readonly string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const review = useMemo(
    () => scanCatalogQuality(rows, organizationId, selectedIds),
    [rows, organizationId, selectedIds],
  );
  const titles = {
    'duplicate-sku': t('inventory.catalogReview.duplicateSku', { defaultValue: 'Shared SKU' }),
    'similar-name': t('inventory.catalogReview.similarName', { defaultValue: 'Possible duplicate' }),
    'historical-sku': t('inventory.catalogReview.historicalSku', { defaultValue: 'Historical SKU' }),
    'missing-sku': t('inventory.catalogReview.missingSku', { defaultValue: 'Missing SKU' }),
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <ErpModalContent size="review">
        <ErpModalHeader>
          <DialogTitle>{t('inventory.catalogReview.title', { defaultValue: 'Review data quality' })}</DialogTitle>
          <DialogDescription>
            {t('inventory.catalogReview.description', { defaultValue: 'Check SKU and product identity before editing the catalog. Similar names need confirmation of the product, variant, and unit.' })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody spacing="compact">
          <p role="status" className="text-muted-foreground">
            {selectedIds.length > 0
              ? t('inventory.catalogReview.selectedScope', { defaultValue: '{{selected}} selected · {{scanned}} products checked', selected: review.selectedCount, scanned: review.scannedCount })
              : t('inventory.catalogReview.scope', { defaultValue: '{{scanned}} products checked', scanned: review.scannedCount })}
            {review.partial && (
              <> · {t('inventory.catalogReview.partial', { defaultValue: 'Partial catalog scan' })}</>
            )}
          </p>
          {review.findingCount === 0 ? (
            <p>{t('inventory.catalogReview.empty', { defaultValue: 'No SKU or product identity issues found in the scanned records.' })}</p>
          ) : (
            <ul className="space-y-2">
              {review.findings.map((finding) => (
                <li key={`${finding.kind}:${finding.products[0]?.id}:${finding.products[1]?.id}`} className="space-y-2 rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding)">
                  <h3 className="text-sm font-semibold">{titles[finding.kind]}</h3>
                  <ul className="divide-y">
                    {finding.products.slice(0, MAX_GROUP_RECORDS).map((product) => {
                      const href = historyRecordHref('product', product.id);
                      return (
                        <li key={product.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5">
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                            {href ? <Link href={href} className="font-medium text-primary underline-offset-4 hover:underline">{product.name}</Link> : product.name}
                            <span className="text-xs text-muted-foreground">#{product.id}</span>
                            {product.active === false && <Badge variant="outline">{t('common.inactive')}</Badge>}
                          </div>
                          <span className="text-xs text-muted-foreground">
                            {[product.sku, product.category, product.unit].filter(Boolean).join(' · ')}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {finding.products.length > MAX_GROUP_RECORDS && (
                    <p className="text-xs text-muted-foreground">
                      {t('inventory.catalogReview.moreProducts', { defaultValue: '{{count}} more products with this SKU', count: finding.products.length - MAX_GROUP_RECORDS })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {review.findingCount > review.findings.length && (
            <p className="text-muted-foreground">
              {t('inventory.catalogReview.findingLimit', { defaultValue: 'Showing {{shown}} of {{total}} findings. Select specific products to narrow the review.', shown: review.findings.length, total: review.findingCount })}
            </p>
          )}
        </ErpModalBody>
        <ErpModalFooter>
          <Button variant="outline" onClick={onClose}>{t('common.close')}</Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  );
}
