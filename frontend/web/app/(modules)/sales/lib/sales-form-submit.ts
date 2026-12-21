import { nullableBigIntU64 } from '@lumiere/erp-shared/form-coercion';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import { phCapture } from '@/lib/posthog-browser';
import {
  toCreatePickingBatchParams,
  toCreatePricelistParams,
  toCreatePricelistItemParams,
  toCreateSaleOrderParams,
  toCreateSaleOrderLineParams,
  toUpdateSaleOrderLineParams,
  toCreateReturnOrderParams,
} from '@/lib/sales-create-params';
import {
  toCreateDeliveryCarrierParams,
  toCreateDeliveryPriceRuleParams,
  toCreateLoyaltyProgramParams,
  toCreatePaymentMethodParams,
  toCreateShippingMethodParams,
} from '@/lib/sales-logistics-params';
import type { SalesDataState } from '../hooks/use-sales-data';
import type { SalesFormsState } from '../hooks/use-sales-forms';

export interface SalesFormSubmitDeps {
  t: (key: string, options?: { defaultValue?: string }) => string;
  organizationId: number;
  operatingCompanyId: bigint;
  salesData: SalesDataState;
  salesForms: SalesFormsState;
  pushRoute: (href: string) => void;
  navigateToSalesTab: (tab: string, filters?: Record<string, string>) => void;
  onSavedQuotationWithoutId: () => void;
}

export async function submitSalesForm(
  deps: SalesFormSubmitDeps,
  _tabId: string,
  action: string,
  formData: FormValues,
  onActivationSaved?: (recordId: string) => void,
): Promise<void> {
  const {
    t,
    organizationId,
    operatingCompanyId,
    salesData,
    salesForms,
    pushRoute,
    navigateToSalesTab,
    onSavedQuotationWithoutId,
  } = deps;
  const {
    tabUsable,
    actionTabs,
    contactsRead,
    warehouseStatus,
    warehouseFieldOptions,
    createSaleOrder,
    createPricelist,
    createPricelistItem,
    saleOrderLineWorkflow,
    returnOrderWorkflow,
    createPickingBatch,
    createDeliveryPriceRule,
    createDeliveryCarrier,
    createShippingMethod,
    createPaymentMethod,
    createLoyaltyProgram,
    createLoyaltyCard,
  } = salesData;
  const { priceChoicesState, quotationPricelists } = salesForms;

  const invalidInput = () =>
    new Error(
      t('sales.forms.refinement.invalidInput', {
        defaultValue:
          'Check the required choices and entered values. Your entries have been retained.',
      }),
    );

  if (!tabUsable(actionTabs[action])) {
    throw new Error('Required data is unavailable. Refresh and try again.');
  }

  if (action === 'createSaleOrder') {
    if (
      [contactsRead.state, priceChoicesState, { status: warehouseStatus }].some(
        (state) => state.status !== 'ready',
      )
    ) {
      throw new Error(
        t('sales.forms.refinement.requiredChoicesUnavailable', {
          defaultValue:
            'Required choices are not available. Wait for loading to finish or refresh to try again. Your entries have been retained.',
        }),
      );
    }
    const p = toCreateSaleOrderParams(formData, quotationPricelists, operatingCompanyId);
    if (!p || !warehouseFieldOptions.some((choice) => choice.value === String(p.warehouseId))) {
      throw new Error(
        t('sales.forms.refinement.requiredOrderContext', {
          defaultValue:
            'Choose a customer, an available price list with a currency, and a warehouse. Your entries have been retained.',
        }),
      );
    }
    const saved = await createSaleOrder.mutateAsync(p);
    phCapture('sale_order_created', { organization_id: organizationId });
    if (onActivationSaved) {
      if (!saved.orderId) throw new Error(t('common.formSubmit.failed'));
      onActivationSaved(saved.orderId);
      return;
    }
    if (saved.orderId) pushRoute(`/sales/orders/${saved.orderId}?tab=lines&created=1`);
    else {
      onSavedQuotationWithoutId();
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
    if (params == null || orderId === '' || orderId == null) {
      throw new Error(
        t('sales.forms.refinement.requiredLineContext', {
          defaultValue:
            'Choose the order, product and unit of measure, then check quantity and price. Your entries have been retained.',
        }),
      );
    }
    await saleOrderLineWorkflow.create.execute({ orderId: String(orderId), params });
  } else if (action === 'updateSaleOrderLine') {
    const lineId = formData.lineId;
    const params = toUpdateSaleOrderLineParams(formData);
    if (params == null || lineId === '' || lineId == null) {
      throw new Error(
        t('sales.forms.refinement.requiredLineContext', {
          defaultValue:
            'Choose the order, product and unit of measure, then check quantity and price. Your entries have been retained.',
        }),
      );
    }
    await saleOrderLineWorkflow.update.execute({ lineId: String(lineId), params });
  } else if (action === 'createReturnOrder') {
    const params = toCreateReturnOrderParams(formData);
    if (!params) throw invalidInput();
    await returnOrderWorkflow.create.execute(
      { saleOrderId: params.saleOrderId != null ? String(params.saleOrderId) : undefined, params },
      { navigateToNext: true },
    );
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
    const partnerId =
      partnerRaw === '' || partnerRaw == null ? null : nullableBigIntU64(partnerRaw);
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
}
