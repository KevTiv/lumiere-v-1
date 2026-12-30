'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
import {
  EntityLabelsProvider,
  ImportAssistantWizard,
  MissingOrganization,
  buildModuleTabHref,
  saleOrdersTableConfig,
  useFormDialog,
  useRBAC,
  type EntityRow,
  type EntityTableConfig,
  type FormConfig,
  type ModuleConfig,
  type TimeRangeValue,
} from '@lumiere/ui';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import { useRuntimeListConfig } from '@lumiere/ui/forms';
import { saleOrderListFieldAliases } from '@lumiere/ui/lib/sales-entity-configs';
import { moduleWorkBoardTabId } from '@lumiere/ui/lib/module-types';
import { resolveRuntimeFormRoleId } from '@lumiere/ui/lib/runtime-form-role';
import { mergeModuleStates, moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { resolveModuleHistoryFilter } from '@lumiere/ui/lib/module-history-filter';
import type { SaleOrderStateId } from '@lumiere/erp-shared/state-registry';
import {
  SALE_ORDER_IMPORT_BUNDLE,
  buildOrderIdMapFromSaleOrders,
  type SaleOrderLinkRow,
} from '@lumiere/erp-shared/csv-import-bundles';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import { fetchQueryList } from '@lumiere/query-hooks/http';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { salesModuleConfig } from '@/lib/module-dashboard-configs';
import { useSalesModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { useCompanyHandoff } from '@/lib/use-company-handoff';
import { moduleBackfillEmptyHref, moduleBackfillTabs } from '@/lib/module-backfill-navigation';
import { listRouteFromQuery, recordHrefWithListRoute } from '@/lib/record-list-route';
import { chatterTargetFromRow, type ChatterTarget } from '@/lib/record-chatter';
import { useModuleTab } from '@/hooks/use-module-tab';
import { useModuleFilters } from '@/hooks/use-module-filters';
import { ModuleBackfillRecords, useCanReadModuleBackfill } from '../../../components/module-backfill-records';
import { ModuleWorkView } from '../../../components/work-board/module-work-view';
import { CompanyModuleInsights } from '../../../components/module-insights';
import { PostedActivityInsights } from '../../../components/posted-activity-insights';
import { RecordCreationRecovery } from '../../../components/record-creation-recovery';
import { useOperationalDay } from '../../../components/operational-followups';
import { legacyOrderFilterHref } from './sale-order-navigation';
import { customerActivity } from './customer-activity';
import { OrderSummaryNotices } from './order-summary-notices';
import { salesProjectedCustomFieldTypes } from './sale-order-custom-columns';
import { saleOrderRecordHref } from './sale-order-record';
import {
  type SalesClientLoadedProps,
  type SalesClientProps,
  type SalesCsvImportKind,
  type SalesQuotationDocumentTarget,
} from './lib/sales-row-helpers';
import { submitSalesForm } from './lib/sales-form-submit';
import { useSalesData } from './hooks/use-sales-data';
import { useSalesForms } from './hooks/use-sales-forms';
import { useSalesOpsPrompts } from './hooks/use-sales-ops-prompts';
import { useSalesDashboardSections } from './tabs/use-sales-dashboard-sections';
import { useSalesEntityConfigs } from './tabs/use-sales-entity-configs';
import { useSalesModuleTabs } from './tabs/use-sales-module-tabs';
import { useSalesTableData } from './hooks/use-sales-table-data';
import { SalesDialogs } from './dialogs/sales-dialogs';

export function SalesClient(props: SalesClientProps) {
  const { t } = useTranslation();
  const switchingCompany = useCompanyHandoff();
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  if (switchingCompany) return <PageSkeleton kind="workspace" aria-label={t('common.loading')} />;
  return <SalesClientLoaded {...props} organizationId={props.organizationId} />;
}

function SalesClientLoaded(props: SalesClientLoadedProps) {
  const { organizationId } = props;
  useSalesModuleSubscription();
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const ordersHref = buildModuleTabHref('sales', 'orders');
  const orderQuery = searchParams.toString();
  useEffect(() => {
    const destination = legacyOrderFilterHref(orderQuery);
    if (destination) router.replace(destination, { scroll: false });
  }, [orderQuery, router]);
  const ordersReturnHref = listRouteFromQuery(ordersHref, orderQuery);
  const orderHref = useCallback(
    (order: Parameters<typeof saleOrderRecordHref>[0]) => {
      const href = saleOrderRecordHref(order);
      return (
        href &&
        recordHrefWithListRoute(
          href,
          ordersReturnHref === ordersHref ? undefined : ordersReturnHref,
        )
      );
    },
    [ordersHref, ordersReturnHref],
  );
  const { currentUser, permissionsReady, checkPermission } = useRBAC();
  const documentSession = useErpSession();
  const canPreviewQuotation =
    permissionsReady === true &&
    currentUser?.id === documentSession.identity &&
    documentSession.activeCompanyReady === true &&
    documentSession.organizationId === organizationId &&
    typeof documentSession.activeCompanyId === 'number' &&
    documentSession.companyIds?.includes(documentSession.activeCompanyId) === true &&
    checkPermission('document_template', 'read').allowed &&
    checkPermission('sale_order', 'read').allowed;

  const [quotationDocument, setQuotationDocument] =
    useState<SalesQuotationDocumentTarget | null>(null);
  const runtimeRoleId = resolveRuntimeFormRoleId(currentUser?.roles);
  const { orgId } = orgBigInts(organizationId);
  const { askForm, cancelForm, formDialog } = useFormDialog();
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;

  const saleOrdersTableRuntime = useRuntimeListConfig({
    base: saleOrdersTableConfig(t, {
      formatSaleOrderDisplayName: saleOrderPrimaryLabel,
      recordHref: orderHref,
    }).view as EntityTableConfig,
    moduleId: 'sales',
    formId: 'new-sale-order',
    organizationId,
    roleId: runtimeRoleId,
    listViewKey: `list-filters:sales:orders:${organizationId}`,
    fieldAliases: saleOrderListFieldAliases,
    projectedCustomFieldTypes: salesProjectedCustomFieldTypes,
  });

  const [quickActionForm, setQuickActionForm] = useState<{
    form: FormConfig;
    action: string;
  } | null>(null);
  const [csvKind, setCsvKind] = useState<SalesCsvImportKind | null>(null);
  const [chatterTarget, setChatterTarget] = useState<ChatterTarget | null>(null);
  const [partialDeliveryPicking, setPartialDeliveryPicking] = useState<EntityRow | null>(null);
  const [partialDeliveryError, setPartialDeliveryError] = useState<string | null>(null);
  const [cancelPickingTarget, setCancelPickingTarget] = useState<EntityRow | null>(null);
  const [cancelPickingError, setCancelPickingError] = useState<string | null>(null);
  const [selectedReturnOrderId, setSelectedReturnOrderId] = useState<string | null>(null);
  const [dashboardTimeRange, setDashboardTimeRange] = useState<TimeRangeValue>('30d');
  const [creditReturnOrderId, setCreditReturnOrderId] = useState<bigint | null>(null);
  const [creditReturnOrderError, setCreditReturnOrderError] = useState<string | null>(null);
  const [openReturnForm, setOpenReturnForm] = useState(false);
  const [createReturnError, setCreateReturnError] = useState<string | null>(null);
  const [savedQuotationNotice, setSavedQuotationNotice] = useState(false);

  const onImportOrderCsv = useCallback(() => setCsvKind('order'), []);
  const onImportOrderLineCsv = useCallback(() => setCsvKind('orderLine'), []);

  const canReadBackfill = useCanReadModuleBackfill(organizationId);
  const moduleConfig = useMemo((): ModuleConfig => {
    const config = salesModuleConfig(t);
    if (!canReadBackfill) return config;
    return {
      ...config,
      tabs: [
        ...config.tabs,
        {
          id: moduleBackfillTabs.sales,
          label: t('moduleRecords.sales'),
          type: 'custom',
          customContent: <ModuleBackfillRecords organizationId={organizationId} module="sales" />,
        },
        {
          id: moduleBackfillTabs.shop_sales,
          label: t('moduleRecords.shopSales'),
          type: 'custom',
          customContent: (
            <ModuleBackfillRecords organizationId={organizationId} module="shop_sales" />
          ),
        },
      ],
    };
  }, [canReadBackfill, organizationId, t]);

  const salesTabIds = useMemo(() => {
    const workTabId = moduleWorkBoardTabId(moduleConfig);
    return [...moduleConfig.tabs.map((tab) => tab.id), ...(workTabId ? [workTabId] : [])];
  }, [moduleConfig]);
  const { activeTab, setActiveTab } = useModuleTab(
    moduleConfig.defaultTab ?? 'dashboard',
    salesTabIds,
  );
  const urlFilters = useModuleFilters();

  const orderFieldCompany =
    permissionsReady === true &&
    documentSession.identity &&
    currentUser?.id === documentSession.identity &&
    documentSession.organizationId === organizationId &&
    documentSession.activeCompanyReady &&
    typeof documentSession.activeCompanyId === 'number' &&
    documentSession.companyIds?.includes(documentSession.activeCompanyId) &&
    checkPermission('sale_order', 'read').allowed
      ? String(documentSession.activeCompanyId)
      : undefined;

  const salesData = useSalesData({
    props,
    orgId,
    operatingCompanyId,
    activeTab,
    orderFieldCompany,
    identity: documentSession.identity,
    roles: currentUser?.roles,
  });

  const salesForms = useSalesForms({
    salesData,
    orgId,
    operatingCompanyId,
    csvKind,
  });

  const opsPrompts = useSalesOpsPrompts({
    askForm,
    operatingCompanyId,
    salesData,
    partnerFieldOptions: salesForms.partnerFieldOptions,
  });

  const navigateToOrdersByState = useCallback(
    (state: SaleOrderStateId) => {
      router.push(buildModuleTabHref('sales', 'orders', { state }));
    },
    [router],
  );

  const navigateToSalesTab = useCallback(
    (tab: string, filters?: Record<string, string>) => {
      router.push(buildModuleTabHref('sales', tab, filters));
    },
    [router],
  );

  const pushRoute = useCallback((href: string) => router.push(href), [router]);
  const replaceRoute = useCallback(
    (href: string) => router.replace(href, { scroll: false }),
    [router],
  );

  const openCreateSaleOrder = useCallback(
    () => setQuickActionForm({ form: salesForms.saleOrderFormConfig, action: 'createSaleOrder' }),
    [salesForms.saleOrderFormConfig],
  );

  const orderPeriod = searchParams.get('period');
  const orderTimeZone = searchParams.get('periodTimeZone') ?? 'UTC';
  const orderHistory = useMemo(
    () => resolveModuleHistoryFilter('sales', 'orders', orderPeriod, { timeZone: orderTimeZone }),
    [orderPeriod, orderTimeZone],
  );
  const activityAllowed =
    salesData.orderFieldsEnabled &&
    operatingCompanyId > 0n &&
    orderFieldCompany === String(operatingCompanyId);
  const canReadLines =
    activityAllowed &&
    salesData.orderLinesRead.state.status === 'ready' &&
    checkPermission('sale_order_line', 'read').allowed;
  const canReadContacts =
    activityAllowed &&
    salesData.contactsRead.state.status === 'ready' &&
    checkPermission('contact', 'read').allowed;
  const operationalDay = useOperationalDay();
  const activity = useMemo(
    () =>
      activityAllowed
        ? customerActivity(
            {
              orgId,
              companyId: operatingCompanyId,
              history: orderHistory,
              orders: salesData.orders,
              lines: canReadLines ? salesData.orderLines : null,
              contacts: canReadContacts ? salesData.contacts : [],
            },
            Date.now(),
          )
        : null,
    [
      activityAllowed,
      orgId,
      operatingCompanyId,
      orderHistory,
      salesData.orders,
      canReadLines,
      salesData.orderLines,
      canReadContacts,
      salesData.contacts,
      operationalDay,
    ],
  );
  const orderSummaryHref = moduleBackfillEmptyHref('sales', {
    canRead: canReadBackfill,
    status: salesData.ordersRead.state.status,
    nativeRowCount: salesData.orders.length,
    history: orderHistory,
  });

  const liveSections = useSalesDashboardSections({
    moduleConfig,
    dashboardTimeRange,
    salesData,
    salesForms,
    opsPrompts,
    setQuickActionForm,
    pushRoute,
    navigateToOrdersByState,
    navigateToSalesTab,
  });

  const entityConfigs = useSalesEntityConfigs({
    organizationId,
    orgId,
    operatingCompanyId,
    activeCompanyId: documentSession.activeCompanyId,
    identity: documentSession.identity,
    canPreviewQuotation,
    saleOrdersTableRuntime,
    orderSummaryHref,
    orderHref,
    openCreateSaleOrder,
    onImportOrderCsv,
    setQuotationDocument,
    setPartialDeliveryPicking,
    setPartialDeliveryError,
    setCancelPickingTarget,
    setCancelPickingError,
    setCreditReturnOrderId,
    setCreditReturnOrderError,
    salesData,
    salesForms,
  });

  const config = useSalesModuleTabs({
    moduleConfig,
    liveSections,
    organizationId,
    orgId,
    operatingCompanyId,
    currentUserId: currentUser?.id,
    urlFilters,
    activityAllowed,
    activity,
    canReadLines,
    selectedReturnOrderId,
    orderHref,
    pushRoute,
    navigateToSalesTab,
    onImportOrderLineCsv,
    setQuickActionForm,
    setOpenReturnForm,
    setSelectedReturnOrderId,
    setChatterTarget,
    salesData,
    salesForms,
    opsPrompts,
    entityConfigs,
  });

  const { data, kpiStrips } = useSalesTableData({
    orgId,
    operatingCompanyId,
    orderFieldCompany,
    orderQuery,
    orderHistory,
    activity,
    canReadLines,
    replaceRoute,
    salesData,
    salesForms,
  });

  const quickActionUsable =
    quickActionForm == null || salesData.tabUsable(salesData.actionTabs[quickActionForm.action]);
  const csvSourceState =
    csvKind == null ? undefined : salesData.dataState[csvKind === 'order' ? 'ops' : 'order-lines'];
  const chatterUsable = chatterTarget == null || salesData.tabUsable(activeTab);
  const fulfillmentUsable = salesData.tabUsable('fulfillment');
  const returnsUsable = salesData.tabUsable('returns');
  const opsUsable = salesData.tabUsable('ops');

  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!quickActionUsable) setQuickActionForm(null);
    if (!chatterUsable) setChatterTarget(null);
    if (!fulfillmentUsable) {
      setPartialDeliveryPicking(null);
      setCancelPickingTarget(null);
    }
    if (!returnsUsable) {
      setOpenReturnForm(false);
      setCreditReturnOrderId(null);
      setSelectedReturnOrderId(null);
    }
    if (!opsUsable) cancelForm();
  }, [quickActionUsable, chatterUsable, fulfillmentUsable, returnsUsable, opsUsable, cancelForm]);

  const handleFormSubmit = async (
    tabId: string,
    action: string,
    formData: FormValues,
    onActivationSaved?: (recordId: string) => void,
  ) => {
    await submitSalesForm(
      {
        t,
        organizationId,
        operatingCompanyId,
        salesData,
        salesForms,
        pushRoute,
        navigateToSalesTab,
        onSavedQuotationWithoutId: () => setSavedQuotationNotice(true),
      },
      tabId,
      action,
      formData,
      onActivationSaved,
    );
  };

  return (
    <EntityLabelsProvider value={salesForms.entityLabels}>
      <RecordCreationRecovery
        organizationId={orgId}
        companyId={operatingCompanyId}
        refreshKey={salesData.isFormMutationPending}
        models={[
          {
            model: 'sale_order',
            canRead:
              permissionsReady === true &&
              checkPermission('sale_order', 'read').allowed &&
              salesData.ordersRead.state.status === 'ready',
          },
        ]}
      />
      {savedQuotationNotice && (
        <p
          role="status"
          className="mb-(--section-gap) rounded-(--panel-radius) border border-border bg-card px-4 py-3 text-sm text-foreground"
        >
          {t('sales.workspace.savedOpenQuotation', {
            defaultValue: 'Quotation saved. Open it from Quotations & orders to add products.',
          })}
        </p>
      )}
      {activeTab === 'orders' && salesData.ordersRead.state.status === 'ready' ? (
        <div className="empty:hidden [&:not(:empty)]:mb-3">
          <OrderSummaryNotices
            lines={salesData.orderLinesRead.state}
            transfers={salesData.stockPickingsRead.state}
            invoices={salesData.accountMovesRead.state}
            customFields={salesData.orderFieldsState}
          />
        </div>
      ) : null}
      <ModuleWorkView
        organizationId={organizationId}
        quickCreate={{
          companyId: operatingCompanyId,
          readiness: mergeModuleStates([salesData.contactsRead.state, salesForms.priceChoicesState]),
        }}
        assistantFormBlocked={
          quickActionForm !== null ||
          partialDeliveryPicking !== null ||
          cancelPickingTarget !== null ||
          creditReturnOrderId !== null ||
          openReturnForm ||
          chatterTarget !== null
        }
        config={config}
        dashboardCompositionOwned
        dashboardContent={
          <div className="space-y-(--group-gap)">
            {operatingCompanyId ? (
              <PostedActivityInsights
                organizationId={organizationId}
                companyId={operatingCompanyId}
                salesOnly
              />
            ) : null}
            <CompanyModuleInsights
              input={{
                module: 'sales',
                organizationId,
                companyId: operatingCompanyId,
                records: { rows: salesData.orders, state: salesData.ordersRead.state },
                currencies: {
                  rows: salesData.currencies,
                  state: moduleQueryState(salesData.currenciesQuery),
                },
              }}
              sections={liveSections}
            />
          </div>
        }
        data={data}
        dataLoading={{ orders: salesData.ordersLoading }}
        dataState={salesData.dataState}
        kpiStrips={kpiStrips}
        onFormSubmit={handleFormSubmit}
        isPending={salesData.isFormMutationPending}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        dashboardTimeRange={dashboardTimeRange}
        onDashboardTimeRangeChange={setDashboardTimeRange}
        urlFilters={urlFilters}
        runtimeForms={{
          organizationId,
          roleId: runtimeRoleId,
        }}
        onRowClick={(tabId, row) => {
          const target = chatterTargetFromRow('sales', tabId, row);
          if (target) setChatterTarget(target);
        }}
      />
      {csvKind === 'order' ? (
        <ImportAssistantWizard
          sourceState={csvSourceState}
          key="order-assistant"
          open
          organizationId={organizationId}
          onOpenChange={(open) => !open && setCsvKind(null)}
          targetEntity="sale_order"
          importBundle={SALE_ORDER_IMPORT_BUNDLE}
          title={t('sales.csvImport.ordersTitle')}
          isImportPending={
            salesData.importSaleOrderCsv.isPending || salesData.importSaleOrderLineCsv.isPending
          }
          onImport={async (csvData) => {
            await salesData.importSaleOrderCsv.mutateAsync(csvData);
          }}
          onImportLines={async (lineCsv) => {
            await salesData.importSaleOrderLineCsv.mutateAsync(lineCsv);
          }}
          resolveOrderIds={async (refs) => {
            const orders = (await fetchQueryList(
              '/api/query/sale-orders',
              'Failed to fetch sale orders',
            )) as unknown as SaleOrderLinkRow[];
            return buildOrderIdMapFromSaleOrders(orders, refs);
          }}
        />
      ) : null}
      <SalesDialogs
        organizationId={organizationId}
        orgId={orgId}
        operatingCompanyId={operatingCompanyId}
        runtimeRoleId={runtimeRoleId}
        salesData={salesData}
        salesForms={salesForms}
        chatterTarget={chatterTarget}
        chatterUsable={chatterUsable}
        setChatterTarget={setChatterTarget}
        quickActionForm={quickActionForm}
        quickActionUsable={quickActionUsable}
        setQuickActionForm={setQuickActionForm}
        handleFormSubmit={handleFormSubmit}
        csvKind={csvKind}
        csvSourceState={csvSourceState}
        setCsvKind={setCsvKind}
        partialDeliveryPicking={partialDeliveryPicking}
        partialDeliveryError={partialDeliveryError}
        setPartialDeliveryPicking={setPartialDeliveryPicking}
        setPartialDeliveryError={setPartialDeliveryError}
        cancelPickingTarget={cancelPickingTarget}
        cancelPickingError={cancelPickingError}
        setCancelPickingTarget={setCancelPickingTarget}
        setCancelPickingError={setCancelPickingError}
        fulfillmentUsable={fulfillmentUsable}
        opsUsable={opsUsable}
        formDialog={formDialog}
        quotationDocument={quotationDocument}
        setQuotationDocument={setQuotationDocument}
        openReturnForm={openReturnForm}
        returnsUsable={returnsUsable}
        createReturnError={createReturnError}
        setOpenReturnForm={setOpenReturnForm}
        setCreateReturnError={setCreateReturnError}
        creditReturnOrderId={creditReturnOrderId}
        creditReturnOrderError={creditReturnOrderError}
        setCreditReturnOrderId={setCreditReturnOrderId}
        setCreditReturnOrderError={setCreditReturnOrderError}
      />
    </EntityLabelsProvider>
  );
}
