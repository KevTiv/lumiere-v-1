'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import type { EntityRow } from '@lumiere/ui';
import {
  canUseModuleData,
  mergeModuleStates,
  moduleCollection,
  moduleQueryState,
} from '@lumiere/ui/lib/module-data-state';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import type { TransitionNotice } from '@lumiere/erp-workflows';
import { usePurchasingWorkflow } from '@lumiere/query-hooks/hooks/purchasing-workflow';
import { useCreateWorkflowDelegation } from '@lumiere/query-hooks/hooks/approvals';
import {
  usePurchaseOrders,
  usePurchaseOrdersToApprove,
  usePurchaseOrdersPartialReceipt,
  usePurchaseOrderLinesOverBilled,
  usePurchaseOrderLines,
  usePurchaseRequisitions,
  usePurchaseRfqs,
  usePurchaseRfqBids,
  usePurchaseReturns,
  usePurchaseReturnLines,
  useCreatePurchaseOrder,
  useCreatePurchaseRequisition,
  useAddPurchaseRequisitionLine,
  useAddPurchaseOrderLine,
  useRemovePurchaseOrderLine,
  useInvoicePurchaseOrderLine,
  useUpdatePurchaseOrder,
  useComputePurchaseOrderTotals,
  useComputePurchaseOrderLineTotals,
  useContacts,
  useLandedCosts,
  useLandedCostLines,
  useCreateLandedCost,
  useUpdateLandedCost,
  useDeleteLandedCost,
  useAddLandedCostLine,
  useRemoveLandedCostLine,
  useSupplierIntakes,
  useSubmitSupplierIntake,
  useUpdateSupplierIntake,
  useDeleteSupplierIntake,
  useLockPurchaseOrder,
  useUnlockPurchaseOrder,
  useUpdatePurchaseOrderLine,
  usePurchasingCsvImportMutations,
  usePartnerBanks,
  useUpdatePoReceiptStatus,
  useUpdatePoInvoiceStatus,
  useCreatePartnerBank,
  useUpdatePartnerBank,
  useDeletePartnerBank,
  useCreatePurchaseRfq,
  useAddPurchaseRfqBid,
  useCreatePurchaseReturn,
  useCreatePurchaseBlanketOrder,
  usePurchaseBlanketOrders,
  usePurchaseBlanketOrderLines,
  usePurchaseBlanketReleases,
  useCreatePurchaseContract,
  useUpsertVendorScorecard,
  useSetVendorRiskFlag,
  useCreateConsignmentAgreement,
  useSetCommodityPriceIndex,
  useSetPurchaseApprovalDelegate,
  useCreatePurchasingIntegrationIntent,
  useRecordPurchasingIntegrationResult,
} from '@lumiere/query-hooks/hooks/purchasing';
import { usePricelists } from '@lumiere/query-hooks/hooks/sales';
import {
  useAccountAccounts,
  useAccountJournals,
  useAccountPaymentTerms,
  useAccountMoves,
  useAccountMoveLines,
} from '@lumiere/query-hooks/hooks/accounting';
import {
  useProducts,
  useUoms,
  useStockPickings,
  useWarehouses,
} from '@lumiere/query-hooks/hooks/inventory';
import { useDepartments } from '@lumiere/query-hooks/hooks/hr';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import type { PurchasingOperationDialogRequest } from '../purchasing-operation-dialogs';
import {
  INLINE_ERROR_TRANSITIONS,
  type PurchasingClientLoadedProps,
  type PurchasingCsvImportKind,
} from '../lib/purchasing-row-helpers';

export interface UsePurchasingDataParams {
  props: PurchasingClientLoadedProps;
  orgId: bigint;
}

export function usePurchasingData({ props, orgId }: UsePurchasingDataParams) {
  const { t } = useTranslation();
  const { organizationId, operatingCompanyId, initialContactsState } = props;

  const ordersRead = moduleCollection(usePurchaseOrders(orgId, props.initialOrders));
  const orders = ordersRead.rows;
  const ordersLoading = ordersRead.state.status === 'loading';
  const ordersToApproveRead = moduleCollection(usePurchaseOrdersToApprove(orgId));
  const ordersToApprove = ordersToApproveRead.rows;
  const ordersPartialReceiptRead = moduleCollection(usePurchaseOrdersPartialReceipt(orgId));
  const ordersPartialReceipt = ordersPartialReceiptRead.rows;
  const linesOverBilledRead = moduleCollection(usePurchaseOrderLinesOverBilled(orgId));
  const linesOverBilled = linesOverBilledRead.rows;
  const linesRead = moduleCollection(usePurchaseOrderLines(orgId, props.initialLines));
  const lines = linesRead.rows;
  const requisitionsQuery = usePurchaseRequisitions(orgId, props.initialRequisitions);
  const requisitionsRead = moduleCollection(requisitionsQuery);
  const requisitions = requisitionsRead.rows;
  const contactsQuery = useContacts(
    orgId,
    initialContactsState?.status === 'ready' || initialContactsState?.status === 'empty'
      ? initialContactsState.rows
      : undefined,
  );
  const contactsRead = moduleCollection(contactsQuery);
  const allContacts = contactsRead.rows;
  const contactsReferenceStatus =
    contactsQuery.status === 'success'
      ? undefined
      : initialContactsState?.status === 'denied'
        ? 'Access denied'
        : contactsQuery.status === 'error' || initialContactsState?.status === 'unavailable'
          ? 'Unavailable'
          : 'Loading';
  const pricelistsRead = moduleCollection(usePricelists(orgId, props.initialPricelists));
  const pricelists = pricelistsRead.rows;
  const productsRead = moduleCollection(useProducts(orgId, props.initialProducts));
  const products = productsRead.rows;
  const uomsRead = moduleCollection(useUoms(orgId, props.initialUoms));
  const uoms = uomsRead.rows;
  const receiptQuery = useStockPickings(orgId);
  const { data: stockPickings = [] } = receiptQuery;
  const billQuery = useAccountMoves(orgId);
  const { data: accountMoves = [] } = billQuery;
  const { data: accountMoveLines = [] } = useAccountMoveLines(orgId);
  const landedCostsRead = moduleCollection(useLandedCosts(orgId));
  const landedCosts = landedCostsRead.rows;
  const landedCostLinesRead = moduleCollection(useLandedCostLines(orgId));
  const landedCostLines = landedCostLinesRead.rows;
  const supplierIntakesRead = moduleCollection(useSupplierIntakes(orgId));
  const supplierIntakes = supplierIntakesRead.rows;
  const rfqsRead = moduleCollection(usePurchaseRfqs(orgId));
  const rfqs = rfqsRead.rows;
  const rfqBidsRead = moduleCollection(usePurchaseRfqBids(orgId));
  const rfqBids = rfqBidsRead.rows;
  const purchaseReturnsRead = moduleCollection(usePurchaseReturns(orgId));
  const purchaseReturns = purchaseReturnsRead.rows;
  const purchaseReturnLinesRead = moduleCollection(usePurchaseReturnLines(orgId));
  const purchaseReturnLines = purchaseReturnLinesRead.rows;
  const partnerBanksRead = moduleCollection(usePartnerBanks(orgId, props.initialPartnerBanks));
  const partnerBanks = partnerBanksRead.rows;
  const { data: departments = [] } = useDepartments(orgId, props.initialDepartments);
  const { data: accountJournals = [] } = useAccountJournals(orgId);
  const { data: accountAccounts = [] } = useAccountAccounts(orgId);
  const { data: paymentTerms = [] } = useAccountPaymentTerms(orgId);
  const currenciesQuery = useCurrencies();
  const { data: currencies = [] } = currenciesQuery;
  const { data: blanketOrders = [] } = usePurchaseBlanketOrders(orgId);
  const { data: blanketOrderLines = [] } = usePurchaseBlanketOrderLines(orgId);
  const { data: blanketReleases = [] } = usePurchaseBlanketReleases(orgId);
  const { data: warehouses = [] } = useWarehouses(orgId);

  const createPurchaseOrder = useCreatePurchaseOrder(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const createPurchaseRequisition = useCreatePurchaseRequisition(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const addRequisitionLine = useAddPurchaseRequisitionLine(orgId, operatingCompanyId);
  const workflowSurface = useWorkflowSurface({ organizationId });
  const purchasingWorkflow = usePurchasingWorkflow(
    orgId,
    operatingCompanyId,
    {
      submitRequisition: t('purchasing.actions.submitSelected'),
      approveRequisition: t('purchasing.actions.approveSelected'),
      convertRequisition: t('purchasing.actions.convertToPo', { defaultValue: 'Convert to PO' }),
      closeRequisition: t('purchasing.actions.closeSelected'),
      cancelRequisition: t('purchasing.actions.cancelRequisitions'),
      sendOrder: t('purchasing.actions.sendSelected'),
      confirmOrder: t('purchasing.actions.confirmSelected'),
      cancelOrder: t('purchasing.actions.cancelSelected'),
      createBill: t('purchasing.actions.createBillsFromSelected'),
      receiveLine: t('purchasing.actions.receiveFullOpenQty'),
      awardBid: t('purchasing.ops.awardRfqBid', { defaultValue: 'Award RFQ bid' }),
      reviewIntake: t('purchasing.actions.reviewSelected', { defaultValue: 'Start review' }),
      approveIntake: t('purchasing.actions.approveSelected'),
      holdIntake: t('purchasing.actions.holdSelected'),
      rejectIntake: t('purchasing.actions.rejectSelected'),
      // Table row actions collect an operator-authored reason before executing.
      holdIntakeReason: '',
      rejectIntakeReason: '',
      computeLandedCost: t('purchasing.actions.recalculateTotals'),
      postLandedCost: t('purchasing.actions.postSelected'),
      applyLandedCost: t('purchasing.actions.applySelected'),
      cancelLandedCost: t('purchasing.actions.cancelSelected'),
      confirmReturn: t('purchasing.ops.confirmPurchaseReturn', {
        defaultValue: 'Confirm purchase return',
      }),
      createVendorCredit: t('purchasing.ops.createVendorCredit', {
        defaultValue: 'Create vendor credit',
      }),
      releaseBlanket: t('purchasing.blanketOrders.release', { defaultValue: 'Release to PO' }),
    },
    {
      navigate: workflowSurface.navigate,
      record: workflowSurface.record,
      notify: (notice: TransitionNotice) => {
        // The bill form renders its own failure inline.
        if (notice.kind === 'error' && INLINE_ERROR_TRANSITIONS.has(notice.transitionId)) return;
        workflowSurface.notify(notice);
      },
    },
  );

  const addPurchaseOrderLine = useAddPurchaseOrderLine(orgId);
  const removePurchaseOrderLine = useRemovePurchaseOrderLine(orgId);
  const invoicePurchaseOrderLine = useInvoicePurchaseOrderLine(orgId);
  const updatePurchaseOrder = useUpdatePurchaseOrder(orgId, operatingCompanyId ?? undefined);
  const computePoTotals = useComputePurchaseOrderTotals(orgId);
  const computePoLineTotals = useComputePurchaseOrderLineTotals(orgId);

  const createLandedCost = useCreateLandedCost(orgId, operatingCompanyId ?? undefined);
  const updateLandedCost = useUpdateLandedCost(orgId);
  const deleteLandedCost = useDeleteLandedCost(orgId);
  const addLandedCostLine = useAddLandedCostLine(orgId);
  const removeLandedCostLine = useRemoveLandedCostLine(orgId);

  const submitSupplierIntake = useSubmitSupplierIntake(orgId);
  const updateSupplierIntake = useUpdateSupplierIntake(orgId);
  const deleteSupplierIntake = useDeleteSupplierIntake(orgId);

  const lockPurchaseOrder = useLockPurchaseOrder(orgId);
  const unlockPurchaseOrder = useUnlockPurchaseOrder(orgId);
  const updatePurchaseOrderLine = useUpdatePurchaseOrderLine(orgId);
  const csvImports = usePurchasingCsvImportMutations(orgId, operatingCompanyId);

  const updatePoReceiptStatus = useUpdatePoReceiptStatus(orgId);
  const updatePoInvoiceStatus = useUpdatePoInvoiceStatus(orgId);
  const createPartnerBank = useCreatePartnerBank(orgId, {
    companyId: operatingCompanyId > 0n ? operatingCompanyId : undefined,
  });
  const updatePartnerBank = useUpdatePartnerBank(orgId);
  const deletePartnerBank = useDeletePartnerBank(orgId);

  const createPurchaseRfq = useCreatePurchaseRfq(orgId, operatingCompanyId);
  const addPurchaseRfqBid = useAddPurchaseRfqBid(orgId, operatingCompanyId);
  const createPurchaseReturn = useCreatePurchaseReturn(orgId, operatingCompanyId);

  const createPurchaseBlanketOrder = useCreatePurchaseBlanketOrder(orgId, operatingCompanyId);
  const createPurchaseContract = useCreatePurchaseContract(orgId, operatingCompanyId);
  const upsertVendorScorecard = useUpsertVendorScorecard(orgId, operatingCompanyId);
  const setVendorRiskFlag = useSetVendorRiskFlag(orgId, operatingCompanyId);
  const createConsignmentAgreement = useCreateConsignmentAgreement(orgId, operatingCompanyId);
  const createWorkflowDelegation = useCreateWorkflowDelegation(
    organizationId,
    Number(operatingCompanyId),
  );
  const setPurchaseApprovalDelegate = useSetPurchaseApprovalDelegate(orgId, operatingCompanyId);
  const setCommodityPriceIndex = useSetCommodityPriceIndex(orgId, operatingCompanyId);
  const createPurchasingIntegrationIntent = useCreatePurchasingIntegrationIntent(
    orgId,
    operatingCompanyId,
  );
  const recordPurchasingIntegrationResult = useRecordPurchasingIntegrationResult(
    orgId,
    operatingCompanyId,
  );

  const vendors = useMemo(
    () =>
      allContacts.filter(
        (c) => c.isVendor || (c.supplierRank != null && Number(c.supplierRank) > 0),
      ),
    [allContacts],
  );

  const productLabel = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of products) {
      m.set(String(p.id), String(p.displayName ?? p.name ?? p.defaultCode ?? p.code ?? p.id));
    }
    return (id: string) => m.get(id) ?? `Product ${id}`;
  }, [products]);

  const vendorLabelById = useMemo(() => {
    // Any contact can be a PO partner, not only those flagged as vendors.
    const map = new Map<string, string>();
    for (const contact of [...(allContacts as EntityRow[]), ...(vendors as EntityRow[])]) {
      const label = contact.name ?? contact.displayName;
      if (contact.id != null && label != null) map.set(String(contact.id), String(label));
    }
    return map;
  }, [allContacts, vendors]);

  const dataState = {
    dashboard: mergeModuleStates([
      ordersRead.state,
      ordersToApproveRead.state,
      ordersPartialReceiptRead.state,
      linesOverBilledRead.state,
      linesRead.state,
      moduleQueryState(currenciesQuery),
    ]),
    orders: ordersRead.state,
    lines: linesRead.state,
    requisitions: requisitionsRead.state,
    vendors: contactsRead.state,
    rfqs: rfqsRead.state,
    'rfq-bids': rfqBidsRead.state,
    'purchase-returns': purchaseReturnsRead.state,
    'landed-costs': mergeModuleStates([landedCostsRead.state, landedCostLinesRead.state]),
    'supplier-intakes': supplierIntakesRead.state,
    'partner-banks': partnerBanksRead.state,
  };
  type PurchasingTab = keyof typeof dataState;
  const tabUsable = (tab: string | undefined) =>
    tab == null || !(tab in dataState) || canUseModuleData(dataState[tab as PurchasingTab]);
  const actionTabs: Record<string, PurchasingTab> = {
    updatePurchaseOrder: 'orders',
    createPurchaseOrder: 'orders',
    createPurchaseRequisition: 'requisitions',
    addPurchaseOrderLine: 'lines',
    updatePurchaseOrderLine: 'lines',
    receivePurchaseOrderLine: 'lines',
    invoicePurchaseOrderLine: 'lines',
    createPartnerBank: 'partner-banks',
    updatePartnerBank: 'partner-banks',
    createLandedCost: 'landed-costs',
    updateLandedCost: 'landed-costs',
    addLandedCostLine: 'landed-costs',
    removeLandedCostLine: 'landed-costs',
    submitSupplierIntake: 'supplier-intakes',
    reviewSupplierIntake: 'supplier-intakes',
    updateSupplierIntake: 'supplier-intakes',
  };
  const csvTabs: Record<PurchasingCsvImportKind, PurchasingTab> = {
    order: 'orders',
    orderLine: 'lines',
    supplierInfo: 'vendors',
  };
  const operationTab = (request: PurchasingOperationDialogRequest): PurchasingTab =>
    request.kind === 'create-purchase-return' || request.kind === 'create-vendor-credit'
      ? 'purchase-returns'
      : request.kind === 'create-rfq'
        ? 'rfqs'
        : 'rfq-bids';

  const isFormMutationPending =
    createPurchaseOrder.isPending ||
    updatePurchaseOrder.isPending ||
    createPurchaseRequisition.isPending ||
    purchasingWorkflow.isPending ||
    addPurchaseOrderLine.isPending ||
    removePurchaseOrderLine.isPending ||
    invoicePurchaseOrderLine.isPending ||
    computePoTotals.isPending ||
    computePoLineTotals.isPending ||
    createLandedCost.isPending ||
    updateLandedCost.isPending ||
    deleteLandedCost.isPending ||
    addLandedCostLine.isPending ||
    removeLandedCostLine.isPending ||
    submitSupplierIntake.isPending ||
    updateSupplierIntake.isPending ||
    deleteSupplierIntake.isPending ||
    lockPurchaseOrder.isPending ||
    unlockPurchaseOrder.isPending ||
    updatePurchaseOrderLine.isPending ||
    csvImports.importPurchaseOrder.isPending ||
    csvImports.importPurchaseOrderLine.isPending ||
    csvImports.importSupplierInfo.isPending ||
    createPartnerBank.isPending ||
    updatePartnerBank.isPending ||
    deletePartnerBank.isPending ||
    updatePoReceiptStatus.isPending ||
    updatePoInvoiceStatus.isPending;

  return {
    ordersRead,
    orders,
    ordersLoading,
    ordersToApproveRead,
    ordersToApprove,
    ordersPartialReceiptRead,
    ordersPartialReceipt,
    linesOverBilledRead,
    linesOverBilled,
    linesRead,
    lines,
    requisitionsQuery,
    requisitionsRead,
    requisitions,
    contactsQuery,
    contactsRead,
    allContacts,
    contactsReferenceStatus,
    pricelistsRead,
    pricelists,
    productsRead,
    products,
    uomsRead,
    uoms,
    receiptQuery,
    stockPickings,
    billQuery,
    accountMoves,
    accountMoveLines,
    landedCostsRead,
    landedCosts,
    landedCostLinesRead,
    landedCostLines,
    supplierIntakesRead,
    supplierIntakes,
    rfqsRead,
    rfqs,
    rfqBidsRead,
    rfqBids,
    purchaseReturnsRead,
    purchaseReturns,
    purchaseReturnLinesRead,
    purchaseReturnLines,
    partnerBanksRead,
    partnerBanks,
    departments,
    accountJournals,
    accountAccounts,
    paymentTerms,
    currenciesQuery,
    currencies,
    blanketOrders,
    blanketOrderLines,
    blanketReleases,
    warehouses,
    createPurchaseOrder,
    createPurchaseRequisition,
    addRequisitionLine,
    workflowSurface,
    purchasingWorkflow,
    addPurchaseOrderLine,
    removePurchaseOrderLine,
    invoicePurchaseOrderLine,
    updatePurchaseOrder,
    computePoTotals,
    computePoLineTotals,
    createLandedCost,
    updateLandedCost,
    deleteLandedCost,
    addLandedCostLine,
    removeLandedCostLine,
    submitSupplierIntake,
    updateSupplierIntake,
    deleteSupplierIntake,
    lockPurchaseOrder,
    unlockPurchaseOrder,
    updatePurchaseOrderLine,
    csvImports,
    updatePoReceiptStatus,
    updatePoInvoiceStatus,
    createPartnerBank,
    updatePartnerBank,
    deletePartnerBank,
    createPurchaseRfq,
    addPurchaseRfqBid,
    createPurchaseReturn,
    createPurchaseBlanketOrder,
    createPurchaseContract,
    upsertVendorScorecard,
    setVendorRiskFlag,
    createConsignmentAgreement,
    createWorkflowDelegation,
    setPurchaseApprovalDelegate,
    setCommodityPriceIndex,
    createPurchasingIntegrationIntent,
    recordPurchasingIntegrationResult,
    vendors,
    productLabel,
    vendorLabelById,
    dataState,
    tabUsable,
    actionTabs,
    csvTabs,
    operationTab,
    isFormMutationPending,
  };
}

export type PurchasingDataState = ReturnType<typeof usePurchasingData>;
