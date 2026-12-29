'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
  addLandedCostLineForm,
  csvImportForm,
  editLandedCostForm,
  editPartnerBankForm,
  editSupplierIntakeForm,
  labelsFromOptions,
  mergeFieldDefaultValues,
  mergeSelectOptionsForFields,
  newLandedCostForm,
  newPartnerBankForm,
  newPurchaseOrderForm,
  newPurchaseRequisitionForm,
  newSupplierIntakeForm,
  removeLandedCostLineForm,
  reviewSupplierIntakeForm,
  withSelectQuickCreate,
} from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui';
import { currencyCodeMap } from '@lumiere/ui/lib/kpi-tiles';
import {
  contactRowsToVendorSelectOptions,
  currencyOptionsFromRows,
  departmentRowsToSelectOptions,
  partnerBankRowsToSelectOptions,
  paymentTermRowsToSelectOptions,
  pricelistRowsToSelectOptions,
  productRowsToSelectOptions,
  purchaseOrderLineRowsToEditOptions,
  purchaseOrderLineRowsToInvoiceOptions,
  purchaseOrderRowsToSelectOptions,
  uomRowsToSelectOptions,
  warehouseRowsToSelectOptions,
} from '@/lib/form-lookup';
import { useProductionLots } from '@lumiere/query-hooks/hooks/inventory';
import { recordOptions } from '@/lib/linked-options';
import { usePartnerQuickCreate } from '@/lib/use-partner-quick-create';
import { requisitionCanCreateRfq } from '../purchasing-action-gates';
import { billLookupOptions, purchaseOrderFormConfigs } from '../purchase-order-dialogs';
import {
  draftLandedCostRowsToSelectOptions,
  stockPickingRowsToSelectOptions,
  supplierIntakeRowsToSelectOptions,
  type PurchasingCsvImportKind,
} from '../lib/purchasing-row-helpers';
import type {
  AccountMoveLineSummaryRow,
  AccountMoveSummaryRow,
  CurrencyPrecisionRow,
  PurchaseOrderLineSummaryRow,
  PurchaseOrderSummaryRow,
  PurchaseReturnLineRow,
  PurchaseReturnSummaryRow,
} from '../lib/vendor-return-credit-preview';
import type { PurchasingDataState } from './use-purchasing-data';

export interface UsePurchasingFormsParams {
  orgId: bigint;
  companyId: bigint | undefined;
  purchasingData: PurchasingDataState;
  csvKind: PurchasingCsvImportKind | null;
  receiveLineOptions: Array<{ value: string; label: string }>;
}

export function usePurchasingForms({
  orgId,
  companyId,
  purchasingData,
  csvKind,
  receiveLineOptions,
}: UsePurchasingFormsParams) {
  const { t } = useTranslation();
  const { data: lots = [] } = useProductionLots(orgId, undefined, companyId != null, companyId);
  const vendorQuickCreate = usePartnerQuickCreate(orgId, companyId, 'vendor');
  const {
    orders,
    lines,
    requisitions,
    allContacts,
    contactsReferenceStatus,
    pricelistsRead,
    pricelists,
    productsRead,
    products,
    uomsRead,
    uoms,
    stockPickings,
    accountMoves,
    accountMoveLines,
    landedCosts,
    landedCostLines,
    supplierIntakes,
    rfqs,
    rfqBids,
    purchaseReturns,
    purchaseReturnLines,
    partnerBanks,
    departments,
    accountJournals,
    accountAccounts,
    paymentTerms,
    currencies,
    warehouses,
    productLabel,
  } = purchasingData;

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null;
    const titleKey: Record<PurchasingCsvImportKind, string> = {
      order: 'purchasing.csvImport.ordersTitle',
      orderLine: 'purchasing.csvImport.orderLinesTitle',
      supplierInfo: 'purchasing.csvImport.supplierInfoTitle',
    };
    return csvImportForm(t, t(titleKey[csvKind]));
  }, [csvKind, t]);

  const vendorFieldOptions = useMemo(() => {
    if (contactsReferenceStatus) {
      return [{ value: '', label: `Contacts: ${contactsReferenceStatus}`, disabled: true }];
    }
    const fromApi = contactRowsToVendorSelectOptions(allContacts);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noVendors'), disabled: true }];
  }, [allContacts, contactsReferenceStatus, t]);

  const departmentFieldOptions = useMemo(() => {
    const fromApi = departmentRowsToSelectOptions(departments as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noDepartments'), disabled: true }];
  }, [departments, t]);

  const pricelistFieldOptions = useMemo(() => {
    if (
      pricelistsRead.state.status === 'loading' ||
      pricelistsRead.state.status === 'denied' ||
      pricelistsRead.state.status === 'error'
    ) {
      const label =
        pricelistsRead.state.status === 'loading'
          ? t('purchasing.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : pricelistsRead.state.status === 'denied'
            ? t('purchasing.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('purchasing.forms.refinement.lookupFailed', {
                defaultValue: 'Choices could not be loaded. Refresh to try again.',
              });
      return [{ value: '', label, disabled: true }];
    }
    const currencyCodes = currencyCodeMap(currencies);
    const fromApi = pricelistRowsToSelectOptions(pricelists).map((option) => {
      const row = pricelists.find((candidate) => String(candidate.id) === option.value);
      const code = currencyCodes.get(String(row?.currencyId));
      return { ...option, label: code ? `${option.label} · ${code}` : option.label };
    });
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noPricelists'), disabled: true }];
  }, [pricelists, t, pricelistsRead.state.status, currencies]);

  const warehouseSelectOptions = useMemo(() => {
    const fromApi = warehouseRowsToSelectOptions(warehouses as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [
      {
        value: '',
        label: t('common.lookup.noWarehouses', { defaultValue: 'No warehouses' }),
        disabled: true,
      },
    ];
  }, [warehouses, t]);

  const productFieldOptions = useMemo(() => {
    if (
      productsRead.state.status === 'loading' ||
      productsRead.state.status === 'denied' ||
      productsRead.state.status === 'error'
    ) {
      const label =
        productsRead.state.status === 'loading'
          ? t('purchasing.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : productsRead.state.status === 'denied'
            ? t('purchasing.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('purchasing.forms.refinement.lookupFailed', {
                defaultValue: 'Choices could not be loaded. Refresh to try again.',
              });
      return [{ value: '', label, disabled: true }];
    }
    const fromApi = productRowsToSelectOptions(products);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noProducts'), disabled: true }];
  }, [products, t, productsRead.state.status]);

  const {
    journalOptions: purchaseJournalFieldOptions,
    expenseOptions: expenseAccountFieldOptions,
    payableOptions: payableAccountFieldOptions,
  } = useMemo(
    () => billLookupOptions(t, accountJournals as EntityRow[], accountAccounts as EntityRow[]),
    [t, accountJournals, accountAccounts],
  );

  const uomFieldOptions = useMemo(() => {
    if (
      uomsRead.state.status === 'loading' ||
      uomsRead.state.status === 'denied' ||
      uomsRead.state.status === 'error'
    ) {
      const label =
        uomsRead.state.status === 'loading'
          ? t('purchasing.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : uomsRead.state.status === 'denied'
            ? t('purchasing.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('purchasing.forms.refinement.lookupFailed', {
                defaultValue: 'Choices could not be loaded. Refresh to try again.',
              });
      return [{ value: '', label, disabled: true }];
    }
    const fromApi = uomRowsToSelectOptions(uoms);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
  }, [uoms, t, uomsRead.state.status]);

  const paymentTermFieldOptions = useMemo(() => {
    const fromApi = paymentTermRowsToSelectOptions(paymentTerms as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: '—' }];
  }, [paymentTerms]);

  const draftPoOptions = useMemo(
    () => purchaseOrderRowsToSelectOptions(orders as EntityRow[], { draftOnly: true }),
    [orders],
  );

  const invoiceLineOptions = useMemo(
    () => purchaseOrderLineRowsToInvoiceOptions(lines as EntityRow[], productLabel),
    [lines, productLabel],
  );

  const purchaseOrderFormConfig = useMemo(
    () =>
      withSelectQuickCreate(
        mergeSelectOptionsForFields(newPurchaseOrderForm(t), {
          partnerId: vendorFieldOptions,
          pricelistId: pricelistFieldOptions,
          paymentTermId: paymentTermFieldOptions,
        }),
        'partnerId',
        vendorQuickCreate,
      ),
    [t, vendorQuickCreate, vendorFieldOptions, pricelistFieldOptions, paymentTermFieldOptions],
  );

  const purchaseRequisitionFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newPurchaseRequisitionForm(t), {
        vendorId: vendorFieldOptions,
        departmentId: departmentFieldOptions,
        productId: productFieldOptions,
        uomId: uomFieldOptions,
      }),
    [t, vendorFieldOptions, departmentFieldOptions, productFieldOptions, uomFieldOptions],
  );

  const editPurchaseOrderFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.editHeader(t, {
        orderOptions: draftPoOptions,
        vendorOptions: vendorFieldOptions,
        paymentTerms: paymentTerms as EntityRow[],
      }),
    [t, draftPoOptions, vendorFieldOptions, paymentTerms],
  );

  const addLineFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.addLine(t, {
        orderOptions: draftPoOptions,
        productOptions: productFieldOptions,
        uomOptions: uomFieldOptions,
      }),
    [t, draftPoOptions, productFieldOptions, uomFieldOptions],
  );

  const receiveLineFormConfig = useMemo(
    () => purchaseOrderFormConfigs.receive(t, {
      lineOptions: receiveLineOptions,
      lotOptions: recordOptions(
        lots.filter((lot) => (lines as EntityRow[]).some((row) => String(row.productId) === String(lot.productId))),
        (lot) => [lot.name, productLabel(String(lot.productId))].join(' · '),
      ),
    }),
    [t, receiveLineOptions, lots, lines, productLabel],
  );

  const invoiceLineFormConfig = useMemo(
    () => purchaseOrderFormConfigs.invoiceLine(t, { lineOptions: invoiceLineOptions }),
    [t, invoiceLineOptions],
  );

  const editLineOptions = useMemo(
    () => purchaseOrderLineRowsToEditOptions(lines as EntityRow[], productLabel),
    [lines, productLabel],
  );

  const editLineFormConfig = useMemo(
    () =>
      purchaseOrderFormConfigs.editLine(t, {
        lineOptions: editLineOptions,
        productOptions: productFieldOptions,
        uomOptions: uomFieldOptions,
      }),
    [t, editLineOptions, productFieldOptions, uomFieldOptions],
  );

  const currencyFieldOptions = useMemo(() => currencyOptionsFromRows(currencies), [currencies]);
  const defaultCurrencyId = currencyFieldOptions[0]?.value ?? '';

  const operationDialogOptions = useMemo(() => {
    const submittedBids = (rfqBids as EntityRow[]).filter(
      (row) => String(row.state ?? '').toLowerCase() === 'submitted',
    );
    const accountLabelById = new Map<string, string>();
    for (const account of accountAccounts as EntityRow[]) {
      const id = String(account.id ?? '');
      if (!id) continue;
      const code = account.code ? `${String(account.code)} ` : '';
      accountLabelById.set(id, `${code}${String(account.name ?? `Account ${id}`)}`.trim());
    }
    const journalLabelById = new Map<string, string>();
    for (const journal of accountJournals as EntityRow[]) {
      const id = String(journal.id ?? '');
      if (!id) continue;
      const code = journal.code ? `${String(journal.code)} · ` : '';
      journalLabelById.set(id, `${code}${String(journal.name ?? `Journal ${id}`)}`.trim());
    }
    const productLabelById = new Map<string, string>();
    for (const product of products as EntityRow[]) {
      const id = String(product.id ?? '');
      if (!id) continue;
      productLabelById.set(id, productLabel(id));
    }
    const purchaseOrderLines = (lines as EntityRow[])
      .filter((row) => Number(row.qtyReceived ?? row.qty_received ?? 0) > 0)
      .map((row) => {
        const lineId = String(row.id ?? '');
        const orderId = String(row.orderId ?? row.order_id ?? '');
        const productId = String(row.productId ?? row.product_id ?? '');
        const qtyReceived = Number(row.qtyReceived ?? row.qty_received ?? 0);
        const qtyInvoiced = Number(row.qtyInvoiced ?? row.qty_invoiced ?? 0);
        const priceUnit = Number(row.priceUnit ?? row.price_unit ?? 0);
        return {
          value: lineId,
          orderId,
          partnerId: String(row.partnerId ?? row.partner_id ?? ''),
          productId,
          productUom: String(row.productUom ?? row.product_uom ?? ''),
          priceUnit,
          qtyReceived,
          qtyInvoiced,
          label: `#${lineId} · ${productLabel(productId)} · recv ${qtyReceived} · billed ${qtyInvoiced} @ ${priceUnit}`,
        };
      });
    return {
      requisitions: (requisitions as EntityRow[]).filter(requisitionCanCreateRfq).map((row) => ({
        value: String(row.id ?? ''),
        label: String(row.name ?? row.origin ?? `Requisition ${String(row.id ?? '')}`),
      })),
      rfqs: (rfqs as EntityRow[])
        .filter((row) => !['awarded', 'cancelled'].includes(String(row.state ?? '')))
        .map((row) => ({
          value: String(row.id ?? ''),
          label: String(row.name ?? `RFQ ${String(row.id ?? '')}`),
          currencyId: String(row.currencyId ?? row.currency_id ?? ''),
        })),
      rfqBids: submittedBids.map((row) => ({
        value: String(row.id ?? ''),
        rfqId: String(row.rfqId ?? row.rfq_id ?? ''),
        label: `Bid ${String(row.id ?? '')} · Vendor ${String(row.partnerId ?? row.partner_id ?? '')} · ${String(row.priceUnit ?? row.price_unit ?? '')}`,
      })),
      vendors: vendorFieldOptions.filter((option) => option.value !== ''),
      products: productFieldOptions.filter((option) => option.value !== ''),
      uoms: uomFieldOptions.filter((option) => option.value !== ''),
      purchaseOrders: (orders as EntityRow[]).map((row) => ({
        value: String(row.id ?? ''),
        label: String(row.name ?? `Purchase order ${String(row.id ?? '')}`),
      })),
      purchaseOrderLines,
      purchaseReturns: purchaseReturns.map((row) => ({
        value: String(row.id ?? ''),
        label: String(row.name ?? `Purchase return ${String(row.id ?? '')}`),
      })),
      journals: purchaseJournalFieldOptions.filter((option) => option.value !== ''),
      expenseAccounts: expenseAccountFieldOptions.filter((option) => option.value !== ''),
      payableAccounts: payableAccountFieldOptions.filter((option) => option.value !== ''),
      vendorCreditContext: {
        purchaseReturns: purchaseReturns as readonly PurchaseReturnSummaryRow[],
        purchaseReturnLines: purchaseReturnLines as readonly PurchaseReturnLineRow[],
        purchaseOrders: orders as readonly PurchaseOrderSummaryRow[],
        purchaseOrderLines: lines as readonly PurchaseOrderLineSummaryRow[],
        accountMoves: accountMoves as readonly AccountMoveSummaryRow[],
        accountMoveLines: accountMoveLines as readonly AccountMoveLineSummaryRow[],
        currencies: currencies as readonly CurrencyPrecisionRow[],
        accountLabelById,
        journalLabelById,
        productLabelById,
      },
    };
  }, [
    requisitions,
    rfqs,
    rfqBids,
    vendorFieldOptions,
    productFieldOptions,
    uomFieldOptions,
    orders,
    lines,
    products,
    productLabel,
    purchaseReturns,
    purchaseReturnLines,
    accountMoves,
    accountMoveLines,
    accountAccounts,
    accountJournals,
    currencies,
    purchaseJournalFieldOptions,
    expenseAccountFieldOptions,
    payableAccountFieldOptions,
  ]);

  const entityLabels = useMemo(
    () => ({
      partnerId: labelsFromOptions(vendorFieldOptions),
      vendorId: labelsFromOptions(vendorFieldOptions),
      productId: labelsFromOptions(productFieldOptions),
      currencyId: labelsFromOptions(currencyFieldOptions),
    }),
    [vendorFieldOptions, productFieldOptions, currencyFieldOptions],
  );

  const partnerBankFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newPartnerBankForm(t), {
          partnerId: vendorFieldOptions,
          currencyId: currencyFieldOptions,
        }),
        { currencyId: defaultCurrencyId },
      ),
    [t, vendorFieldOptions, currencyFieldOptions, defaultCurrencyId],
  );

  const partnerBankEditOptions = useMemo(
    () => partnerBankRowsToSelectOptions(partnerBanks as EntityRow[]),
    [partnerBanks],
  );

  const editPartnerBankFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editPartnerBankForm(t), {
        bankId: partnerBankEditOptions,
      }),
    [t, partnerBankEditOptions],
  );

  const stockPickingFieldOptions = useMemo(() => {
    const fromApi = stockPickingRowsToSelectOptions(stockPickings as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [
      {
        value: '',
        label: t('purchasing.forms.newLandedCost.fields.pickingPlaceholder'),
        disabled: true,
      },
    ];
  }, [stockPickings, t]);

  const draftLandedCostOptions = useMemo(
    () => draftLandedCostRowsToSelectOptions(landedCosts as EntityRow[]),
    [landedCosts],
  );

  const supplierIntakeOptions = useMemo(
    () => supplierIntakeRowsToSelectOptions(supplierIntakes as EntityRow[]),
    [supplierIntakes],
  );

  const reviewableSupplierIntakeOptions = useMemo(
    () =>
      supplierIntakeRowsToSelectOptions(supplierIntakes as EntityRow[], {
        reviewableOnly: true,
      }),
    [supplierIntakes],
  );

  const landedCostFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newLandedCostForm(t), {
          pickingId: stockPickingFieldOptions,
          currencyId: currencyFieldOptions,
        }),
        { currencyId: String(defaultCurrencyId) },
      ),
    [t, stockPickingFieldOptions, currencyFieldOptions, defaultCurrencyId],
  );

  const editLandedCostFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editLandedCostForm(t), {
        landedCostId: draftLandedCostOptions,
        currencyId: currencyFieldOptions,
      }),
    [t, draftLandedCostOptions, currencyFieldOptions],
  );

  const addLandedCostLineFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(addLandedCostLineForm(t), {
          landedCostId: draftLandedCostOptions,
          productId: productFieldOptions,
          currencyId: currencyFieldOptions,
        }),
        { currencyId: String(defaultCurrencyId) },
      ),
    [t, draftLandedCostOptions, productFieldOptions, currencyFieldOptions, defaultCurrencyId],
  );

  const removeLandedCostLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(removeLandedCostLineForm(t), {
        lineId: landedCostLines.map((line) => ({
          value: String(line.id ?? ''),
          label: `#${String(line.id ?? '')} · LC ${String(line.landedCostId ?? '')} · ${typeof line.priceUnit === 'number' && Number.isFinite(line.priceUnit) ? line.priceUnit.toLocaleString() : '—'}`,
        })),
      }),
    [t, landedCostLines],
  );

  const supplierIntakeFormConfig = useMemo(() => newSupplierIntakeForm(t), [t]);

  const reviewSupplierIntakeFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(reviewSupplierIntakeForm(t), {
        intakeId: reviewableSupplierIntakeOptions,
      }),
    [t, reviewableSupplierIntakeOptions],
  );

  const editSupplierIntakeFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(editSupplierIntakeForm(t), {
        intakeId: supplierIntakeOptions,
      }),
    [t, supplierIntakeOptions],
  );

  return {
    csvFormConfig,
    vendorFieldOptions,
    departmentFieldOptions,
    pricelistFieldOptions,
    warehouseSelectOptions,
    productFieldOptions,
    purchaseJournalFieldOptions,
    expenseAccountFieldOptions,
    payableAccountFieldOptions,
    uomFieldOptions,
    paymentTermFieldOptions,
    draftPoOptions,
    invoiceLineOptions,
    purchaseOrderFormConfig,
    purchaseRequisitionFormConfig,
    editPurchaseOrderFormConfig,
    addLineFormConfig,
    receiveLineFormConfig,
    invoiceLineFormConfig,
    editLineFormConfig,
    currencyFieldOptions,
    defaultCurrencyId,
    operationDialogOptions,
    entityLabels,
    partnerBankFormConfig,
    editPartnerBankFormConfig,
    landedCostFormConfig,
    editLandedCostFormConfig,
    addLandedCostLineFormConfig,
    removeLandedCostLineFormConfig,
    supplierIntakeFormConfig,
    reviewSupplierIntakeFormConfig,
    editSupplierIntakeFormConfig,
  };
}

export type PurchasingFormsState = ReturnType<typeof usePurchasingForms>;
