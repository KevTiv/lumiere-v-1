'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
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
  mergeSelectOptionsForFields,
  mergeFieldDefaultValues,
  withSelectQuickCreate,
  csvImportForm,
  buildModuleTabHref,
  labelsFromOptions,
  useRBAC,
} from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui';
import { mergeModuleStates, moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { withFormChoiceSetup } from '@lumiere/ui/lib/form-choice-setup';
import { currencyCodeMap } from '@lumiere/ui/lib/kpi-tiles';
import {
  isSaleOrderConfirmed,
  isSaleOrderEditable,
  isSaleOrderSendable,
} from '@lumiere/erp-workflows';
import { quotationPricelistSetupHref, usableQuotationPricelists } from '@/lib/first-sale-readiness';
import { identityToHex } from '@/lib/helpdesk-display';
import { recordOptions as linkedRecordOptions } from '@/lib/linked-options';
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
import { usePartnerQuickCreate } from '@/lib/use-partner-quick-create';
import type { SalesCsvImportKind } from '../lib/sales-row-helpers';
import type { SalesDataState } from './use-sales-data';

export interface UseSalesFormsParams {
  salesData: SalesDataState;
  orgId: bigint;
  operatingCompanyId: bigint;
  csvKind: SalesCsvImportKind | null;
}

export function useSalesForms({
  salesData,
  orgId,
  operatingCompanyId,
  csvKind,
}: UseSalesFormsParams) {
  const { t } = useTranslation();
  const { permissionsReady, checkPermission } = useRBAC();
  const customerQuickCreate = usePartnerQuickCreate(orgId, operatingCompanyId, 'customer');
  const {
    orders,
    orderLines,
    pricelistsQuery,
    pricelistsRead,
    pricelists,
    deliveryPriceRules,
    loyaltyPrograms,
    contactsRead,
    contacts,
    users,
    warehouseFieldOptions,
    warehouseChoiceHelp,
    productsRead,
    products,
    productCategories,
    uomsRead,
    uoms,
    accountJournals,
    accountAccounts,
    paymentTerms,
    accountTaxes,
    currenciesQuery,
    currencies,
    stockPickings,
  } = salesData;

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null;
    const titleKey: Record<SalesCsvImportKind, string> = {
      order: 'sales.csvImport.ordersTitle',
      orderLine: 'sales.csvImport.orderLinesTitle',
    };
    return csvImportForm(t, t(titleKey[csvKind]));
  }, [csvKind, t]);

  const partnerFieldOptions = useMemo(() => {
    if (
      contactsRead.state.status === 'loading' ||
      contactsRead.state.status === 'denied' ||
      contactsRead.state.status === 'error'
    ) {
      const label =
        contactsRead.state.status === 'loading'
          ? t('sales.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : contactsRead.state.status === 'denied'
            ? t('sales.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('sales.forms.refinement.lookupFailed', {
                defaultValue: 'Choices could not be loaded. Refresh to try again.',
              });
      return [{ value: '', label, disabled: true }];
    }
    const fromApi = contactRowsToPartnerSelectOptions(contacts);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noPartners'), disabled: true }];
  }, [contacts, t, contactsRead.state.status]);

  const pricelistFieldOptions = useMemo(() => {
    if (
      pricelistsRead.state.status === 'loading' ||
      pricelistsRead.state.status === 'denied' ||
      pricelistsRead.state.status === 'error'
    ) {
      const label =
        pricelistsRead.state.status === 'loading'
          ? t('sales.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : pricelistsRead.state.status === 'denied'
            ? t('sales.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('sales.forms.refinement.lookupFailed', {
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

  const paymentTermFieldOptions = useMemo(() => {
    const fromApi = paymentTermRowsToSelectOptions(paymentTerms as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: '—' }];
  }, [paymentTerms]);

  const productFieldOptions = useMemo(() => {
    if (
      productsRead.state.status === 'loading' ||
      productsRead.state.status === 'denied' ||
      productsRead.state.status === 'error'
    ) {
      const label =
        productsRead.state.status === 'loading'
          ? t('sales.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : productsRead.state.status === 'denied'
            ? t('sales.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('sales.forms.refinement.lookupFailed', {
                defaultValue: 'Choices could not be loaded. Refresh to try again.',
              });
      return [{ value: '', label, disabled: true }];
    }
    const fromApi = productRowsToSelectOptions(products);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noProducts'), disabled: true }];
  }, [products, t, productsRead.state.status]);

  const uomFieldOptions = useMemo(() => {
    if (
      uomsRead.state.status === 'loading' ||
      uomsRead.state.status === 'denied' ||
      uomsRead.state.status === 'error'
    ) {
      const label =
        uomsRead.state.status === 'loading'
          ? t('sales.forms.refinement.lookupLoading', { defaultValue: 'Loading choices…' })
          : uomsRead.state.status === 'denied'
            ? t('sales.forms.refinement.lookupDenied', {
                defaultValue: 'You do not have access to these choices.',
              })
            : t('sales.forms.refinement.lookupFailed', {
                defaultValue: 'Choices could not be loaded. Refresh to try again.',
              });
      return [{ value: '', label, disabled: true }];
    }
    const fromApi = uomRowsToSelectOptions(uoms);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
  }, [uoms, t, uomsRead.state.status]);

  const currencyFieldOptions = useMemo(() => {
    const fromApi = currencyOptionsFromRows(currencies);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: 'No currencies available', disabled: true }];
  }, [currencies]);

  const entityLabels = useMemo(
    () => ({
      partnerId: labelsFromOptions(partnerFieldOptions),
      productId: labelsFromOptions(productFieldOptions),
      currencyId: labelsFromOptions(currencyFieldOptions),
    }),
    [partnerFieldOptions, productFieldOptions, currencyFieldOptions],
  );

  const productCategoryFieldOptions = useMemo(() => {
    const fromApi = productCategoryRowsToSelectOptions(productCategories as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noCategories'), disabled: true }];
  }, [productCategories, t]);

  const journalFieldOptions = useMemo(() => {
    const fromApi = accountJournalRowsToSelectOptions(accountJournals);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noJournals'), disabled: true }];
  }, [accountJournals, t]);

  const glAccountFieldOptions = useMemo(() => {
    const fromApi = accountAccountRowsToSelectOptions(accountAccounts as EntityRow[]);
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
    const draft = orders.filter(isSaleOrderSendable);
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
    const eligible = orders.filter(isSaleOrderConfirmed);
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

  const saleTaxFieldOptions = useMemo(
    () => taxRowsToSelectOptions(accountTaxes, 'Sale'),
    [accountTaxes],
  );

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
      (orders as EntityRow[]).filter(isSaleOrderEditable).map((o) => String(o.id)),
    );
    return (orderLines as EntityRow[])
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
      const row = user as EntityRow;
      const key = identityToHex(row.identity ?? row.id);
      if (!key) continue;
      map.set(key, String(row.name ?? row.email ?? 'Unassigned'));
    }
    return map;
  }, [users]);

  const priceChoicesState = mergeModuleStates([
    pricelistsRead.state,
    moduleQueryState(currenciesQuery),
  ]);
  const quotationPricelists = useMemo(
    () =>
      priceChoicesState.status === 'ready'
        ? usableQuotationPricelists(pricelists, currencies, orgId, operatingCompanyId)
        : [],
    [priceChoicesState.status, pricelists, currencies, orgId, operatingCompanyId],
  );
  const quotationPriceOptions = useMemo(() => {
    const usableIds = new Set(quotationPricelists.map((row) => String(row.id)));
    const usable = pricelistFieldOptions.filter((option) => usableIds.has(option.value));
    if (usable.length) return usable;
    const label =
      priceChoicesState.status === 'loading'
        ? t('sales.forms.refinement.lookupLoading')
        : priceChoicesState.status === 'denied'
          ? t('sales.forms.refinement.lookupDenied')
          : priceChoicesState.status === 'error'
            ? t('sales.forms.refinement.lookupFailed')
            : t('common.lookup.noPricelists');
    return [{ value: '', label, disabled: true }];
  }, [priceChoicesState.status, pricelistFieldOptions, quotationPricelists, t]);

  const saleOrderFormConfig = useMemo(() => {
    const canSetUp = (resource: string, module: string) =>
      permissionsReady === true &&
      checkPermission(module, 'read').allowed &&
      checkPermission(resource, 'create').allowed;
    const canCreateCustomer = canSetUp('contact', 'module:crm');
    const pricelistSetupHref =
      permissionsReady === true
        ? quotationPricelistSetupHref(
            operatingCompanyId,
            (resource, action) => checkPermission(resource, action).allowed,
          )
        : null;
    return withFormChoiceSetup(
      withSelectQuickCreate(
        mergeSelectOptionsForFields(newSaleOrderForm(t), {
          partnerId: partnerFieldOptions,
          pricelistId: quotationPriceOptions,
          warehouseId: warehouseFieldOptions,
          paymentTermId: paymentTermFieldOptions,
        }),
        'partnerId',
        customerQuickCreate,
      ),
      {
        partnerId: {
          ready: contactsRead.state.status === 'ready',
          message: canCreateCustomer
            ? t('sales.forms.setup.customerMissing', {
                defaultValue:
                  'Add a customer in a separate tab, then return to this quotation. Your entries stay here.',
              })
            : t('sales.forms.setup.customerMissingAsk', {
                defaultValue:
                  'No customers are available. Ask an administrator to add a customer, then return to this quotation.',
              }),
          action: canCreateCustomer
            ? {
                href: buildModuleTabHref('crm', 'contacts'),
                label: t('sales.forms.setup.openContacts', { defaultValue: 'Open contacts' }),
              }
            : undefined,
        },
        pricelistId: {
          ready: priceChoicesState.status === 'ready',
          retry: {
            label: t('sales.forms.setup.refreshPriceLists'),
            onRetry: () => {
              void pricelistsQuery.refetch();
              void currenciesQuery.refetch();
            },
          },
          message: pricelistSetupHref
            ? t('sales.forms.setup.pricelistMissing', {
                defaultValue:
                  'Create a price list with an active currency in a separate tab, then return here and refresh the price lists. Your entries stay here.',
              })
            : t('sales.forms.setup.pricelistMissingAsk', {
                defaultValue:
                  'No usable price lists are available. Ask an administrator to create one with an active currency, then refresh the price lists.',
              }),
          action: pricelistSetupHref
            ? {
                href: pricelistSetupHref,
                label: t('sales.forms.setup.openPricelists', {
                  defaultValue: 'Open price lists',
                }),
              }
            : undefined,
        },
        warehouseId: warehouseChoiceHelp,
      },
    );
  }, [
    t,
    customerQuickCreate,
    partnerFieldOptions,
    quotationPriceOptions,
    warehouseFieldOptions,
    paymentTermFieldOptions,
    warehouseChoiceHelp,
    permissionsReady,
    checkPermission,
    contactsRead.state.status,
    priceChoicesState.status,
    operatingCompanyId,
    pricelistsQuery.refetch,
    currenciesQuery.refetch,
  ]);

  const partnerLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts) {
      const row = contact as EntityRow;
      map.set(String(row.id), String(row.name ?? row.displayName ?? row.id));
    }
    return map;
  }, [contacts]);

  const partnerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts) {
      const row = contact as EntityRow;
      const name = String(row.name ?? row.displayName ?? '').trim();
      if (row.id != null && name) map.set(String(row.id), name);
    }
    return map;
  }, [contacts]);

  const productLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of products as EntityRow[]) {
      map.set(String(row.id), String(row.name ?? row.displayName ?? `Product ${row.id}`));
    }
    return map;
  }, [products]);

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

  const invoiceCurrencyOptions = useMemo(
    () =>
      currencies.map((row) => {
        const code = String(row.code ?? '').trim().toUpperCase();
        return {
          value: String(row.id),
          label: String(row.code ?? row.name ?? row.id),
          code: /^[A-Z]{3}$/.test(code) ? code : undefined,
        };
      }),
    [currencies],
  );

  return {
    csvFormConfig,
    partnerFieldOptions,
    pricelistFieldOptions,
    paymentTermFieldOptions,
    productFieldOptions,
    uomFieldOptions,
    currencyFieldOptions,
    entityLabels,
    productCategoryFieldOptions,
    journalFieldOptions,
    glAccountFieldOptions,
    pricelistFormConfig,
    deliveryCarrierFormConfig,
    shippingMethodFormConfig,
    posPaymentMethodFormConfig,
    loyaltyProgramFormConfig,
    returnOrderFormConfig,
    addSaleOrderLineFormConfig,
    editSaleOrderLineFormConfig,
    pricelistItemFormConfig,
    salesRepLabelByIdentity,
    priceChoicesState,
    quotationPricelists,
    saleOrderFormConfig,
    partnerLabelById,
    partnerNameById,
    productLabelById,
    pickingBatchFormConfig,
    loyaltyCardFormConfig,
    invoiceCurrencyOptions,
  };
}

export type SalesFormsState = ReturnType<typeof useSalesForms>;
