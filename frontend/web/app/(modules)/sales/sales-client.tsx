'use client';

import { createPageContentSection } from '@lumiere/ui/lib/page-composition';
import { CustomerActivityPanel } from './customer-activity-panel';
import { customerActivity } from './customer-activity';
import { useOperationalDay } from '../../../components/operational-followups';
import { OrderSummaryNotices } from './order-summary-notices';
import { saleOrderListFieldAliases } from '@lumiere/ui/lib/sales-entity-configs';
import { ModuleBackfillRecords, useCanReadModuleBackfill } from "../../../components/module-backfill-records"
import { filterModuleHistoryRows, resolveModuleHistoryFilter } from "@lumiere/ui/lib/module-history-filter"
import { moduleBackfillEmptyHref, moduleBackfillTabs } from "@/lib/module-backfill-navigation"
import { ModuleWorkView } from "../../../components/work-board/module-work-view"
import { moduleWorkBoardTabId } from "@lumiere/ui/lib/module-types"
import { useCurrencyFormat } from "@lumiere/ui"
import { resolveRuntimeFormRoleId } from "@lumiere/ui/lib/runtime-form-role"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { quotationPricelistSetupHref, usableQuotationPricelists } from "@/lib/first-sale-readiness"
import { useCompanyHandoff } from "@/lib/use-company-handoff"
import { useWarehouseChoice } from "@/lib/use-warehouse-choice"
import { withFormChoiceSetup } from "@lumiere/ui/lib/form-choice-setup"
import { CompanyModuleInsights } from "../../../components/module-insights"
import { useQuery } from '@tanstack/react-query';
import { fetchSaleOrderCustomFields } from '@/lib/sale-order-custom-fields';
import {
  companySaleOrderIds,
  orderCustomColumns,
  orderCustomPivotGroups,
  rowsWithOrderCustomFields,
  salesProjectedCustomFieldTypes,
} from './sale-order-custom-columns';

import { phCapture } from '@/lib/posthog-browser';
import { useEffect, useMemo, useState, useCallback } from 'react';
import { canUseModuleData, mergeModuleStates, moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { useRouter, useSearchParams } from 'next/navigation';
import { listRouteFromQuery, recordHrefWithListRoute } from '@/lib/record-list-route';
import { toast } from 'sonner';
import { nullableBigIntU64 } from '@lumiere/erp-shared/form-coercion';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
import { QuotationDocumentDialog } from './quotation-document-dialog';
import { RecordCreationRecovery } from '../../../components/record-creation-recovery';
import {
  FormModal,
  CsvImportModal,
  RuntimeFormModal,
  pickingRowActions,
  runRecordActionForRows,
  workflowActionsToEntityActions,
  useRBAC,
  newSaleOrderForm,
  newPricelistForm,
  newPricelistItemForm,
  newPickingBatchForm,
  newLoyaltyCardForm,
  newDeliveryCarrierForm,
  newShippingMethodForm,
  newPosPaymentMethodForm,
  newLoyaltyProgramForm,
  newReturnOrderForm,
  addSaleOrderLineForm,
  editSaleOrderLineForm,
  buildPartialDeliveryForm,
  cancelPickingConfirmForm,
  InvoiceListView,
  MissingOrganization,
  mergeSelectOptionsForFields,
  mergeFieldDefaultValues,
  saleOrdersTableConfig,
  saleOrdersWithBoard,
  saleOrderStatusBadges,
  saleOrderLinesTableConfig,
  pricelistsTableConfig,
  pricelistItemsTableConfig,
  deliveriesTableConfig,
  salesFulfillmentTableConfig,
  salesReturnsTableConfig,
  returnOrderLinesTableConfig,
  EntityView,
  Button,
  csvImportForm,
  ImportAssistantWizard,
  getRowField,
  RecordChatterDialog,
  buildModuleTabHref,
  type TimeRangeValue,
  isTimestampInRange,
  percentChange,
  previousPeriodMs,
  timeRangeToMs,
  formNumber,
  formText,
  recordOptions,
  useFormDialog,
} from '@lumiere/ui';
import { EntityLabelsProvider, labelsFromOptions } from '@lumiere/ui';
import type {
  EntityRow,
  EntityViewConfig,
  EntityTableConfig,
  EntityRecordSheetConfig,
  FormConfig,
  ModuleConfig,
} from '@lumiere/ui';
import {
  toCreatePickingBatchParams,
  toCreatePricelistParams,
  toCreatePricelistItemParams,
  toCreateSaleOrderParams,
  toCreateSaleOrderLineParams,
  toUpdateSaleOrderLineParams,
  toCreateCreditNoteFromReturnOrderParams,
  toCreateReturnOrderParams,
} from '@/lib/sales-create-params';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import {
  toCreateDeliveryCarrierParams,
  toCreateDeliveryPriceRuleParams,
  toCreateLoyaltyProgramParams,
  toCreatePaymentMethodParams,
  toCreateShippingMethodParams,
} from '@/lib/sales-logistics-params';
import { salesModuleConfig } from '@/lib/module-dashboard-configs';
import { useSalesModuleSubscription } from '@/lib/module-subscription-hooks';
import { chatterTargetFromRow, type ChatterTarget } from '@/lib/record-chatter';
import { groupBy, groupByMonth } from '@/lib/utils';
import { identityToHex } from '@/lib/helpdesk-display';
import {
  buildOrderIdMapFromSaleOrders,
  SALE_ORDER_IMPORT_BUNDLE,
  type SaleOrderLinkRow,
} from '@lumiere/erp-shared/csv-import-bundles';
import {
  planPartialDelivery,
  withAvailableOrderCashSummary,
  type TransitionNotice,
} from '@lumiere/erp-workflows';
import { fetchQueryList } from '@lumiere/query-hooks/http';
import {
  useSaleOrders,
  useSaleOrderLines,
  usePricelists,
  usePickingBatches,
  useCreateSaleOrder,
  useCreatePricelist,
  useCreatePricelistItem,
  useCreatePickingBatch,
  useApplySaleOrderOptions,
  useUpdatePricelist,
  useDeletePricelist,
  useDeletePricelistItem,
  useStartPickingBatch,
  useCompletePickingBatch,
  useCancelPickingBatch,
  usePricelistItems,
  // Additional sale order operations
  useImportSaleOrderCsv,
  useImportSaleOrderLineCsv,
  useDeliveryCarriers,
  useDeliveryPriceRules,
  useShippingMethods,
  usePosPaymentMethods,
  usePosLoyaltyPrograms,
  usePosLoyaltyCards,
  useCreateDeliveryCarrier,
  useCreateDeliveryPriceRule,
  useCreateShippingMethod,
  useCreatePaymentMethod,
  useCreateLoyaltyProgram,
  useCreateLoyaltyCard,
  useReturnOrders,
  useReturnOrderLines,
  useSaleCommissions,
  useSaleOrdersToApprove,
  useSaleCommissionsPending,
  useSettleSaleCommissions,
  useCancelSaleCommission,
  useReverseSaleCommissionSettlement,
  useAccrueSaleCommission,
  useCreateSaleCommissionPlan,
  useSaleCommissionPlans,
  useCreateSaleCommissionPlanSplit,
  useCreateSaleContract,
  useCreateSaleCpqConstraint,
  useCreateSalesIntegrationIntent,
  useRecordSalesIntegrationResult,
  useScheduleSalesSlaEscalation,
  type SaleOrder,
  type SaleOrderLine,
  type ProductPricelist,
  type ProductPricelistItem,
  type StockPickingBatch,
  type DeliveryCarrier,
  type DeliveryPriceRule,
  type ShippingMethod,
  type PosPaymentMethod,
  type PosLoyaltyProgram,
  type PosLoyaltyCard,
  type ReturnOrder,
  type ReturnOrderLine,
} from '@lumiere/query-hooks/hooks/sales';
import {
  useAccountMoves,
  useAccountPayments,
  useAccountJournals,
  useAccountAccounts,
  useAccountPaymentTerms,
  useAccountTaxes,
  useComputeInvoiceTotals,
  usePartnerCreditControls,
  usePartnerCreditHolds,
} from '@lumiere/query-hooks/hooks/accounting';
import {
  useStockPickings,
  useStockMoves,
} from '@lumiere/query-hooks/hooks/inventory';
import type { StockPicking } from '@lumiere/stdb/types';
import { useContacts, useUsers, type Contact } from '@lumiere/query-hooks/hooks/crm';
import { useProducts, useUoms, useProductCategories } from '@lumiere/query-hooks/hooks/inventory';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { useRuntimeListConfig } from '@lumiere/ui/forms';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { currencyCodeMap } from '@lumiere/ui/lib/kpi-tiles';
import { saleOrderKpiHref, saleOrderKpiSelection, saleOrderKpis } from './sale-order-kpis';
import { useModuleTab } from '@/hooks/use-module-tab';
import { recordOptions as linkedRecordOptions, withLinkedPickers } from '@/lib/linked-options';
import { CommissionPlansTab } from './commission-plans-tab';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import { useSaleOrderWorkflow } from '@lumiere/query-hooks/hooks/sales-order-workflow';
import { useReturnOrderWorkflow } from '@lumiere/query-hooks/hooks/return-order-workflow';
import { useSaleOrderLineWorkflow } from '@lumiere/query-hooks/hooks/sale-order-line-workflow';
import { usePickingWorkflow } from '@lumiere/query-hooks/hooks/picking-workflow';
import { useModuleFilters } from '@/hooks/use-module-filters';
import { OrderHandoffLinks } from '../../../components/order-handoff-links';
import { orderHandoffs } from '@lumiere/query-hooks/hooks/order-to-cash';
import { RecordDocumentAttachments } from '../../../components/record-document-attachments';
import {
  SalesOpsPanel,
  parseOpsQueueFilter,
  parseCommissionRatePercent,
  type SalesOpsQueueId,
} from './sales-ops-panel';
import { useInvoiceFormConfig } from './sale-order-dialogs';
import { saleOrderDetailWithPartners, saleOrderRecordHref } from './sale-order-record';
import {
  contactRowsToPartnerSelectOptions,
  pricelistRowsToSelectOptions,
  loyaltyProgramRowsToSelectOptions,
  accountJournalRowsToSelectOptions,
  accountAccountRowsToSelectOptions,
  productRowsToSelectOptions,
  uomRowsToSelectOptions,
  saleOrderRowsToSelectOptions,
  paymentTermRowsToSelectOptions,
  productCategoryRowsToSelectOptions,
  currencyOptionsFromRows,
  taxRowsToSelectOptions,
} from '@/lib/form-lookup';
import { enumTag } from '@/lib/accounting-post-draft';
import { saleOrderLineCanBeDeleted } from './sale-order-line-gates';

function saleOrderState(row: Record<string, unknown>): string {
  const v = row.state;
  if (v != null && typeof v === 'object' && 'tag' in v)
    return String((v as { tag: string }).tag);
  return String(v ?? '');
}

function recordTimestampMs(row: Record<string, unknown>): number {
  const raw = row.writeDate ?? row.write_date ?? row.createDate ?? row.create_date;
  if (raw == null) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e15 ? n / 1000 : n;
}

function deliveryBatchState(row: Record<string, unknown>): string {
  const v = row.state;
  if (v != null && typeof v === 'object' && 'tag' in v)
    return String((v as { tag: string }).tag);
  return String(v ?? '');
}

function moveTypeTag(row: Record<string, unknown>): string {
  return enumTag(row.moveType ?? row.move_type)
}

function pickingIsReturn(row: Record<string, unknown>): boolean {
  return row.isReturn === true || row.is_return === true;
}

function pickingIsFulfillment(row: Record<string, unknown>): boolean {
  if (pickingIsReturn(row)) return false;
  if (row.saleId != null || row.sale_id != null) return true;
  const code = String(row.pickingCode ?? row.picking_code ?? '').toLowerCase();
  return code === 'outgoing';
}

function pickingRowId(row: Record<string, unknown>): string | number | bigint | null {
  const id = getRowField(row, 'id');
  if (id == null) return null;
  if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') return id;
  return String(id);
}

function stockMoveState(row: Record<string, unknown>): string {
  return enumTag(getRowField(row, 'state')).toLowerCase();
}

function stockMovePickingId(row: Record<string, unknown>): string | null {
  const pid = row.pickingId ?? row.picking_id;
  return pid == null ? null : String(pid);
}

interface SalesClientProps {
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

type SalesClientLoadedProps = Omit<SalesClientProps, 'organizationId'> & {
  organizationId: number;
};

type SalesCsvImportKind = 'order' | 'orderLine';

export function SalesClient(props: SalesClientProps) {
  const { t } = useTranslation();
  const switchingCompany = useCompanyHandoff();
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  if (switchingCompany) return <p role="status">{t("common.loading")}</p>;
  return <SalesClientLoaded {...props} organizationId={props.organizationId} />;
}

const INLINE_ERROR_TRANSITIONS: ReadonlySet<string> = new Set([
  'sales.order.create-invoice',
  'sales.return.create-credit-note',
  'sales.order.update',
  'sales.order-line.create',
  'sales.order-line.update',
  'inventory.picking.partial-validate',
  'inventory.picking.cancel',
  'sales.return.create',
]);

function returnOrderRowId(row: Record<string, unknown>): string | null {
  const id = getRowField(row, 'id');
  return id == null ? null : String(id);
}

const SALE_ORDER_STATE_COLORS: Record<string, string> = {
  Draft: '#94a3b8',
  Sent: '#6366f1',
  ToApprove: '#f59e0b',
  Sale: '#22c55e',
  Done: '#8b5cf6',
  Cancel: '#ef4444',
};

function SalesClientLoaded({
  initialOrders,
  initialOrderLines,
  initialPricelists,
  initialPricelistItems,
  initialDeliveries,
  initialDeliveryCarriers,
  initialDeliveryPriceRules,
  initialShippingMethods,
  initialPosPaymentMethods,
  initialLoyaltyPrograms,
  initialLoyaltyCards,
  initialContacts,
  initialStockPickings,
  initialReturnOrders,
  initialReturnOrderLines,
  organizationId,
}: SalesClientLoadedProps) {
  useSalesModuleSubscription();
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const ordersHref = buildModuleTabHref('sales', 'orders');
  const ordersReturnHref = listRouteFromQuery(ordersHref, searchParams.toString());
  const orderHref = useCallback((order: Parameters<typeof saleOrderRecordHref>[0]) => {
    const href = saleOrderRecordHref(order);
    return href && recordHrefWithListRoute(href, ordersReturnHref === ordersHref ? undefined : ordersReturnHref);
  }, [ordersHref, ordersReturnHref]);
  const { currentUser, permissionsReady, checkPermission } = useRBAC();
  const documentSession = useErpSession();
  const canPreviewQuotation = permissionsReady === true &&
    currentUser?.id === documentSession.identity && documentSession.activeCompanyReady === true &&
    documentSession.organizationId === organizationId && typeof documentSession.activeCompanyId === 'number' &&
    documentSession.companyIds?.includes(documentSession.activeCompanyId) === true &&
    checkPermission('document_template', 'read').allowed && checkPermission('sale_order', 'read').allowed;
  const [quotationDocument, setQuotationDocument] = useState<{
    orderId: string;
    companyId: number;
    identity: string;
  } | null>(null);
  const runtimeRoleId = resolveRuntimeFormRoleId(currentUser?.roles);
  const { orgId } = orgBigInts(organizationId)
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
  const [partialDeliveryPicking, setPartialDeliveryPicking] =
    useState<Record<string, unknown> | null>(null);
  const [partialDeliveryError, setPartialDeliveryError] = useState<string | null>(null);
  const [cancelPickingTarget, setCancelPickingTarget] =
    useState<Record<string, unknown> | null>(null);
  const [cancelPickingError, setCancelPickingError] = useState<string | null>(null);
  const [selectedReturnOrderId, setSelectedReturnOrderId] = useState<string | null>(null);
  const [dashboardTimeRange, setDashboardTimeRange] = useState<TimeRangeValue>('30d');
  const [creditReturnOrderId, setCreditReturnOrderId] = useState<bigint | null>(null);
  const [creditReturnOrderError, setCreditReturnOrderError] = useState<string | null>(null);
  const [openReturnForm, setOpenReturnForm] = useState(false);
  const [createReturnError, setCreateReturnError] = useState<string | null>(null);

  const ordersRead = moduleCollection(useSaleOrders(orgId, initialOrders));
  const orders = ordersRead.rows;
  const ordersLoading = ordersRead.state.status === 'loading';
  const orderLinesRead = moduleCollection(useSaleOrderLines(orgId, initialOrderLines));
  const orderLines = orderLinesRead.rows;
  const pricelistsQuery = usePricelists(orgId, initialPricelists);
  const pricelistsRead = moduleCollection(pricelistsQuery);
  const pricelists = pricelistsRead.rows;
  const pricelistItemsRead = moduleCollection(usePricelistItems(orgId, initialPricelistItems));
  const pricelistItems = pricelistItemsRead.rows;
  const deliveriesRead = moduleCollection(usePickingBatches(orgId, initialDeliveries));
  const deliveries = deliveriesRead.rows;
  const deliveryCarriersRead = moduleCollection(useDeliveryCarriers(orgId, initialDeliveryCarriers));
  const deliveryCarriers = deliveryCarriersRead.rows;
  const deliveryPriceRulesRead = moduleCollection(useDeliveryPriceRules(orgId, initialDeliveryPriceRules));
  const deliveryPriceRules = deliveryPriceRulesRead.rows;
  const shippingMethodsRead = moduleCollection(useShippingMethods(orgId, initialShippingMethods));
  const shippingMethods = shippingMethodsRead.rows;
  const posPaymentMethodsRead = moduleCollection(usePosPaymentMethods(orgId, initialPosPaymentMethods));
  const posPaymentMethods = posPaymentMethodsRead.rows;
  const loyaltyProgramsRead = moduleCollection(usePosLoyaltyPrograms(orgId, initialLoyaltyPrograms));
  const loyaltyPrograms = loyaltyProgramsRead.rows;
  const loyaltyCardsRead = moduleCollection(usePosLoyaltyCards(orgId, initialLoyaltyCards));
  const loyaltyCards = loyaltyCardsRead.rows;
  const contactsRead = moduleCollection(useContacts(orgId, initialContacts));
  const contacts = contactsRead.rows;
  const { data: users = [] } = useUsers(orgId);
  const { options: warehouseFieldOptions, help: warehouseChoiceHelp, status: warehouseStatus } = useWarehouseChoice(orgId, operatingCompanyId);
  const productsRead = moduleCollection(useProducts(orgId));
  const products = productsRead.rows;
  const { data: productCategories = [] } = useProductCategories(orgId);
  const uomsRead = moduleCollection(useUoms(orgId));
  const uoms = uomsRead.rows;
  const accountMovesRead = moduleCollection(useAccountMoves(orgId));
  const accountMoves = accountMovesRead.rows;
  const { data: accountPayments = [] } = useAccountPayments(orgId);
  const accountJournalsRead = moduleCollection(useAccountJournals(orgId));
  const accountJournals = accountJournalsRead.rows;
  const accountAccountsRead = moduleCollection(useAccountAccounts(orgId));
  const accountAccounts = accountAccountsRead.rows;
  const { data: paymentTerms = [] } = useAccountPaymentTerms(orgId);
  const { data: accountTaxes = [] } = useAccountTaxes(orgId);
  const { data: partnerCreditControls = [] } = usePartnerCreditControls(orgId);
  const partnerCreditHoldsRead = moduleCollection(usePartnerCreditHolds(orgId));
  const partnerCreditHolds = partnerCreditHoldsRead.rows;
  const currenciesQuery = useCurrencies();
  const { data: currencies = [] } = currenciesQuery;
  const stockPickingsRead = moduleCollection(useStockPickings(orgId, initialStockPickings));
  const stockPickings = stockPickingsRead.rows;
  const { data: stockMoves = [] } = useStockMoves(orgId);
  const returnOrdersRead = moduleCollection(useReturnOrders(orgId, initialReturnOrders));
  const returnOrders = returnOrdersRead.rows;
  const returnOrderLinesRead = moduleCollection(useReturnOrderLines(orgId, initialReturnOrderLines));
  const returnOrderLines = returnOrderLinesRead.rows;
  const saleCommissionsRead = moduleCollection(useSaleCommissions(orgId));
  const saleCommissions = saleCommissionsRead.rows;
  const { data: saleCommissionPlans = [] } = useSaleCommissionPlans(orgId);
  const saleOrdersToApproveRead = moduleCollection(useSaleOrdersToApprove(orgId));
  const saleOrdersToApprove = saleOrdersToApproveRead.rows;
  const saleCommissionsPendingRead = moduleCollection(useSaleCommissionsPending(orgId));
  const saleCommissionsPending = saleCommissionsPendingRead.rows;
  const settleSaleCommissions = useSettleSaleCommissions(orgId, operatingCompanyId);
  const cancelSaleCommission = useCancelSaleCommission(orgId, operatingCompanyId);
  const reverseSaleCommissionSettlement = useReverseSaleCommissionSettlement(
    orgId,
    operatingCompanyId,
  );
  const accrueSaleCommission = useAccrueSaleCommission(orgId);
  const createSaleCommissionPlan = useCreateSaleCommissionPlan(
    orgId,
    operatingCompanyId,
  );
  const createSaleCommissionPlanSplit = useCreateSaleCommissionPlanSplit(
    orgId,
    operatingCompanyId,
  );
  const createSaleContract = useCreateSaleContract(orgId, operatingCompanyId);
  const createSaleCpqConstraint = useCreateSaleCpqConstraint(
    orgId,
    operatingCompanyId,
  );
  const createSalesIntegrationIntent = useCreateSalesIntegrationIntent(
    orgId,
    operatingCompanyId,
  );
  const recordSalesIntegrationResult = useRecordSalesIntegrationResult(
    orgId,
    operatingCompanyId,
  );
  const scheduleSalesSlaEscalation = useScheduleSalesSlaEscalation(
    orgId,
    operatingCompanyId,
  );

  const label = (key: string, defaultValue: string) => t(`sales.ops.prompt.${key}`, { defaultValue });

  const promptCreateCommissionPlan = async () => {
    const values = await askForm({
      title: t('sales.ops.createCommissionPlan', { defaultValue: 'New commission plan' }),
      fields: [
        { id: 'name', name: 'name', label: label('commissionPlanName', 'Commission plan name'), type: 'text', required: true },
        {
          id: 'rate',
          name: 'rate',
          label: label('commissionPlanRate', 'Default rate percent (e.g. 5)'),
          type: 'number',
          required: true,
          min: 0,
          max: 100,
          step: 0.01,
          defaultValue: 5,
        },
      ],
    });
    const name = formText(values?.name);
    const defaultRatePercent = formNumber(values?.rate);
    if (name == null || defaultRatePercent == null) return;
    await createSaleCommissionPlan.mutateAsync({
      companyId: operatingCompanyId,
      name,
      isActive: true,
      defaultRatePercent,
      metadata: undefined,
    });
  };

  // The plan is chosen from the readable commission plans (number field -> searchable picker).
  const promptCreateCommissionPlanSplit = async () => {
    const values = await askForm({
      title: t('sales.ops.createCommissionSplit', { defaultValue: 'New commission split' }),
      fields: withLinkedPickers(
        {
          id: 'commission-split-fields',
          title: '',
          sections: [{ id: 'main', fields: [
        { id: 'planId', name: 'planId', label: label('planId', 'Commission plan'), type: 'number', required: true, min: 1 },
        { id: 'partnerId', name: 'partnerId', label: label('partnerId', 'Partner'), type: 'select', required: true, searchable: true, options: partnerFieldOptions },
        {
          id: 'share',
          name: 'share',
          label: label('sharePercent', 'Share percent (0–100)'),
          type: 'number',
          required: true,
          min: 0,
          max: 100,
          step: 0.01,
          defaultValue: 50,
        },
          ] }],
        } as FormConfig,
        {
          planId: linkedRecordOptions(saleCommissionPlans as Record<string, unknown>[], (row) => row.name ?? row.Name),
        },
      ).sections[0].fields,
    });
    const planId = formText(values?.planId);
    const partnerId = formText(values?.partnerId);
    const sharePercent = formNumber(values?.share);
    if (planId == null || partnerId == null || sharePercent == null) return;
    await createSaleCommissionPlanSplit.mutateAsync({
      planId: BigInt(planId),
      partnerId: BigInt(partnerId),
      sharePercent,
      metadata: undefined,
    });
  };

  const promptCreateSaleContract = async () => {
    const values = await askForm({
      title: t('sales.ops.createContract', { defaultValue: 'New sale contract' }),
      fields: [
        { id: 'name', name: 'name', label: label('contractName', 'Contract name'), type: 'text', required: true },
        { id: 'partnerId', name: 'partnerId', label: label('partnerId', 'Partner'), type: 'select', required: true, searchable: true, options: partnerFieldOptions },
      ],
    });
    const name = formText(values?.name);
    const partnerId = formText(values?.partnerId);
    if (name == null || partnerId == null) return;
    await createSaleContract.mutateAsync({
      companyId: operatingCompanyId,
      name,
      partnerId: BigInt(partnerId),
      dateStart: undefined,
      dateEnd: undefined,
      pricelistId: undefined,
      metadata: undefined,
    });
  };

  const promptCreateCpqConstraint = async () => {
    const values = await askForm({
      title: t('sales.ops.createCpqConstraint', { defaultValue: 'New CPQ constraint' }),
      fields: [
        { id: 'name', name: 'name', label: label('cpqName', 'CPQ constraint name'), type: 'text', required: true },
        {
          id: 'ruleJson',
          name: 'ruleJson',
          label: label('cpqRuleJson', 'Rule JSON (e.g. {})'),
          type: 'textarea',
          rows: 4,
          required: true,
          defaultValue: '{}',
          validation: {
            custom: (value) => {
              try {
                JSON.parse(String(value ?? ''));
                return null;
              } catch {
                return t('sales.ops.invalidJson', { defaultValue: 'Not valid JSON' });
              }
            },
          },
        },
      ],
    });
    const name = formText(values?.name);
    const ruleJson = formText(values?.ruleJson);
    if (name == null || ruleJson == null) return;
    await createSaleCpqConstraint.mutateAsync({
      companyId: operatingCompanyId,
      name,
      ruleJson,
      isActive: true,
      metadata: undefined,
    });
  };

  const promptCreateIntegrationIntent = async () => {
    const orderOptions = [
      { value: '', label: t('sales.ops.noOrder', { defaultValue: 'No sale order' }) },
      ...recordOptions(orders as unknown as Record<string, unknown>[], (order) =>
        saleOrderPrimaryLabel(order as never) || `#${String(order.id)}`,
      ),
    ];
    const values = await askForm({
      title: t('sales.ops.createIntegrationIntent', { defaultValue: 'New integration intent' }),
      fields: [
        { id: 'provider', name: 'provider', label: label('intentProvider', 'Provider (e.g. fiscal, carrier)'), type: 'text', required: true, defaultValue: 'fiscal' },
        { id: 'intentType', name: 'intentType', label: label('intentType', 'Intent type (e.g. submit, book)'), type: 'text', required: true, defaultValue: 'submit' },
        { id: 'orderId', name: 'orderId', label: label('intentOrderId', 'Sale order (optional)'), type: 'select', searchable: true, options: orderOptions },
        { id: 'idempotencyKey', name: 'idempotencyKey', label: label('idempotencyKey', 'Idempotency key'), type: 'text', required: true, defaultValue: `intent-${Date.now()}` },
      ],
    });
    const provider = formText(values?.provider);
    const intentType = formText(values?.intentType);
    const idempotencyKey = formText(values?.idempotencyKey);
    if (provider == null || intentType == null || idempotencyKey == null) return;
    const orderRaw = formText(values?.orderId);
    await createSalesIntegrationIntent.mutateAsync({
      companyId: operatingCompanyId,
      provider,
      intentType,
      saleOrderId: orderRaw ? BigInt(orderRaw) : undefined,
      idempotencyKey,
      requestPayload: undefined,
      metadata: undefined,
    });
  };

  // Integration intents have no list query yet, so an intent is still identified by its id.
  const promptRecordIntegrationResult = async () => {
    const values = await askForm({
      title: t('sales.ops.recordIntegrationResult', { defaultValue: 'Record integration result' }),
      fields: [
        { id: 'intentId', name: 'intentId', label: label('intentId', 'Integration intent id'), type: 'number', required: true, min: 1 },
        { id: 'status', name: 'status', label: label('intentStatus', 'Status (e.g. succeeded, failed)'), type: 'text', required: true, defaultValue: 'succeeded' },
        { id: 'externalReference', name: 'externalReference', label: label('externalRef', 'External reference (optional)'), type: 'text' },
      ],
    });
    const intentId = formText(values?.intentId);
    const status = formText(values?.status);
    if (intentId == null || status == null) return;
    await recordSalesIntegrationResult.mutateAsync({
      intentId,
      params: {
        status,
        externalReference: formText(values?.externalReference),
        lastError: status === 'failed' ? 'recorded via Ops' : undefined,
        metadata: undefined,
      },
    });
  };

  const promptScheduleSlaEscalation = async () => {
    const values = await askForm({
      title: t('sales.ops.scheduleSlaEscalation', { defaultValue: 'Schedule SLA escalation' }),
      fields: [
        {
          id: 'delay',
          name: 'delay',
          label: label('slaDelaySecs', 'Delay seconds (min 60)'),
          type: 'number',
          required: true,
          min: 60,
          defaultValue: 300,
        },
      ],
    });
    const delaySecs = formNumber(values?.delay);
    if (delaySecs == null) return;
    await scheduleSalesSlaEscalation.mutateAsync({ delaySecs });
  };

  const [savedQuotationNotice, setSavedQuotationNotice] = useState(false);
  const createSaleOrder = useCreateSaleOrder(orgId, operatingCompanyId);
  const createPricelist = useCreatePricelist(orgId);
  const createPricelistItem = useCreatePricelistItem(orgId);
  const createPickingBatch = useCreatePickingBatch(orgId, operatingCompanyId);
  const workflowSurface = useWorkflowSurface({ organizationId });
  const workflowCallbacks = {
    navigate: workflowSurface.navigate,
    record: workflowSurface.record,
    notify: (notice: TransitionNotice) => {
      // These forms render their own failure inline.
      if (notice.kind === 'error' && INLINE_ERROR_TRANSITIONS.has(notice.transitionId)) return;
      workflowSurface.notify(notice);
      if (notice.kind === 'success' && notice.transitionId === 'sales.order.confirm') {
        phCapture('sale_order_confirmed', { organization_id: organizationId });
      }
      if (notice.kind === 'success' && notice.transitionId === 'sales.order.cancel') {
        phCapture('sale_order_cancelled', { organization_id: organizationId });
      }
    },
  };
  const saleOrderWorkflow = useSaleOrderWorkflow(
    orgId,
    operatingCompanyId,
    {
      confirm: t('sales.actions.confirmSelected'),
      createInvoice: t('sales.actions.createInvoice'),
      sendQuotation: t('sales.actions.sendQuotation'),
      acceptQuotation: t('sales.actions.acceptQuotation', { defaultValue: 'Accept quotation' }),
      cancel: t('sales.actions.cancelOrders'),
      recalculateTotals: t('sales.actions.recalculateTotals'),
      lock: t('sales.actions.lockOrders'),
      unlock: t('sales.actions.unlockOrders'),
      edit: t('sales.actions.editOrder'),
    },
    workflowCallbacks,
  );
  const saleOrderLineWorkflow = useSaleOrderLineWorkflow(
    orgId,
    operatingCompanyId,
    {
      create: t('sales.actions.newSaleOrderLine'),
      update: t('sales.actions.editOrderLine', { defaultValue: 'Edit line' }),
      delete: t('sales.actions.deleteOrderLines', { defaultValue: 'Delete lines' }),
    },
    workflowCallbacks,
  );
  const applySaleOrderOptions = useApplySaleOrderOptions(orgId);
  const updatePricelist = useUpdatePricelist(orgId);
  const deletePricelist = useDeletePricelist(orgId);
  const deletePricelistItem = useDeletePricelistItem(orgId);
  const startPickingBatch = useStartPickingBatch(orgId);
  const completePickingBatch = useCompletePickingBatch(orgId);
  const cancelPickingBatch = useCancelPickingBatch(orgId);

  // Additional sale order operations
  const importSaleOrderCsv = useImportSaleOrderCsv(orgId, operatingCompanyId);
  const importSaleOrderLineCsv = useImportSaleOrderLineCsv(orgId, operatingCompanyId);

  const createDeliveryCarrier = useCreateDeliveryCarrier(orgId, operatingCompanyId);
  const createDeliveryPriceRule = useCreateDeliveryPriceRule(orgId, operatingCompanyId);
  const createShippingMethod = useCreateShippingMethod(orgId, operatingCompanyId);
  const createPaymentMethod = useCreatePaymentMethod(orgId, operatingCompanyId);
  const createLoyaltyProgram = useCreateLoyaltyProgram(orgId, operatingCompanyId);
  const createLoyaltyCard = useCreateLoyaltyCard(orgId, operatingCompanyId);
  const createInvoiceFormConfig = useInvoiceFormConfig(organizationId);
  const returnOrderWorkflow = useReturnOrderWorkflow(
    orgId,
    operatingCompanyId,
    {
      create: t('sales.returnOrders.actions.create'),
      confirm: t('sales.returnOrders.actions.confirm'),
      receive: t('sales.returnOrders.actions.receive'),
      exchange: t('sales.returnOrders.actions.createExchange', {
        defaultValue: 'Create exchange order',
      }),
      cancel: t('sales.returnOrders.actions.cancel'),
      createCreditNote: t('sales.returnOrders.actions.createCreditNote'),
      notReceivable: t('sales.returnOrders.errors.notReceivable'),
    },
    workflowCallbacks,
  );
  const computeInvoiceTotals = useComputeInvoiceTotals(organizationId, operatingCompanyId);
  const pickingWorkflow = usePickingWorkflow(
    orgId,
    operatingCompanyId,
    {
      confirm: t('inventory.transferActions.confirm'),
      assign: t('inventory.transferActions.assign'),
      validate: t('inventory.transferActions.validate'),
      partialValidate: t('sales.fulfillment.actions.partialValidate'),
      pack: t('sales.fulfillment.actions.pack'),
      cancel: t('inventory.transferActions.cancel'),
    },
    workflowCallbacks,
  );

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null;
    const titleKey: Record<SalesCsvImportKind, string> = {
      order: 'sales.csvImport.ordersTitle',
      orderLine: 'sales.csvImport.orderLinesTitle',
    };
    return csvImportForm(t, t(titleKey[csvKind]));
  }, [csvKind, t]);

  const canReadBackfill = useCanReadModuleBackfill(organizationId);
  const moduleConfig = useMemo((): ModuleConfig => {
    const config = salesModuleConfig(t);
    if (!canReadBackfill) return config;
    return {
      ...config,
      tabs: [...config.tabs, {
        id: moduleBackfillTabs.sales,
        label: t('moduleRecords.sales'),
        type: 'custom',
        customContent: <ModuleBackfillRecords organizationId={organizationId} module="sales" />,
      }, {
        id: moduleBackfillTabs.shop_sales,
        label: t('moduleRecords.shopSales'),
        type: 'custom',
        customContent: <ModuleBackfillRecords organizationId={organizationId} module="shop_sales" />,
      }],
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

  const orderFieldCompany = permissionsReady === true &&
    documentSession.identity && currentUser?.id === documentSession.identity &&
    documentSession.organizationId === organizationId && documentSession.activeCompanyReady &&
    typeof documentSession.activeCompanyId === 'number' &&
    documentSession.companyIds?.includes(documentSession.activeCompanyId) &&
    checkPermission('sale_order', 'read').allowed
    ? String(documentSession.activeCompanyId)
    : undefined;
  const orderFieldIds = useMemo(() =>
    orderFieldCompany ? companySaleOrderIds(orders as EntityRow[], orderFieldCompany) : [],
  [orderFieldCompany, orders]);
  const orderFieldsEnabled = activeTab === 'orders' && orderFieldCompany !== undefined && ordersRead.state.status === 'ready';
  const orderFieldsQuery = useQuery({
    queryKey: ['sale-order-custom-fields', organizationId, orderFieldCompany, documentSession.identity, currentUser?.roles, orderFieldIds],
    queryFn: ({ signal }) => {
      if (!orderFieldCompany) throw new Error('An active company is required to read order fields');
      return fetchSaleOrderCustomFields(orderFieldCompany, orderFieldIds, signal);
    },
    enabled: orderFieldsEnabled,
    gcTime: 0,
    staleTime: 30_000,
    refetchOnWindowFocus: 'always',
    retry: false,
  });
  const orderFields = orderFieldsEnabled && orderFieldsQuery.isSuccess
    ? orderFieldsQuery.data
    : undefined;
  const orderFieldsState = orderFieldsEnabled
    ? moduleQueryState({ ...orderFieldsQuery, data: orderFields?.values })
    : undefined;

  const navigateToOrdersByState = useCallback(
    (state: string) => {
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

  const partnerFieldOptions = useMemo(() => {
    if (contactsRead.state.status === "loading" || contactsRead.state.status === "denied" || contactsRead.state.status === "error") {
      const label = contactsRead.state.status === "loading"
        ? t("sales.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : contactsRead.state.status === "denied"
          ? t("sales.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("sales.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." });
      return [{ value: "", label, disabled: true }];
    }
    const fromApi = contactRowsToPartnerSelectOptions(contacts);
    if (fromApi.length > 0) return fromApi;
    return [
      { value: '', label: t('common.lookup.noPartners'), disabled: true },
    ];
  }, [contacts, t, contactsRead.state.status]);

  const pricelistFieldOptions = useMemo(() => {
    if (pricelistsRead.state.status === "loading" || pricelistsRead.state.status === "denied" || pricelistsRead.state.status === "error") {
      const label = pricelistsRead.state.status === "loading"
        ? t("sales.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : pricelistsRead.state.status === "denied"
          ? t("sales.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("sales.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." });
      return [{ value: "", label, disabled: true }];
    }
    const currencyCodes = currencyCodeMap(currencies)
    const fromApi = pricelistRowsToSelectOptions(pricelists).map((option) => {
      const row = pricelists.find((candidate) => String(candidate.id) === option.value)
      const code = currencyCodes.get(String(row?.currencyId))
      return { ...option, label: code ? `${option.label} · ${code}` : option.label }
    });
    if (fromApi.length > 0) return fromApi;
    return [
      { value: '', label: t('common.lookup.noPricelists'), disabled: true },
    ];
  }, [pricelists, t, pricelistsRead.state.status, currencies]);

  const paymentTermFieldOptions = useMemo(() => {
    const fromApi = paymentTermRowsToSelectOptions(paymentTerms as Record<string, unknown>[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: '—' }];
  }, [paymentTerms]);

  const productFieldOptions = useMemo(() => {
    if (productsRead.state.status === "loading" || productsRead.state.status === "denied" || productsRead.state.status === "error") {
      const label = productsRead.state.status === "loading"
        ? t("sales.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : productsRead.state.status === "denied"
          ? t("sales.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("sales.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." });
      return [{ value: "", label, disabled: true }];
    }
    const fromApi = productRowsToSelectOptions(products);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noProducts'), disabled: true }];
  }, [products, t, productsRead.state.status]);

  const uomFieldOptions = useMemo(() => {
    if (uomsRead.state.status === "loading" || uomsRead.state.status === "denied" || uomsRead.state.status === "error") {
      const label = uomsRead.state.status === "loading"
        ? t("sales.forms.refinement.lookupLoading", { defaultValue: "Loading choices…" })
        : uomsRead.state.status === "denied"
          ? t("sales.forms.refinement.lookupDenied", { defaultValue: "You do not have access to these choices." })
          : t("sales.forms.refinement.lookupFailed", { defaultValue: "Choices could not be loaded. Refresh to try again." });
      return [{ value: "", label, disabled: true }];
    }
    const fromApi = uomRowsToSelectOptions(uoms);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
  }, [uoms, t, uomsRead.state.status]);

  const currencyFieldOptions = useMemo(() => {
    const fromApi = currencyOptionsFromRows(currencies);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: 'No currencies available', disabled: true }];
  }, [currencies, t]);

  const entityLabels = useMemo(
    () => ({
      partnerId: labelsFromOptions(partnerFieldOptions),
      productId: labelsFromOptions(productFieldOptions),
      currencyId: labelsFromOptions(currencyFieldOptions),
    }),
    [partnerFieldOptions, productFieldOptions, currencyFieldOptions],
  );

  const productCategoryFieldOptions = useMemo(() => {
    const fromApi = productCategoryRowsToSelectOptions(productCategories as Record<string, unknown>[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noCategories'), disabled: true }];
  }, [productCategories, t]);

  const journalFieldOptions = useMemo(() => {
    const fromApi = accountJournalRowsToSelectOptions(accountJournals);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noJournals'), disabled: true }];
  }, [accountJournals, t]);

  const glAccountFieldOptions = useMemo(() => {
    const fromApi = accountAccountRowsToSelectOptions(accountAccounts as Record<string, unknown>[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noAccounts'), disabled: true }];
  }, [accountAccounts, t]);

  const pricelistFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newPricelistForm(t), {
          currencyId: currencyFieldOptions,
        }),
        { currencyId: currencyFieldOptions[0]?.value ?? '' },
      ),
    [t, currencyFieldOptions],
  );

  const deliveryCarrierFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newDeliveryCarrierForm(t), {
        productId: productFieldOptions,
        currencyId: currencyFieldOptions,
        priceRuleIds: linkedRecordOptions(
          deliveryPriceRules,
          (rule) => `${rule.variable} ${rule.operator} ${rule.maxValue} → ${rule.listPrice}`,
        ),
      }),
    [t, productFieldOptions, currencyFieldOptions, deliveryPriceRules],
  );

  const shippingMethodFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newShippingMethodForm(t), {
        productId: productFieldOptions,
      }),
    [t, productFieldOptions],
  );

  const posPaymentMethodFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newPosPaymentMethodForm(t), {
        receivableAccountId: glAccountFieldOptions,
        outstandingAccountId: glAccountFieldOptions,
        journalId: journalFieldOptions,
        cashJournalId: journalFieldOptions,
      }),
    [t, glAccountFieldOptions, journalFieldOptions],
  );

  const loyaltyProgramFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newLoyaltyProgramForm(t), {
        currencyId: currencyFieldOptions,
        triggerProductIds: productFieldOptions,
      }),
    [t, currencyFieldOptions, productFieldOptions],
  );

  const draftSaleOrderOptions = useMemo(() => {
    const draft = (orders as Record<string, unknown>[]).filter(
      (o) => saleOrderState(o) === 'Draft',
    );
    const fromApi = saleOrderRowsToSelectOptions(draft);
    if (fromApi.length > 0) return fromApi;
    return [
      {
        value: '',
        label: t('sales.forms.addSaleOrderLine.fields.orderPlaceholder'),
        disabled: true,
      },
    ];
  }, [orders, t]);

  const returnSourceSaleOrderOptions = useMemo(() => {
    const eligible = (orders as Record<string, unknown>[]).filter((o) => {
      const st = saleOrderState(o);
      return st === 'Sale' || st === 'Done';
    });
    const fromApi = saleOrderRowsToSelectOptions(eligible);
    if (fromApi.length > 0) return fromApi;
    return [
      {
        value: '',
        label: t('sales.forms.newReturnOrder.fields.saleOrderId'),
        disabled: true,
      },
    ];
  }, [orders, t]);

  const returnOrderFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newReturnOrderForm(t), {
        partnerId: partnerFieldOptions,
        saleOrderId: returnSourceSaleOrderOptions,
        productId: productFieldOptions,
        uomId: uomFieldOptions,
      }),
    [t, partnerFieldOptions, returnSourceSaleOrderOptions, productFieldOptions, uomFieldOptions],
  );

  const saleTaxFieldOptions = useMemo(() => taxRowsToSelectOptions(accountTaxes, 'Sale'), [accountTaxes]);

  const addSaleOrderLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(addSaleOrderLineForm(t), {
        orderId: draftSaleOrderOptions,
        productId: productFieldOptions,
        uomId: uomFieldOptions,
        taxIds: saleTaxFieldOptions,
      }),
    [t, draftSaleOrderOptions, productFieldOptions, uomFieldOptions, saleTaxFieldOptions],
  );

  const editSaleOrderLineOptions = useMemo(() => {
    const draftOrderIds = new Set(
      (orders as Record<string, unknown>[])
        .filter((o) => saleOrderState(o) === 'Draft' || saleOrderState(o) === 'Sent')
        .map((o) => String(o.id)),
    );
    return (orderLines as Record<string, unknown>[])
      .filter((l) => draftOrderIds.has(String(l.orderId ?? l.order_id ?? '')))
      .map((l) => ({
        value: String(l.id),
        label: `${l.name ?? l.productId ?? l.id} (#${l.id})`,
      }));
  }, [orders, orderLines]);

  const editSaleOrderLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editSaleOrderLineForm(t), {
        lineId:
          editSaleOrderLineOptions.length > 0
            ? editSaleOrderLineOptions
            : [
                {
                  value: '',
                  label: t('sales.forms.editSaleOrderLine.fields.linePlaceholder', {
                    defaultValue: 'No draft lines',
                  }),
                  disabled: true,
                },
              ],
      }),
    [t, editSaleOrderLineOptions],
  );

  const pricelistItemFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newPricelistItemForm(t), {
        pricelistId: pricelistFieldOptions,
        productId: productFieldOptions,
        categId: productCategoryFieldOptions,
      }),
    [t, pricelistFieldOptions, productFieldOptions, productCategoryFieldOptions],
  );

  const salesRepLabelByIdentity = useMemo(() => {
    const map = new Map<string, string>();
    for (const user of users) {
      const row = user as Record<string, unknown>;
      const key = identityToHex(row.identity ?? row.id);
      if (!key) continue;
      map.set(key, String(row.name ?? row.email ?? 'Unassigned'));
    }
    return map;
  }, [users]);

  const priceChoicesState = mergeModuleStates([pricelistsRead.state, moduleQueryState(currenciesQuery)]);
  const quotationPricelists = useMemo(
    () => priceChoicesState.status === 'ready'
      ? usableQuotationPricelists(pricelists, currencies, orgId, operatingCompanyId)
      : [],
    [priceChoicesState.status, pricelists, currencies, orgId, operatingCompanyId],
  );
  const quotationPriceOptions = useMemo(() => {
    const usableIds = new Set(quotationPricelists.map(row => String(row.id)));
    const usable = pricelistFieldOptions.filter(option => usableIds.has(option.value));
    if (usable.length) return usable;
    const label = priceChoicesState.status === 'loading' ? t('sales.forms.refinement.lookupLoading')
      : priceChoicesState.status === 'denied' ? t('sales.forms.refinement.lookupDenied')
        : priceChoicesState.status === 'error' ? t('sales.forms.refinement.lookupFailed')
          : t('common.lookup.noPricelists');
    return [{ value: '', label, disabled: true }];
  }, [priceChoicesState.status, pricelistFieldOptions, quotationPricelists, t]);

  const saleOrderFormConfig = useMemo(() => {
    const canSetUp = (resource: string, module: string) => permissionsReady === true &&
      checkPermission(module, 'read').allowed && checkPermission(resource, 'create').allowed;
    const canCreateCustomer = canSetUp('contact', 'module:crm');
    const pricelistSetupHref = permissionsReady === true
      ? quotationPricelistSetupHref(operatingCompanyId, (resource, action) => checkPermission(resource, action).allowed)
      : null;
    return withFormChoiceSetup(
      mergeSelectOptionsForFields(newSaleOrderForm(t), {
        partnerId: partnerFieldOptions,
        pricelistId: quotationPriceOptions,
        warehouseId: warehouseFieldOptions,
        paymentTermId: paymentTermFieldOptions,
      }),
      {
        partnerId: {
          ready: contactsRead.state.status === 'ready',
          message: canCreateCustomer
            ? t('sales.forms.setup.customerMissing', { defaultValue: 'Add a customer in a separate tab, then return to this quotation. Your entries stay here.' })
            : t('sales.forms.setup.customerMissingAsk', { defaultValue: 'No customers are available. Ask an administrator to add a customer, then return to this quotation.' }),
          action: canCreateCustomer ? {
            href: buildModuleTabHref('crm', 'contacts'),
            label: t('sales.forms.setup.openContacts', { defaultValue: 'Open contacts' }),
          } : undefined,
        },
        pricelistId: {
          ready: priceChoicesState.status === 'ready',
          retry: { label: t('sales.forms.setup.refreshPriceLists'), onRetry: () => { void pricelistsQuery.refetch(); void currenciesQuery.refetch(); } },
          message: pricelistSetupHref
            ? t('sales.forms.setup.pricelistMissing', { defaultValue: 'Create a price list with an active currency in a separate tab, then return here and refresh the price lists. Your entries stay here.' })
            : t('sales.forms.setup.pricelistMissingAsk', { defaultValue: 'No usable price lists are available. Ask an administrator to create one with an active currency, then refresh the price lists.' }),
          action: pricelistSetupHref ? {
            href: pricelistSetupHref,
            label: t('sales.forms.setup.openPricelists', { defaultValue: 'Open price lists' }),
          } : undefined,
        },
        warehouseId: warehouseChoiceHelp,
      },
    );
  }, [t, partnerFieldOptions, quotationPriceOptions, warehouseFieldOptions, paymentTermFieldOptions, warehouseChoiceHelp,
    permissionsReady, checkPermission, contactsRead.state.status, priceChoicesState.status, operatingCompanyId, pricelistsQuery.refetch, currenciesQuery.refetch]);

  const openCreateSaleOrder = useCallback(
    () => setQuickActionForm({ form: saleOrderFormConfig, action: 'createSaleOrder' }),
    [saleOrderFormConfig],
  );

  const partnerLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts) {
      const row = contact as Record<string, unknown>;
      map.set(String(row.id), String(row.name ?? row.displayName ?? row.id));
    }
    return map;
  }, [contacts]);

  const partnerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts) {
      const row = contact as Record<string, unknown>;
      const name = String(row.name ?? row.displayName ?? '').trim();
      if (row.id != null && name) map.set(String(row.id), name);
    }
    return map;
  }, [contacts]);

  const saleOrderRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = saleOrderStatusBadges(t);
    const linesConfig = saleOrderLinesTableConfig(t);
    const detailConfig = saleOrderDetailWithPartners(t, partnerLabelById);
    return {
      titleKey: 'sheetTitle',
      statusKey: 'state',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig,
      auditTableName: 'sale_order',
      discussion: {
        attachments: (record) => (
          <RecordDocumentAttachments
            organizationId={orgId}
            resModel='sale_order'
            resId={BigInt(String(record.id))}
            title='Attachments'
          />
        ),
      },
      openHref: orderHref,
      customTabs: [
        {
          id: 'lines',
          label: t('sales.orderLines.title'),
          content: (record) => {
            const orderId = String(record.id ?? '');
            const lines = (orderLines as Record<string, unknown>[]).filter(
              (line) => String(line.orderId ?? line.order_id) === orderId,
            );
            return (
              <EntityView
                config={{
                  ...linesConfig,
                  title: '',
                  description: undefined,
                }}
                data={lines}
                useCard={false}
              />
            );
          },
        },
        {
          // COV-25: link the order straight to the deliveries and invoices it generated.
          id: 'handoffs',
          label: t('sales.order.handoffs', { defaultValue: 'Deliveries & invoices' }),
          content: (record) => {
            const orderId = BigInt(String(record.id ?? 0));
            return (
              <div className="p-4" data-testid="sale-order-handoffs">
                <OrderHandoffLinks
                  testIdPrefix="sale-order-handoff"
                  handoffs={orderHandoffs(
                    orderId,
                    { organizationId: orgId, companyId: operatingCompanyId },
                    stockPickings as EntityRow[],
                    accountMoves as unknown as EntityRow[],
                    returnOrders as unknown as EntityRow[],
                    accountPayments as unknown as EntityRow[],
                  )}
                />
              </div>
            );
          },
        },
      ],
    };
  }, [t, orderHref, orderLines, partnerLabelById, orgId, operatingCompanyId, stockPickings, accountMoves, returnOrders, accountPayments]);

  const pickingBatchFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newPickingBatchForm(t), {
        pickingIds: linkedRecordOptions(stockPickings, (picking) => picking.name),
      }),
    [t, stockPickings],
  );

  const loyaltyProgramFieldOptions = useMemo(() => {
    const fromApi = loyaltyProgramRowsToSelectOptions(loyaltyPrograms);
    if (fromApi.length > 0) return fromApi;
    return [
      {
        value: '',
        label: t('sales.forms.newLoyaltyCard.noPrograms'),
        disabled: true,
      },
    ];
  }, [loyaltyPrograms, t]);

  const loyaltyCardFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newLoyaltyCardForm(t), {
        programId: loyaltyProgramFieldOptions,
        partnerId: partnerFieldOptions,
      }),
    [t, loyaltyProgramFieldOptions, partnerFieldOptions],
  );

  const invoiceCurrencyOptions = useMemo(() => currencies.map((row) => {
    const code = String(row.code ?? '').trim().toUpperCase();
    return {
      value: String(row.id),
      label: String(row.code ?? row.name ?? row.id),
      code: /^[A-Z]{3}$/.test(code) ? code : undefined,
    };
  }), [currencies]);

  const salesInvoices = useMemo(
    () =>
      accountMoves.filter(
        (m) => moveTypeTag(m as unknown as Record<string, unknown>) === 'OutInvoice',
      ),
    [accountMoves],
  );

  const fulfillmentPickings = useMemo(
    () =>
      (stockPickings as Record<string, unknown>[]).filter((p) =>
        pickingIsFulfillment(p),
      ),
    [stockPickings],
  );

  const linesForSelectedReturn = useMemo(() => {
    if (selectedReturnOrderId == null) return [];
    return (returnOrderLines as Record<string, unknown>[]).filter(
      (line) =>
        String(line.returnOrderId ?? line.return_order_id) === selectedReturnOrderId,
    );
  }, [returnOrderLines, selectedReturnOrderId]);

  const returnOrderLinesEntityConfig = useMemo(
    () => returnOrderLinesTableConfig(t),
    [t],
  );

  const productLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of products as Record<string, unknown>[]) {
      map.set(String(row.id), String(row.name ?? row.displayName ?? `Product ${row.id}`));
    }
    return map;
  }, [products]);

  const assignedMovesForPartialDelivery = useMemo(() => {
    if (!partialDeliveryPicking) return [];
    const pickingId = pickingRowId(partialDeliveryPicking);
    if (pickingId == null) return [];
    return (stockMoves as Record<string, unknown>[]).filter(
      (m) =>
        stockMovePickingId(m) === String(pickingId) && stockMoveState(m) === 'assigned',
    );
  }, [partialDeliveryPicking, stockMoves]);

  const partialDeliveryFormConfig = useMemo(() => {
    if (!partialDeliveryPicking) return null;
    const pickingName = String(
      partialDeliveryPicking.name ?? partialDeliveryPicking.origin ?? pickingRowId(partialDeliveryPicking),
    );
    const lines = assignedMovesForPartialDelivery.map((m) => {
      const moveId = String(m.id);
      const productId = String(m.productId ?? m.product_id ?? '');
      return {
        moveId,
        productLabel: productLabelById.get(productId) ?? `Product ${productId}`,
        orderedQty: Number(m.productUomQty ?? m.product_uom_qty ?? 0),
      };
    });
    return buildPartialDeliveryForm(t, pickingName, lines);
  }, [partialDeliveryPicking, assignedMovesForPartialDelivery, productLabelById, t]);

  const cancelPickingFormConfig = useMemo(() => {
    if (!cancelPickingTarget) return null;
    const base = cancelPickingConfirmForm(t);
    return mergeFieldDefaultValues(base, {
      pickingReference: String(
        cancelPickingTarget.name ??
          cancelPickingTarget.origin ??
          pickingRowId(cancelPickingTarget),
      ),
    });
  }, [cancelPickingTarget, t]);

  const pickingActions = useMemo(
    (): EntityTableConfig['actions'] =>
      pickingRowActions(t, {
        // Every selected picking qualifies (the toolbar requires it), so each one is run. The
        // workflow surface reports typed failures.
        confirm: (rows) => runRecordActionForRows(pickingWorkflow.confirm, rows),
        assign: (rows) => runRecordActionForRows(pickingWorkflow.assign, rows),
        'partial-validate': (rows) => {
          setPartialDeliveryError(null);
          setPartialDeliveryPicking(rows[0] as EntityRow);
        },
        pack: (rows) => runRecordActionForRows(pickingWorkflow.pack, rows),
        validate: (rows) => runRecordActionForRows(pickingWorkflow.validate, rows),
        cancel: (rows) => {
          setCancelPickingError(null);
          setCancelPickingTarget(rows[0] as EntityRow);
        },
      }),
    [t, pickingWorkflow],
  );

  const fulfillmentEntityConfig = useMemo((): EntityViewConfig => {
    const base = salesFulfillmentTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: pickingActions,
      },
    };
  }, [t, pickingActions]);

  const returnsEntityConfig = useMemo((): EntityViewConfig => {
    const base = salesReturnsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
          ...workflowActionsToEntityActions(returnOrderWorkflow.actions, {
            ids: {
              'sales.return.confirm': 'confirm-return',
              'sales.return.receive': 'receive-return',
              'sales.return.exchange': 'create-exchange-order',
              'sales.return.cancel': 'cancel-return',
            },
            confirmation: {
              description: t('erpWorkflow.confirm.description'),
              confirmLabel: t('erpWorkflow.confirm.confirm'),
              cancelLabel: t('erpWorkflow.confirm.dismiss'),
            },
          }),
          {
            id: 'create-return-credit-note',
            label: t('sales.returnOrders.actions.createCreditNote'),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 && returnOrderWorkflow.createCreditNote.canPresent(rows[0] as EntityRow),
            onClick: (rows) => {
              if (rows.length !== 1) return;
              const row = rows[0] as Record<string, unknown>;
              if (!returnOrderWorkflow.createCreditNote.canPresent(row)) return;
              const id = returnOrderRowId(row);
              if (id == null) return;
              setCreditReturnOrderError(null);
              setCreditReturnOrderId(BigInt(id));
            },
          },
        ],
      },
    };
  }, [t, returnOrderWorkflow.actions, returnOrderWorkflow.createCreditNote]);

  const orderPeriod = searchParams.get('period');
  const orderTimeZone = searchParams.get('periodTimeZone') ?? 'UTC';
  const orderHistory = useMemo(
    () => resolveModuleHistoryFilter('sales', 'orders', orderPeriod, { timeZone: orderTimeZone }),
    [orderPeriod, orderTimeZone],
  );
  const activityAllowed = orderFieldsEnabled && operatingCompanyId > 0n && orderFieldCompany === String(operatingCompanyId);
  const canReadLines = activityAllowed && orderLinesRead.state.status === 'ready' && checkPermission('sale_order_line', 'read').allowed;
  const canReadContacts = activityAllowed && contactsRead.state.status === 'ready' && checkPermission('contact', 'read').allowed;
  const operationalDay = useOperationalDay();
  const activity = useMemo(() => activityAllowed ? customerActivity({
    orgId,
    companyId: operatingCompanyId,
    history: orderHistory,
    orders,
    lines: canReadLines ? orderLines : null,
    contacts: canReadContacts ? contacts : [],
  }, Date.now()) : null, [
    activityAllowed, orgId, operatingCompanyId, orderHistory, orders, canReadLines, orderLines, canReadContacts, contacts, operationalDay,
  ]);
  const orderSummaryHref = moduleBackfillEmptyHref('sales', {
    canRead: canReadBackfill,
    status: ordersRead.state.status,
    nativeRowCount: orders.length,
    history: orderHistory,
  });
  const ordersEntityConfig = useMemo((): EntityViewConfig => {
    const base = saleOrdersTableConfig(t, {
      formatSaleOrderDisplayName: saleOrderPrimaryLabel,
      onEmptyAction: openCreateSaleOrder,
    });
    const runtimeView = orderFields
      ? orderCustomColumns(saleOrdersTableRuntime, orderFields.fields)
      : {
          ...saleOrdersTableRuntime,
          // Wait for dynamic columns before applying and saving the stored view.
          listViewKey: orderFieldsEnabled ? undefined : saleOrdersTableRuntime.listViewKey,
        };
    return {
      ...base,
      view: {
        ...runtimeView,
        emptyState: {
          ...runtimeView.emptyState,
          onAction: openCreateSaleOrder,
          relatedLink: orderSummaryHref ? {
            href: orderSummaryHref,
            label: t('moduleRecords.browseCustomerSales'),
            description: t('moduleRecords.customerSalesEmptyOrdersHint'),
          } : undefined,
        },
        actions: [
          {
            id: 'csv-sale-orders',
            label: t('sales.csvImport.toolbarOrders'),
            onClick: () => setCsvKind('order'),
          },
          ...(canPreviewQuotation ? [{
            id: 'quotation-document',
            label: t('sales.quotationDocument.action'),
            requiresSelection: true,
            selection: 'single' as const,
            isApplicable: (rows: EntityRow[]) => rows.length === 1 &&
              ['Draft', 'Sent', 'ToApprove'].includes(saleOrderState(rows[0]!)) &&
              String(getRowField(rows[0]!, 'companyId')) === String(documentSession.activeCompanyId),
            onClick: (rows: EntityRow[]) => {
              const row = rows[0];
              const companyId = documentSession.activeCompanyId;
              const identity = documentSession.identity;
              if (rows.length !== 1 || !row || !identity || typeof companyId !== 'number' ||
                String(getRowField(row, 'companyId')) !== String(companyId) ||
                !/^[1-9]\d*$/.test(String(row.id))) return;
              setQuotationDocument({ orderId: String(row.id), companyId, identity });
            },
          }] : []),
          // Legacy id keeps the existing e2e selector while the action runs through the workflow seam.
          ...workflowActionsToEntityActions(saleOrderWorkflow.actions, {
            ids: {
              'sales.order.confirm': 'confirm-orders',
              'sales.order.send-quotation': 'send-quotation',
            },
          }),
          {
            id: 'apply-options',
            label: t('sales.actions.applyOptions', { defaultValue: 'Apply CPQ options' }),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) =>
              rows.some((r) => {
                const st = saleOrderState(r);
                return st === 'Draft' || st === 'Sent';
              }),
            onClick: (rows) => {
              for (const r of rows) {
                const st = saleOrderState(r);
                if (st !== 'Draft' && st !== 'Sent') continue;
                void applySaleOrderOptions
                  .mutateAsync(r.id as string | number | bigint)
                  .catch((e: unknown) => {
                    toast.error(e instanceof Error ? e.message : String(e));
                  });
              }
            },
          },
          ...workflowActionsToEntityActions([saleOrderWorkflow.cancel], {
            ids: { 'sales.order.cancel': 'cancel-orders' },
          }),
          ...workflowActionsToEntityActions([saleOrderWorkflow.totals], {
            ids: { 'sales.order.compute-totals': 'recompute-totals' },
          }),
          {
            id: 'accrue-commission',
            label: t('sales.actions.accrueCommission', {
              defaultValue: 'Accrue commission',
            }),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) =>
              rows.some((r) => {
                const st = saleOrderState(r);
                return st === 'Sale' || st === 'Done';
              }),
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.accrueCommission', { defaultValue: 'Accrue commission' }),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                const row = r as Record<string, unknown>;
                const st = saleOrderState(row);
                if (st !== 'Sale' && st !== 'Done') continue;
                const rate = parseCommissionRatePercent(row);
                if (rate <= 0) continue;
                await accrueSaleCommission.mutateAsync({
                  orderId: row.id as string | number | bigint,
                  ratePercent: rate,
                });
              }
            },
          },
          ...workflowActionsToEntityActions([saleOrderWorkflow.lock, saleOrderWorkflow.unlock], {
            ids: { 'sales.order.lock': 'lock-orders', 'sales.order.unlock': 'unlock-orders' },
          }),
        ],
      },
    };
  }, [
    t,
    saleOrdersTableRuntime,
    orderFields,
    orderFieldsEnabled,
    openCreateSaleOrder,
    saleOrderWorkflow.actions,
    saleOrderWorkflow.cancel,
    saleOrderWorkflow.totals,
    saleOrderWorkflow.lock,
    saleOrderWorkflow.unlock,
    applySaleOrderOptions,
    accrueSaleCommission,
    orderLines,
    setCsvKind,
    canPreviewQuotation,
    orderSummaryHref,
    documentSession.activeCompanyId,
    documentSession.identity,
    organizationId,
    t,
  ]);

  const pricelistsEntityConfig = useMemo((): EntityViewConfig => {
    const base = pricelistsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: 'toggle-active',
            label: t('sales.actions.togglePricelistActive'),
            requiresSelection: true,
            selection: 'multiple',
            successMessage: t('common.actionCompleted', { action: t('sales.actions.togglePricelistActive') }),
            onClick: async (rows) => {
              for (const r of rows) {
                const id = r.id as string | number | bigint;
                const active = Boolean(r.active);
                await updatePricelist.mutateAsync({ pricelistId: id, isActive: !active });
              }
            },
          },
          {
            id: 'delete-pricelists',
            label: t('sales.actions.deletePricelists'),
            requiresSelection: true,
            selection: 'multiple',
            variant: 'destructive',
            successMessage: t('common.actionCompleted', { action: t('sales.actions.deletePricelists') }),
            confirm: {
              title: t('sales.actions.deletePricelists'),
              description: (rows) =>
                t('sales.actions.deletePricelistsConfirm', { count: rows.length }),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              for (const r of rows) {
                await deletePricelist.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
        ],
      },
    };
  }, [t, updatePricelist, deletePricelist]);

  const pricelistItemsEntityConfig = useMemo((): EntityViewConfig => {
    const base = pricelistItemsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: 'delete-pricelist-rules',
            label: t('sales.actions.deletePricelistRules'),
            requiresSelection: true,
            selection: 'multiple',
            variant: 'destructive',
            successMessage: t('common.actionCompleted', { action: t('sales.actions.deletePricelistRules') }),
            confirm: {
              title: t('sales.actions.deletePricelistRules'),
              description: (rows) =>
                t('sales.actions.deletePricelistRulesConfirm', { count: rows.length }),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              for (const r of rows) {
                await deletePricelistItem.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
        ],
      },
    };
  }, [t, deletePricelistItem]);

  const deliveriesEntityConfig = useMemo((): EntityViewConfig => {
    const base = deliveriesTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: 'start-batches',
            label: t('sales.actions.startBatches'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some((r) => deliveryBatchState(r) === 'Draft'),
            successMessage: t('common.actionCompleted', { action: t('sales.actions.startBatches') }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (deliveryBatchState(r) === 'Draft') {
                  await startPickingBatch.mutateAsync(r.id as string | number | bigint);
                }
              }
            },
          },
          {
            id: 'complete-batches',
            label: t('sales.actions.completeBatches'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some((r) => deliveryBatchState(r) === 'InProgress'),
            successMessage: t('common.actionCompleted', { action: t('sales.actions.completeBatches') }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (deliveryBatchState(r) === 'InProgress') {
                  await completePickingBatch.mutateAsync(r.id as string | number | bigint);
                }
              }
            },
          },
          {
            id: 'cancel-batches',
            label: t('sales.actions.cancelBatches'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some((r) => deliveryBatchState(r) !== 'Done'),
            successMessage: t('common.actionCompleted', { action: t('sales.actions.cancelBatches') }),
            variant: 'destructive',
            onClick: async (rows) => {
              for (const r of rows) {
                const st = deliveryBatchState(r);
                if (st !== 'Done') {
                  await cancelPickingBatch.mutateAsync(r.id as string | number | bigint);
                }
              }
            },
          },
        ],
      },
    };
  }, [t, startPickingBatch, completePickingBatch, cancelPickingBatch]);

  // Confirmed orders (state = "Sale" or "Done")
  const confirmedOrders = useMemo(
    () =>
      orders.filter(
        (o) => String(o.state) === 'Sale' || String(o.state) === 'Done',
      ),
    [orders],
  );

  // Live KPI dashboard sections override
  const liveSections = useMemo(() => {
    const { startMs, endMs } = timeRangeToMs(dashboardTimeRange);
    const previousRange = previousPeriodMs(dashboardTimeRange);
    const inCurrentRange = (row: Record<string, unknown>) =>
      isTimestampInRange(recordTimestampMs(row), startMs, endMs);
    const inPreviousRange = (row: Record<string, unknown>) =>
      previousRange != null && isTimestampInRange(recordTimestampMs(row), previousRange.startMs, previousRange.endMs);

    const currentConfirmed = confirmedOrders.filter((o) =>
      inCurrentRange(o as Record<string, unknown>),
    );
    const previousConfirmed = confirmedOrders.filter((o) =>
      inPreviousRange(o as Record<string, unknown>),
    );

    const revenue = currentConfirmed.reduce(
      (s, o) => s + Number(o.amountTotal ?? 0),
      0,
    );
    const previousRevenue = previousConfirmed.reduce(
      (s, o) => s + Number(o.amountTotal ?? 0),
      0,
    );
    const orderCount = currentConfirmed.length;
    const previousOrderCount = previousConfirmed.length;
    const avgDeal = orderCount > 0 ? revenue / orderCount : 0;
    const previousAvgDeal =
      previousOrderCount > 0 ? previousRevenue / previousOrderCount : 0;
    const outstanding = orders.reduce(
      (s, o) => s + Number(o.amountResidual ?? 0),
      0,
    );

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === 'stat-cards') {
          if (w.id === 'sales-exception-queue-cards') {
            const awaitingApproval = saleOrdersToApprove.length;
            const sentQuotes = orders.filter(
              (o) => saleOrderState(o as Record<string, unknown>) === 'Sent',
            ).length;
            const creditHolds = partnerCreditHolds.length;
            const returnsToReceive = returnOrders.filter((r) => {
              const st = String(
                (r as Record<string, unknown>).state ?? '',
              ).toLowerCase();
              return st === 'confirmed' || st === 'draft';
            }).length;
            const openDeliveries = stockPickings.filter((p) => {
              const row = p as Record<string, unknown>;
              if (Boolean(row.isReturn ?? row.is_return)) return false;
              const st = String(row.state ?? '').toLowerCase();
              return st !== 'done' && st !== 'cancel' && st !== 'cancelled';
            }).length;
            return {
              ...w,
              title: t('sales.dashboard.exceptionQueues', {
                defaultValue: 'Exception queues',
              }),
              data: {
                stats: [
                  {
                    label: t('sales.dashboard.queues.awaitingApproval', {
                      defaultValue: 'Awaiting approval',
                    }),
                    value: String(awaitingApproval),
                    icon: 'FileText',
                    testId: 'sales-queue-to-approve',
                    onClick: () =>
                      navigateToSalesTab('ops', { queue: 'to_approve' }),
                  },
                  {
                    label: t('sales.dashboard.queues.sentQuotations', {
                      defaultValue: 'Sent quotations',
                    }),
                    value: String(sentQuotes),
                    icon: 'CheckCircle',
                    testId: 'sales-queue-sent',
                    onClick: () =>
                      navigateToSalesTab('ops', { queue: 'sent_quotes' }),
                  },
                  {
                    label: t('sales.dashboard.queues.creditHolds', {
                      defaultValue: 'Credit holds',
                    }),
                    value: String(creditHolds),
                    icon: 'AlertCircle',
                    testId: 'sales-queue-credit',
                    onClick: () =>
                      navigateToSalesTab('ops', { queue: 'credit_holds' }),
                  },
                  {
                    label: t('sales.dashboard.queues.returnsToReceive', {
                      defaultValue: 'Returns to receive',
                    }),
                    value: String(returnsToReceive),
                    icon: 'package',
                    testId: 'sales-queue-returns',
                    onClick: () =>
                      navigateToSalesTab('ops', { queue: 'returns_receive' }),
                  },
                  {
                    label: t('sales.dashboard.queues.openDeliveries', {
                      defaultValue: 'Open deliveries',
                    }),
                    value: String(openDeliveries),
                    icon: 'cart',
                    testId: 'sales-queue-pickings',
                    onClick: () =>
                      navigateToSalesTab('ops', { queue: 'open_deliveries' }),
                  },
                  {
                    label: t('sales.dashboard.queues.commissionsToAccrue', {
                      defaultValue: 'To accrue',
                    }),
                    value: String(
                      orders.filter((o) => {
                        const st = saleOrderState(o as Record<string, unknown>);
                        if (st !== 'Sale' && st !== 'Done') return false;
                        const rate = parseCommissionRatePercent(
                          o as Record<string, unknown>,
                        );
                        if (rate <= 0) return false;
                        const oid = String(
                          (o as Record<string, unknown>).id ?? '',
                        );
                        return !saleCommissions.some((c) => {
                          const row = c as Record<string, unknown>;
                          const stc = String(row.state ?? '').toLowerCase();
                          if (stc === 'cancelled') return false;
                          return (
                            String(row.saleOrderId ?? row.sale_order_id ?? '') ===
                            oid
                          );
                        });
                      }).length,
                    ),
                    icon: 'FileText',
                    testId: 'sales-queue-commissions-to-accrue',
                    onClick: () =>
                      navigateToSalesTab('ops', {
                        queue: 'commissions_to_accrue',
                      }),
                  },
                  {
                    label: t('sales.dashboard.queues.commissionsAccrued', {
                      defaultValue: 'Commissions accrued',
                    }),
                    value: String(saleCommissionsPending.length),
                    icon: 'FileText',
                    testId: 'sales-queue-commissions',
                    onClick: () =>
                      navigateToSalesTab('ops', {
                        queue: 'commissions_accrued',
                      }),
                  },
                  {
                    label: t('sales.dashboard.queues.commissionsSettled', {
                      defaultValue: 'Commissions settled',
                    }),
                    value: String(
                      saleCommissions.filter(
                        (c) =>
                          String(
                            (c as Record<string, unknown>).state ?? '',
                          ).toLowerCase() === 'settled',
                      ).length,
                    ),
                    icon: 'CheckCircle',
                    testId: 'sales-queue-commissions-settled',
                    onClick: () =>
                      navigateToSalesTab('ops', {
                        queue: 'commissions_settled',
                      }),
                  },
                ],
              },
            };
          }
          return {
            ...w,
            data: {
              stats: [
                {
                  label: 'Revenue MTD',
                  value: `$${revenue.toLocaleString()}`,
                  change: previousRange ? percentChange(revenue, previousRevenue) : undefined,
                  icon: 'TrendingUp',
                },
                {
                  label: 'Orders Confirmed',
                  value: String(orderCount),
                  change: previousRange ? percentChange(orderCount, previousOrderCount) : undefined,
                  icon: 'ShoppingCart',
                },
                {
                  label: 'Avg Deal Size',
                  value: `$${Math.round(avgDeal).toLocaleString()}`,
                  change: previousRange ? percentChange(avgDeal, previousAvgDeal) : undefined,
                  icon: 'DollarSign',
                },
                {
                  label: 'Outstanding AR',
                  value: `$${Math.round(outstanding).toLocaleString()}`,
                  icon: 'AlertCircle',
                },
              ],
            },
          };
        }
        if (w.type === 'quick-actions') {
          const handlers: Record<string, () => void> = {
            create_sale_order: () =>
              setQuickActionForm({
                form: saleOrderFormConfig,
                action: 'createSaleOrder',
              }),
            create_pricelist: () =>
              setQuickActionForm({
                form: pricelistFormConfig,
                action: 'createPricelist',
              }),
            new_delivery: () =>
              setQuickActionForm({
                form: pickingBatchFormConfig,
                action: 'createPickingBatch',
              }),
            view_pipeline: () => router.push('/crm'),
            create_commission_plan: () => {
              void promptCreateCommissionPlan().catch((e: unknown) => {
                toast.error(e instanceof Error ? e.message : String(e));
              });
            },
            create_sale_contract: () => {
              void promptCreateSaleContract().catch((e: unknown) => {
                toast.error(e instanceof Error ? e.message : String(e));
              });
            },
            create_integration_intent: () => {
              void promptCreateIntegrationIntent().catch((e: unknown) => {
                toast.error(e instanceof Error ? e.message : String(e));
              });
            },
          };
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({
                ...a,
                onClick: handlers[a.id],
              })),
            },
          };
        }
        if (w.id === 'sales-revenue-trend') {
          const monthlyRevenue = groupByMonth(
            confirmedOrders,
            (o) => Number(o.dateOrder ?? 0) / 1000,
            (o) => Number(o.amountTotal ?? 0),
            'Revenue',
            6,
          );
          return {
            ...w,
            data: {
              ...(w.data as Record<string, unknown>),
              values: monthlyRevenue,
            },
          };
        }
        if (w.id === 'sales-by-rep') {
          const byRep = groupBy(confirmedOrders, (o) => {
            const key = identityToHex(o.userId);
            return salesRepLabelByIdentity.get(key) ?? 'Unassigned';
          });
          const repMetrics = Object.entries(byRep)
            .map(([rep, repOrders]) => ({
              label: rep,
              value: Math.round(
                repOrders.reduce((s, o) => s + Number(o.amountTotal ?? 0), 0),
              ),
              max: 0,
              color: '#6366f1',
            }))
            .sort((a, b) => b.value - a.value)
            .slice(0, 4);
          const maxVal = repMetrics[0]?.value ?? 1;
          const metricsWithMax = repMetrics.map((m) => ({ ...m, max: maxVal }));
          return { ...w, data: { metrics: metricsWithMax } };
        }
        if (w.id === 'sales-by-product') {
          const byProduct = groupBy(orderLines, (l) =>
            String(l.name ?? `Product ${l.productId}`),
          );
          const productValues = Object.entries(byProduct)
            .map(([product, lines]) => ({
              product,
              Revenue: Math.round(
                lines.reduce((s, l) => s + Number(l.priceSubtotal ?? 0), 0),
              ),
            }))
            .sort((a, b) => b.Revenue - a.Revenue)
            .slice(0, 4);
          return {
            ...w,
            data: {
              ...(w.data as Record<string, unknown>),
              values: productValues,
            },
          };
        }
        if (w.id === 'sales-orders-by-state') {
          const byState = groupBy(orders, (o) => saleOrderState(o as Record<string, unknown>));
          const segments = Object.entries(byState)
            .filter(([state]) => state !== '')
            .map(([state, stateOrders]) => ({
              name:
                t(`sales.salesOrders.states.${state}`, {
                  defaultValue: state,
                }) ?? state,
              value: stateOrders.length,
              color: SALE_ORDER_STATE_COLORS[state] ?? '#6366f1',
            }))
            .sort((a, b) => b.value - a.value);
          return {
            ...w,
            title: t('sales.dashboard.ordersByState'),
            data: {
              segments,
              onSegmentClick: (name: string) => {
                const match = Object.keys(byState).find(
                  (state) =>
                    t(`sales.salesOrders.states.${state}`, { defaultValue: state }) === name ||
                    state === name,
                );
                if (match) navigateToOrdersByState(match);
              },
            },
          };
        }
        return w;
          });
  }, [
    orders,
    confirmedOrders,
    orderLines,
    moduleConfig,
    t,
    saleOrderFormConfig,
    pickingBatchFormConfig,
    router,
    salesRepLabelByIdentity,
    navigateToOrdersByState,
    navigateToSalesTab,
    partnerCreditControls,
    partnerCreditHolds,
    returnOrders,
    stockPickings,
    saleCommissions,
    saleOrdersToApprove,
    saleCommissionsPending,
    dashboardTimeRange,
  ]);

  // Config with live dashboard sections + lookup-backed create forms + entity actions
  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
          if (tab.id === 'orders' && tab.type === 'entity') {
            return {
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                ...(activityAllowed ? [createPageContentSection({
                  id: 'sales-customer-activity',
                  title: t('operationalWorkspaces.p1.salesActivity', { defaultValue: 'Customer orders and delivery risks' }),
                  shortcut: t('operationalWorkspaces.p1.customerActivity', { defaultValue: 'Customer activity' }),
                  content: <CustomerActivityPanel
                    model={activity}
                    companyId={operatingCompanyId}
                    orderHref={orderHref}
                    canReadLines={canReadLines}
                  />,
                })] : []),
              ],
              entityConfig: saleOrdersWithBoard(
                t, ordersEntityConfig, saleOrderPrimaryLabel, orderCustomPivotGroups(orderFields?.fields ?? []),
              ),
              createForm: saleOrderFormConfig,
              recordSheet: saleOrderRecordSheet,
            };
          }
          if (tab.id === 'order-lines' && tab.type === 'entity' && tab.entityConfig) {
            const base = tab.entityConfig;
            const view = base.view as EntityTableConfig;
            return {
              ...tab,
              createForm: addSaleOrderLineFormConfig,
              createLabel: t('sales.actions.newSaleOrderLine'),
              createAction: 'createSaleOrderLine',
              entityConfig: {
                ...base,
                view: {
                  ...view,
                  rowSelectionToggleOnClick: false,
                  actions: [
                    {
                      id: 'csv-sale-order-lines',
                      label: t('sales.csvImport.toolbarOrderLines'),
                      onClick: () => setCsvKind('orderLine'),
                    },
                    {
                      id: 'edit-sale-order-line',
                      label: t('sales.actions.editOrderLine', {
                        defaultValue: 'Edit line',
                      }),
                      onClick: () =>
                        setQuickActionForm({
                          form: editSaleOrderLineFormConfig,
                          action: 'updateSaleOrderLine',
                        }),
                    },
                    {
                      id: 'delete-sale-order-lines',
                      label: t('sales.actions.deleteOrderLines', {
                        defaultValue: 'Delete lines',
                      }),
                      requiresSelection: true,
                      selection: 'multiple',
                      variant: 'destructive' as const,
                      isApplicable: (rows) =>
                        rows.every((r) =>
                          saleOrderLineCanBeDeleted(r, orders as Record<string, unknown>[]),
                        ),
                      onClick: (rows) => {
                        for (const r of rows) {
                          // The workflow surface already reports the typed failure.
                          saleOrderLineWorkflow.remove
                            .execute(String(r.id))
                            .catch(() => undefined);
                        }
                      },
                    },
                    ...(view.actions ?? []),
                  ],
                },
              },
            };
          }
          if (tab.id === 'pricelists' && tab.type === 'entity') {
            return { ...tab, entityConfig: pricelistsEntityConfig, createForm: pricelistFormConfig };
          }
          if (tab.id === 'pricelist-items' && tab.type === 'entity') {
            return {
              ...tab,
              entityConfig: pricelistItemsEntityConfig,
              createForm: pricelistItemFormConfig,
              createLabel: t('sales.actions.newPricelistItem'),
              createAction: 'createPricelistItem',
            };
          }
          if (tab.id === 'deliveries' && tab.type === 'entity') {
            return {
              ...tab,
              entityConfig: deliveriesEntityConfig,
              createForm: pickingBatchFormConfig,
            };
          }
          if (tab.id === 'fulfillment' && tab.type === 'entity') {
            return { ...tab, entityConfig: fulfillmentEntityConfig };
          }
          if (tab.id === 'returns') {
            return {
              ...tab,
              type: 'custom' as const,
              customContent: (
                <div className="space-y-(--group-gap)">
                  <div className="flex justify-end">
                    <Button
                      size="lg"
                      onClick={() => setOpenReturnForm(true)}
                      data-testid="module-create-sales-returns"
                    >
                      {t('sales.actions.newReturnOrder')}
                    </Button>
                  </div>
                  <EntityView
                    config={returnsEntityConfig}
                    data={returnOrders as unknown as Record<string, unknown>[]}
                    onRowClick={(row) => {
                      const id = returnOrderRowId(row);
                      setSelectedReturnOrderId(id);
                      const target = chatterTargetFromRow('sales', 'returns', row);
                      if (target) setChatterTarget(target);
                    }}
                  />
                  <EntityView
                    config={returnOrderLinesEntityConfig}
                    data={linesForSelectedReturn as unknown as Record<string, unknown>[]}
                  />
                </div>
              ),
            };
          }
          if (tab.id === 'commission-plans') {
            return {
              ...tab,
              type: 'custom' as const,
              customContent: <CommissionPlansTab orgId={orgId} partnerNameById={partnerNameById} />,
            };
          }
          if (tab.id === 'invoices') {
            return {
              ...tab,
              type: 'custom' as const,
              customContent: (
                <InvoiceListView
                  invoices={salesInvoices}
                  onSelectInvoice={(inv) => router.push(`/accounting/invoices/${encodeURIComponent(String(inv.id))}`)}
                  onCreateInvoice={() => router.push(buildModuleTabHref('accounting', 'invoices'))}
                  worklistScope={{ organizationId, companyId: operatingCompanyId, userId: currentUser?.id }}
                  sourceState={mergeModuleStates([accountMovesRead.state, moduleQueryState(currenciesQuery)])}
                  currencyOptions={invoiceCurrencyOptions}
                  onRecalculateTotals={(inv) =>
                    void computeInvoiceTotals
                      .mutateAsync(inv.id as string | number | bigint)
                      .catch((error: unknown) => {
                        showWorkflowToast({
                          kind: 'error',
                          title: t('common.error.title'),
                          description: error instanceof Error ? error.message : String(error),
                        });
                      })
                  }
                />
              ),
            };
          }
          if (tab.id === 'ops') {
            const opsQueue = parseOpsQueueFilter(urlFilters);
            return {
              ...tab,
              type: 'custom' as const,
              customContent: (
                <SalesOpsPanel
                  queueStates={{
                    to_approve: saleOrdersToApproveRead.state,
                    sent_quotes: ordersRead.state,
                    credit_holds: partnerCreditHoldsRead.state,
                    open_deliveries: stockPickingsRead.state,
                    returns_receive: returnOrdersRead.state,
                    commissions_to_accrue: mergeModuleStates([ordersRead.state, saleCommissionsRead.state]),
                    commissions_accrued: mergeModuleStates([saleCommissionsPendingRead.state, accountJournalsRead.state, accountAccountsRead.state]),
                    commissions_settled: saleCommissionsRead.state,
                  }}
                  activeQueue={opsQueue}
                  onQueueChange={(queue: SalesOpsQueueId) =>
                    navigateToSalesTab('ops', { queue })
                  }
                  orders={orders as unknown as Record<string, unknown>[]}
                  orderLines={orderLines as unknown as Record<string, unknown>[]}
                  partnerCreditControls={
                    partnerCreditControls as unknown as Record<string, unknown>[]
                  }
                  stockPickings={
                    stockPickings as unknown as Record<string, unknown>[]
                  }
                  returnOrders={
                    returnOrders as unknown as Record<string, unknown>[]
                  }
                  commissions={
                    saleCommissions as unknown as Record<string, unknown>[]
                  }
                  ordersToApprove={
                    saleOrdersToApprove as unknown as Record<string, unknown>[]
                  }
                  creditHolds={
                    partnerCreditHolds as unknown as Record<string, unknown>[]
                  }
                  commissionsPending={
                    saleCommissionsPending as unknown as Record<
                      string,
                      unknown
                    >[]
                  }
                  accountMoves={
                    accountMoves as unknown as Record<string, unknown>[]
                  }
                  accountJournals={accountJournals}
                  accountAccounts={accountAccounts}
                  settlePending={settleSaleCommissions.isPending}
                  cancelPending={cancelSaleCommission.isPending}
                  reversePending={reverseSaleCommissionSettlement.isPending}
                  accruePending={accrueSaleCommission.isPending}
                  onSettleCommissions={async (input) => {
                    await settleSaleCommissions.mutateAsync({
                      commissionIds: input.commissionIds,
                      journalId: input.journalId,
                      expenseAccountId: input.expenseAccountId,
                      payableAccountId: input.payableAccountId,
                    });
                  }}
                  onCancelCommissions={async (commissionIds) => {
                    for (const commissionId of commissionIds) {
                      await cancelSaleCommission.mutateAsync({ commissionId });
                    }
                  }}
                  onReverseCommissions={async (commissionIds) => {
                    for (const commissionId of commissionIds) {
                      await reverseSaleCommissionSettlement.mutateAsync({
                        commissionId,
                      });
                    }
                  }}
                  onAccrueCommissions={async (items) => {
                    for (const item of items) {
                      await accrueSaleCommission.mutateAsync(item);
                    }
                  }}
                  onCreateCommissionPlan={promptCreateCommissionPlan}
                  onCreateCommissionPlanSplit={promptCreateCommissionPlanSplit}
                  onCreateSaleContract={promptCreateSaleContract}
                  onCreateCpqConstraint={promptCreateCpqConstraint}
                  onCreateIntegrationIntent={promptCreateIntegrationIntent}
                  onRecordIntegrationResult={promptRecordIntegrationResult}
                  onScheduleSlaEscalation={promptScheduleSlaEscalation}
                  advancedPending={
                    createSaleCommissionPlan.isPending ||
                    createSaleCommissionPlanSplit.isPending ||
                    createSaleContract.isPending ||
                    createSaleCpqConstraint.isPending ||
                    createSalesIntegrationIntent.isPending ||
                    recordSalesIntegrationResult.isPending ||
                    scheduleSalesSlaEscalation.isPending
                  }
                  onOpenOrdersTab={() => navigateToSalesTab('orders')}
                  onOpenFulfillment={() => navigateToSalesTab('fulfillment')}
                  onOpenReturns={() => navigateToSalesTab('returns')}
                />
              ),
            };
          }
          if (tab.id === 'loyalty-cards' && tab.type === 'entity') {
            return { ...tab, createForm: loyaltyCardFormConfig };
          }
          if (tab.id === 'delivery-carriers' && tab.type === 'entity') {
            return { ...tab, createForm: deliveryCarrierFormConfig };
          }
          if (tab.id === 'shipping-methods' && tab.type === 'entity') {
            return { ...tab, createForm: shippingMethodFormConfig };
          }
          if (tab.id === 'pos-payment-methods' && tab.type === 'entity') {
            return { ...tab, createForm: posPaymentMethodFormConfig };
          }
          if (tab.id === 'loyalty-programs' && tab.type === 'entity') {
            return { ...tab, createForm: loyaltyProgramFormConfig };
          }
          return tab;
        }),
      }) as ModuleConfig,
    [
      moduleConfig,
      liveSections,
      orderHref, activityAllowed, activity, canReadLines, permissionsReady, checkPermission,
      saleOrderFormConfig,
      addSaleOrderLineFormConfig,
      editSaleOrderLineFormConfig,
      ordersEntityConfig,
      orderFields,
      saleOrderRecordSheet,
      pricelistsEntityConfig,
      pricelistItemsEntityConfig,
      pricelistItemFormConfig,
      pricelistFormConfig,
      deliveryCarrierFormConfig,
      shippingMethodFormConfig,
      posPaymentMethodFormConfig,
      loyaltyProgramFormConfig,
      deliveriesEntityConfig,
      fulfillmentEntityConfig,
      returnsEntityConfig,
      returnOrderLinesEntityConfig,
      returnOrders,
      linesForSelectedReturn,
      returnOrderFormConfig,
      salesInvoices,
      router,
      invoiceCurrencyOptions,
      accountMovesRead,
      currenciesQuery,
      organizationId,
      operatingCompanyId,
      currentUser?.id,
      computeInvoiceTotals,
      loyaltyCardFormConfig,
      t,
      setCsvKind,
      urlFilters,
      navigateToSalesTab,
      orders,
      orderLines,
      partnerCreditControls,
      partnerCreditHolds,
      stockPickings,
      saleCommissions,
      saleOrdersToApprove,
      saleCommissionsPending,
      partnerNameById,
      orgId,
      accountMoves,
      accountJournals,
      accountAccounts,
      settleSaleCommissions,
      cancelSaleCommission,
      reverseSaleCommissionSettlement,
      accrueSaleCommission,
      createSaleCommissionPlan,
      createSaleCommissionPlanSplit,
      createSaleContract,
      createSaleCpqConstraint,
      createSalesIntegrationIntent,
      recordSalesIntegrationResult,
      scheduleSalesSlaEscalation,
      saleOrderLineWorkflow.remove,
      saleOrdersToApproveRead.state, ordersRead.state, partnerCreditHoldsRead.state,
      stockPickingsRead.state, returnOrdersRead.state, saleCommissionsRead.state,
      saleCommissionsPendingRead.state, accountJournalsRead.state, accountAccountsRead.state,
    ],
  );

  // Data keyed by tab id
  const ordersForTable = useMemo(() => orderFieldCompany && orderFields
    ? rowsWithOrderCustomFields(orders as EntityRow[], orderFieldCompany, orderFields)
    : orders as EntityRow[], [orderFieldCompany, orderFields, orders]);
  const data = useMemo(
    () => ({
      // Delivery / invoice / payment / balance are derived from canonical lines and invoices.
      orders: withAvailableOrderCashSummary(ordersForTable, {
        lines: orderLinesRead.state.status === 'ready' ? orderLines as unknown as EntityRow[] : undefined,
        moves: accountMovesRead.state.status === 'ready' ? accountMoves as unknown as EntityRow[] : undefined,
        pickings: stockPickingsRead.state.status === 'ready' ? stockPickings as unknown as EntityRow[] : undefined,
      }).map((row) => ({
        ...row,
        partnerName: partnerNameById.get(String(getRowField(row, 'partnerId'))) ?? '',
        sheetTitle: saleOrderPrimaryLabel(row) || String(row.reference ?? row.id ?? ''),
      })) as unknown as Record<string, unknown>[],
      'order-lines': orderLines as unknown as Record<string, unknown>[],
      pricelists: pricelists as unknown as Record<string, unknown>[],
      'pricelist-items': pricelistItems as unknown as Record<string, unknown>[],
      deliveries: deliveries as unknown as Record<string, unknown>[],
      fulfillment: fulfillmentPickings as unknown as Record<string, unknown>[],
      returns: returnOrders as unknown as Record<string, unknown>[],
      'delivery-price-rules': deliveryPriceRules as unknown as Record<
        string,
        unknown
      >[],
      'delivery-carriers': deliveryCarriers as unknown as Record<string, unknown>[],
      'shipping-methods': shippingMethods as unknown as Record<string, unknown>[],
      'pos-payment-methods': posPaymentMethods as unknown as Record<
        string,
        unknown
      >[],
      'loyalty-programs': loyaltyPrograms as unknown as Record<string, unknown>[],
      'loyalty-cards': loyaltyCards as unknown as Record<string, unknown>[],
    }),
    [
      ordersForTable,
      orderLines,
      accountMoves,
      stockPickings,
      orderLinesRead.state.status,
      accountMovesRead.state.status,
      stockPickingsRead.state.status,
      partnerNameById,
      pricelists,
      pricelistItems,
      deliveries,
      fulfillmentPickings,
      returnOrders,
      deliveryPriceRules,
      deliveryCarriers,
      shippingMethods,
      posPaymentMethods,
      loyaltyPrograms,
      loyaltyCards,
    ],
  );

  const { locale } = useCurrencyFormat()
  const orderQuery = searchParams.toString();
  const selectedOrderKpi = saleOrderKpiSelection(orderQuery, orgId, operatingCompanyId);
  const kpiStrips = useMemo(() => ({
    orders: {
      tiles: saleOrderKpis(filterModuleHistoryRows(data.orders, orderHistory), {
        t,
        now: new Date(),
        locale,
        currencyCodeById: currencyCodeMap(currencies as Record<string, unknown>[]),
      }, activity && canReadLines ? { orgId, companyId: operatingCompanyId, overdue: activity.overdue } : undefined),
      loading: ordersLoading || (selectedOrderKpi === 'deliveryRisk' && orderLinesRead.state.status === 'loading'),
      selection: {
        key: selectedOrderKpi,
        onChange: (key: string | null) => router.replace(
          saleOrderKpiHref(orderQuery, orgId, operatingCompanyId, key), { scroll: false },
        ),
      },
    },
  }), [data.orders, orderHistory, currencies, ordersLoading, selectedOrderKpi, orderLinesRead.state.status, t, locale, activity, canReadLines, orgId, operatingCompanyId, orderQuery, router]);

  const dataState = {
    dashboard: mergeModuleStates([
      ordersRead.state, orderLinesRead.state, returnOrdersRead.state, stockPickingsRead.state,
      saleCommissionsRead.state, saleOrdersToApproveRead.state, saleCommissionsPendingRead.state,
    ]),
    ops: mergeModuleStates([ordersRead.state, orderLinesRead.state]),
    orders: ordersRead.state,
    'order-lines': orderLinesRead.state,
    pricelists: pricelistsRead.state,
    'pricelist-items': pricelistItemsRead.state,
    deliveries: deliveriesRead.state,
    fulfillment: stockPickingsRead.state,
    returns: mergeModuleStates([returnOrdersRead.state, returnOrderLinesRead.state]),
    invoices: accountMovesRead.state,
    'delivery-price-rules': deliveryPriceRulesRead.state,
    'delivery-carriers': deliveryCarriersRead.state,
    'shipping-methods': shippingMethodsRead.state,
    'pos-payment-methods': posPaymentMethodsRead.state,
    'loyalty-programs': loyaltyProgramsRead.state,
    'loyalty-cards': loyaltyCardsRead.state,
  };
  type SalesTab = keyof typeof dataState;
  const tabUsable = (tab: string | undefined) =>
    tab == null || !(tab in dataState) || canUseModuleData(dataState[tab as SalesTab]);
  const actionTabs: Record<string, SalesTab> = {
    createSaleOrder: 'orders', createPricelist: 'pricelists', createPricelistItem: 'pricelist-items',
    createSaleOrderLine: 'order-lines', updateSaleOrderLine: 'order-lines', createReturnOrder: 'returns',
    createPickingBatch: 'deliveries', createDeliveryPriceRule: 'delivery-price-rules',
    createDeliveryCarrier: 'delivery-carriers', createShippingMethod: 'shipping-methods',
    createPaymentMethod: 'pos-payment-methods', createLoyaltyProgram: 'loyalty-programs',
    createLoyaltyCard: 'loyalty-cards',
  };
  const quickActionUsable = quickActionForm == null || tabUsable(actionTabs[quickActionForm.action]);
  const csvSourceState = csvKind == null ? undefined : dataState[csvKind === 'order' ? 'ops' : 'order-lines'];
  const chatterUsable = chatterTarget == null || tabUsable(activeTab);
  const fulfillmentUsable = tabUsable('fulfillment');
  const returnsUsable = tabUsable('returns');
  const opsUsable = tabUsable('ops');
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
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
    onActivationSaved?: (recordId: string) => void,
  ) => {
    const invalidInput = () => new Error(t('sales.forms.refinement.invalidInput', { defaultValue: 'Check the required choices and entered values. Your entries have been retained.' }));
    if (!tabUsable(actionTabs[action])) throw new Error('Required data is unavailable. Refresh and try again.');
    if (action === 'createSaleOrder') {
      if ([contactsRead.state, priceChoicesState, { status: warehouseStatus }].some((state) => state.status !== "ready")) throw new Error(t("sales.forms.refinement.requiredChoicesUnavailable", { defaultValue: "Required choices are not available. Wait for loading to finish or refresh to try again. Your entries have been retained." }));
      const p = toCreateSaleOrderParams(formData, quotationPricelists, operatingCompanyId);
      if (!p || !warehouseFieldOptions.some((choice) => choice.value === String(p.warehouseId))) throw new Error(t('sales.forms.refinement.requiredOrderContext', { defaultValue: 'Choose a customer, an available price list with a currency, and a warehouse. Your entries have been retained.' }));
      const saved = await createSaleOrder.mutateAsync(p);
      phCapture('sale_order_created', { organization_id: organizationId });
      if (onActivationSaved) {
        if (!saved.orderId) throw new Error(t('common.formSubmit.failed'));
        onActivationSaved(saved.orderId);
        return;
      }
      if (saved.orderId) router.push(`/sales/orders/${saved.orderId}?tab=lines&created=1`);
      else {
        setSavedQuotationNotice(true);
        navigateToSalesTab('orders');
      }
    } else if (action === 'createPricelist') {
      const p = toCreatePricelistParams(formData, operatingCompanyId);
      if (!p) throw invalidInput();
      await createPricelist.mutateAsync(p);
    } else if (action === 'createPricelistItem') {
      const p = toCreatePricelistItemParams(formData);
      if (!p) throw invalidInput();
      await createPricelistItem.mutateAsync(p);
    } else if (action === 'createSaleOrderLine') {
      const params = toCreateSaleOrderLineParams(formData);
      const orderId = formData.orderId;
      if (params == null || orderId === '' || orderId == null) throw new Error(t('sales.forms.refinement.requiredLineContext', { defaultValue: 'Choose the order, product and unit of measure, then check quantity and price. Your entries have been retained.' }));
      await saleOrderLineWorkflow.create.execute({ orderId: String(orderId), params });
    } else if (action === 'updateSaleOrderLine') {
      const lineId = formData.lineId;
      const params = toUpdateSaleOrderLineParams(formData);
      if (params == null || lineId === '' || lineId == null) throw new Error(t('sales.forms.refinement.requiredLineContext', { defaultValue: 'Choose the order, product and unit of measure, then check quantity and price. Your entries have been retained.' }));
      await saleOrderLineWorkflow.update.execute({ lineId: String(lineId), params });
    } else if (action === 'createReturnOrder') {
      const params = toCreateReturnOrderParams(formData);
      if (!params) throw invalidInput();
      if (params) {
        await returnOrderWorkflow.create.execute(
          { saleOrderId: params.saleOrderId != null ? String(params.saleOrderId) : undefined, params },
          { navigateToNext: true },
        );
      }
    } else if (action === 'createPickingBatch') {
      const p = toCreatePickingBatchParams(formData);
      if (!p) throw invalidInput();
      await createPickingBatch.mutateAsync(p);
    } else if (action === 'createDeliveryPriceRule') {
      const p = toCreateDeliveryPriceRuleParams(formData);
      if (!p) throw invalidInput();
      await createDeliveryPriceRule.mutateAsync(p);
    } else if (action === 'createDeliveryCarrier') {
      const p = toCreateDeliveryCarrierParams(formData);
      if (!p) throw invalidInput();
      await createDeliveryCarrier.mutateAsync(p);
    } else if (action === 'createShippingMethod') {
      const p = toCreateShippingMethodParams(formData);
      if (!p) throw invalidInput();
      await createShippingMethod.mutateAsync(p);
    } else if (action === 'createPaymentMethod') {
      const p = toCreatePaymentMethodParams(formData);
      if (!p) throw invalidInput();
      await createPaymentMethod.mutateAsync(p);
    } else if (action === 'createLoyaltyProgram') {
      const p = toCreateLoyaltyProgramParams(formData);
      if (!p) throw invalidInput();
      await createLoyaltyProgram.mutateAsync(p);
    } else if (action === 'createLoyaltyCard') {
      const programId = nullableBigIntU64(formData.programId);
      const code = String(formData.code ?? '').trim();
      const points = Number(formData.points);
      if (programId == null || !code || !Number.isFinite(points)) throw invalidInput();
      const partnerRaw = formData.partnerId;
      const partnerId = partnerRaw === '' || partnerRaw == null ? null : nullableBigIntU64(partnerRaw);
      if (partnerRaw !== '' && partnerRaw != null && partnerId == null) throw invalidInput();
      await createLoyaltyCard.mutateAsync({
        partnerId,
        programId,
        code,
        points,
      });
    } else {
      throw new Error(t('sales.forms.refinement.unsupportedAction'));
    }
  };

  const isFormMutationPending =
    createSaleOrder.isPending ||
    createPricelist.isPending ||
    createPricelistItem.isPending ||
    createPickingBatch.isPending ||
    saleOrderWorkflow.isPending ||
    saleOrderLineWorkflow.isPending ||
    updatePricelist.isPending ||
    deletePricelist.isPending ||
    deletePricelistItem.isPending ||
    startPickingBatch.isPending ||
    completePickingBatch.isPending ||
    cancelPickingBatch.isPending ||
    createDeliveryCarrier.isPending ||
    createDeliveryPriceRule.isPending ||
    createShippingMethod.isPending ||
    createPaymentMethod.isPending ||
    createLoyaltyProgram.isPending ||
    createLoyaltyCard.isPending ||
    returnOrderWorkflow.isPending ||
    importSaleOrderCsv.isPending ||
    importSaleOrderLineCsv.isPending ||
    computeInvoiceTotals.isPending ||
    pickingWorkflow.isPending;

  return (
    <EntityLabelsProvider value={entityLabels}>
      <RecordCreationRecovery organizationId={orgId} companyId={operatingCompanyId} refreshKey={isFormMutationPending} models={[
        { model: 'sale_order', canRead: permissionsReady === true && checkPermission('sale_order', 'read').allowed && ordersRead.state.status === 'ready' },
      ]} />
      {savedQuotationNotice && <p role="status" className="mx-4 mb-3 rounded-lg border p-4 text-sm">{t('sales.workspace.savedOpenQuotation', { defaultValue: 'Quotation saved. Open it from Quotations & orders to add products.' })}</p>}
      {activeTab === 'orders' && ordersRead.state.status === 'ready' ? (
        <div className="mx-4 empty:hidden [&:not(:empty)]:mb-3">
          <OrderSummaryNotices
            lines={orderLinesRead.state}
            transfers={stockPickingsRead.state}
            invoices={accountMovesRead.state}
            customFields={orderFieldsState}
          />
        </div>
      ) : null}
      <ModuleWorkView
        organizationId={organizationId}
        quickCreate={{
          companyId: operatingCompanyId,
          readiness: mergeModuleStates([contactsRead.state, priceChoicesState]),
        }}
        assistantFormBlocked={quickActionForm !== null || partialDeliveryPicking !== null || cancelPickingTarget !== null || creditReturnOrderId !== null || openReturnForm || chatterTarget !== null}
        config={config}
        dashboardCompositionOwned
        dashboardContent={<CompanyModuleInsights input={{ module: "sales", organizationId, companyId: operatingCompanyId, records: { rows: orders, state: ordersRead.state }, currencies: { rows: currencies, state: moduleQueryState(currenciesQuery) } }} sections={liveSections} />}
        data={data}
        dataLoading={{ orders: ordersLoading }}
        dataState={dataState}
        kpiStrips={kpiStrips}
        onFormSubmit={handleFormSubmit}
        isPending={isFormMutationPending}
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
      {chatterTarget && chatterUsable ? (
        <>
          <RecordChatterDialog
            key={`${chatterTarget.resModel}-${chatterTarget.resId.toString()}`}
            open
            onOpenChange={(open) => {
              if (!open) setChatterTarget(null);
            }}
            organizationId={organizationId}
            resModel={chatterTarget.resModel}
            resId={chatterTarget.resId}
            recordTitle={chatterTarget.recordTitle}
          />
          <div className="mx-4 mb-4 max-w-3xl">
            <RecordDocumentAttachments
              organizationId={orgId}
              resModel={chatterTarget.resModel}
              resId={chatterTarget.resId}
              title={`Attachments — ${chatterTarget.recordTitle ?? chatterTarget.resModel}`}
            />
          </div>
        </>
      ) : null}
      <RuntimeFormModal
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        staticConfig={quickActionForm?.action === 'createSaleOrder' ? saleOrderFormConfig : quickActionForm?.form ?? saleOrderFormConfig}
        moduleId="sales"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit('dashboard', quickActionForm.action, formData);
            setQuickActionForm(null);
          }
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
          isImportPending={importSaleOrderCsv.isPending || importSaleOrderLineCsv.isPending}
          onImport={async (csvData) => {
            await importSaleOrderCsv.mutateAsync(csvData);
          }}
          onImportLines={async (lineCsv) => {
            await importSaleOrderLineCsv.mutateAsync(lineCsv);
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
      {csvKind && csvKind !== 'order' && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={"sale_order_line"}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            await importSaleOrderLineCsv.mutateAsync(text);
          }}
        />
      ) : null}
      {partialDeliveryPicking != null && fulfillmentUsable && partialDeliveryFormConfig ? (
        <FormModal
          key={`partial-delivery-${String(pickingRowId(partialDeliveryPicking))}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setPartialDeliveryPicking(null);
              setPartialDeliveryError(null);
            }
          }}
          config={partialDeliveryFormConfig}
          closeOnSubmit={false}
          submitError={partialDeliveryError}
          isPending={pickingWorkflow.isPending}
          onSubmit={async (formData) => {
            setPartialDeliveryError(null);
            if (assignedMovesForPartialDelivery.length === 0) {
              setPartialDeliveryError(t('sales.forms.partialDelivery.errors.noAssignedMoves'));
              return;
            }
            const pickingId = pickingRowId(partialDeliveryPicking);
            if (pickingId == null) return;
            try {
              const plan = planPartialDelivery(
                assignedMovesForPartialDelivery.map((move) => ({
                  moveId: String(move.id),
                  orderedQty: Number(move.productUomQty ?? move.product_uom_qty ?? 0),
                })),
                formData,
              );
              if (!plan.ok) {
                setPartialDeliveryError(t(`sales.forms.partialDelivery.errors.${plan.error}`));
                return;
              }
              await pickingWorkflow.partialValidate.execute({
                pickingId: String(pickingId),
                shortMoves: plan.shortMoves,
                createBackorder: formData.createBackorder === true,
              });
              setPartialDeliveryPicking(null);
            } catch (e) {
              setPartialDeliveryError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      ) : null}
      {cancelPickingTarget != null && fulfillmentUsable && cancelPickingFormConfig ? (
        <FormModal
          key={`cancel-picking-${String(pickingRowId(cancelPickingTarget))}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setCancelPickingTarget(null);
              setCancelPickingError(null);
            }
          }}
          config={cancelPickingFormConfig}
          closeOnSubmit={false}
          submitError={cancelPickingError}
          isPending={pickingWorkflow.isPending}
          onSubmit={async (formData) => {
            setCancelPickingError(null);
            if (formData.confirmCancel !== true) {
              setCancelPickingError(t('common.validation.required'));
              return;
            }
            const id = pickingRowId(cancelPickingTarget);
            if (id == null) return;
            try {
              await pickingWorkflow.cancel.execute(String(id));
              setCancelPickingTarget(null);
            } catch (e) {
              setCancelPickingError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      ) : null}
      {opsUsable && formDialog}
      {quotationDocument ? (
        <QuotationDocumentDialog
          key={`${organizationId}:${quotationDocument.companyId}:${quotationDocument.orderId}:${quotationDocument.identity}`}
          organizationId={organizationId}
          {...quotationDocument}
          onClose={() => setQuotationDocument(null)}
        />
      ) : null}
      <FormModal
        open={openReturnForm && returnsUsable}
        onOpenChange={(open) => {
          setOpenReturnForm(open);
          if (!open) setCreateReturnError(null);
        }}
        config={returnOrderFormConfig}
        closeOnSubmit={false}
        submitError={createReturnError}
        isPending={returnOrderWorkflow.isPending}
        onSubmit={async (formData) => {
          setCreateReturnError(null);
          const params = toCreateReturnOrderParams(formData);
          if (!params) return;
          try {
            await returnOrderWorkflow.create.execute(
              { saleOrderId: params.saleOrderId != null ? String(params.saleOrderId) : undefined, params },
              { navigateToNext: true },
            );
            setOpenReturnForm(false);
          } catch (e) {
            setCreateReturnError(e instanceof Error ? e.message : String(e));
          }
        }}
      />
      {creditReturnOrderId != null && returnsUsable ? (
        <RuntimeFormModal
          key={`credit-return-${creditReturnOrderId.toString()}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setCreditReturnOrderId(null);
              setCreditReturnOrderError(null);
            }
          }}
          staticConfig={createInvoiceFormConfig}
          moduleId="sales"
          formId="create-invoice-from-sale-order"
          organizationId={organizationId}
          roleId={runtimeRoleId}
          preferStdbVisibility
          foldCustomFieldsIntoMetadata={false}
          closeOnSubmit={false}
          submitError={creditReturnOrderError}
          isPending={returnOrderWorkflow.isPending}
          onSubmit={async (formData) => {
            setCreditReturnOrderError(null);
            const params = toCreateCreditNoteFromReturnOrderParams(formData);
            if (!params) {
              setCreditReturnOrderError(t('common.validation.required'));
              return;
            }
            try {
              await returnOrderWorkflow.createCreditNote.execute(
                { returnOrderId: String(creditReturnOrderId), params },
                { navigateToNext: true },
              );
              setCreditReturnOrderId(null);
            } catch (e) {
              setCreditReturnOrderError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      ) : null}
    </EntityLabelsProvider>
  );
}
