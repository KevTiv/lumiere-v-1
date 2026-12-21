'use client';

import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import type { ScalarId } from '../inventory-tab-actions';
import {
  CycleCountWizard,
  LocationHierarchyPanel,
  useQualityAlertTableConfig,
} from '../cycle-count-wizard';
import {
  STOCK_LOCATION_FILTER_KEY,
  inventoryOperationalTable,
} from '../warehouse-workspace';
import { InventoryViewLoading } from '../lib/inventory-dynamic-panels';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';

export interface UseInventoryCustomTabsOptions {
  t: TFunction;
  organizationId: number;
  operatingCompanyId: bigint;
  currentUserId: string | number | undefined;
  queries: InventoryQueriesResult;
  wizardCycleCountId: ScalarId | '';
  navigateToTab: (tab: string, filter?: { key: string; value: string }) => void;
  setAssignQualityAlertId: (id: ScalarId | null) => void;
  setSolveQualityAlertId: (id: ScalarId | null) => void;
}

export function useInventoryCustomTabs({
  t,
  organizationId,
  operatingCompanyId,
  currentUserId,
  queries,
  wizardCycleCountId,
  navigateToTab,
  setAssignQualityAlertId,
  setSolveQualityAlertId,
}: UseInventoryCustomTabsOptions) {
  const {
    cycleCountState,
    locationsRead,
    locations,
    stockQuantsRead,
    stockQuants,
    cycleCounts,
    referenceCategories,
    orgUsers,
    qualityTeams,
    lots,
    products,
    uoms,
  } = queries;

  const cycleCountLoading = cycleCountState.status === 'loading';
  const cycleCountWizardTab = useMemo(
    () => ({
      id: 'cycle-wizard',
      label: t('inventory.cycleCountWizard.tabLabel'),
      type: 'custom' as const,
      customContent: cycleCountLoading ? (
        <InventoryViewLoading />
      ) : (
        <CycleCountWizard
          key={`${organizationId}:${operatingCompanyId ?? ''}:${currentUserId ?? ''}`}
          organizationId={organizationId}
          operatingCompanyId={operatingCompanyId}
          locations={locations}
          cycleCounts={cycleCounts}
          categories={referenceCategories}
          users={orgUsers}
          teams={qualityTeams}
          lots={lots}
          products={products}
          uoms={uoms}
          initialCycleCountId={wizardCycleCountId}
        />
      ),
    }),
    [
      t,
      organizationId,
      operatingCompanyId,
      currentUserId,
      locations,
      cycleCounts,
      referenceCategories,
      orgUsers,
      qualityTeams,
      lots,
      products,
      uoms,
      wizardCycleCountId,
      cycleCountLoading,
    ],
  );

  const locationsLoading = locationsRead.state.status === 'loading';
  const locationQuants = stockQuantsRead.state.status === 'ready' ? stockQuants : undefined;
  const locationHierarchyTab = useMemo(
    () => ({
      id: 'location-tree',
      label: t('inventory.locationTree.tabLabel'),
      type: 'custom' as const,
      customContent: locationsLoading ? (
        <InventoryViewLoading />
      ) : (
        <LocationHierarchyPanel
          locations={locations}
          quants={locationQuants}
          onViewQuants={(locationId) =>
            navigateToTab('stock', {
              key: STOCK_LOCATION_FILTER_KEY,
              value: locationId,
            })
          }
        />
      ),
    }),
    [t, locations, locationsLoading, locationQuants, navigateToTab],
  );

  const qualityAlertTableConfig = useQualityAlertTableConfig({
    organizationId,
    operatingCompanyId,
    selectedCompanyId: operatingCompanyId,
    onAssignAlert: setAssignQualityAlertId,
    onSolveAlert: setSolveQualityAlertId,
  });

  const qualityAlertsTab = useMemo(
    () => ({
      id: 'quality-alerts',
      label: t('inventory.qualityAlerts.tabLabel'),
      type: 'entity' as const,
      entityConfig: inventoryOperationalTable(
        qualityAlertTableConfig,
        'quality-alerts',
        [],
        t,
      ),
    }),
    [t, qualityAlertTableConfig],
  );

  return {
    cycleCountWizardTab,
    locationHierarchyTab,
    qualityAlertsTab,
  };
}
