'use client';

import dynamic from 'next/dynamic';
import { useTranslation } from '@lumiere/i18n';
import { Skeleton } from '@lumiere/ui/components/skeleton';

export function InventoryViewLoading() {
  const { t } = useTranslation();
  return (
    <div role="status" className="space-y-(--section-gap)">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton aria-hidden="true" className="h-6 w-48" />
      <Skeleton aria-hidden="true" className="h-40 w-full" />
    </div>
  );
}

export const StockAvailabilityPanel = dynamic(
  () => import('../stock-availability-panel').then((module) => module.StockAvailabilityPanel),
  { loading: InventoryViewLoading },
);

export const ProductPerformancePanel = dynamic(
  () => import('../product-performance-panel').then((module) => module.ProductPerformancePanel),
  { loading: InventoryViewLoading },
);

// WarehouseViewer uses Three.js — must be loaded client-side only, imported directly to avoid SSR barrel evaluation
export const WarehouseViewer = dynamic(
  () => import('@lumiere/ui/stock-3d/warehouse-viewer'),
  {
    ssr: false,
    loading: InventoryViewLoading,
  },
);
