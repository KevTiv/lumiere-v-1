import type { EntityRow } from '@lumiere/ui';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import {
  toAddLandedCostLineParams,
  toAddPurchaseOrderLineParams,
  toCreateLandedCostParams,
  toCreatePurchaseOrderParams,
  toCreatePurchaseRequisitionParams,
  toInvoicePoLineArgs,
  toReceivePoLineArgs,
  toUpdateLandedCostParams,
  toUpdatePurchaseOrderLineParams,
} from '@/lib/purchasing-create-params';
import {
  toCreatePartnerBankParams,
  toUpdatePartnerBankParams,
} from '@/lib/purchasing-partner-bank-params';
import { toReceiveLineInput, toUpdatePurchaseOrderHeaderArgs } from '../purchase-order-forms';
import { optionalFormString } from './purchasing-row-helpers';
import type { PurchasingDataState } from '../hooks/use-purchasing-data';

export interface PurchasingFormSubmitDeps {
  t: (key: string, options?: { defaultValue?: string }) => string;
  purchasingData: PurchasingDataState;
}

export async function submitPurchasingForm(
  deps: PurchasingFormSubmitDeps,
  _tabId: string,
  action: string,
  formData: FormValues,
): Promise<void> {
  const { t, purchasingData } = deps;
  const {
    tabUsable,
    actionTabs,
    contactsRead,
    pricelistsRead,
    pricelists,
    landedCostLines,
    updatePurchaseOrder,
    createPurchaseOrder,
    createPurchaseRequisition,
    addPurchaseOrderLine,
    updatePurchaseOrderLine,
    purchasingWorkflow,
    invoicePurchaseOrderLine,
    createPartnerBank,
    updatePartnerBank,
    createLandedCost,
    updateLandedCost,
    addLandedCostLine,
    removeLandedCostLine,
    submitSupplierIntake,
    updateSupplierIntake,
  } = purchasingData;

  const invalidInput = () =>
    new Error(
      t('purchasing.forms.refinement.invalidInput', {
        defaultValue:
          'Check the required choices and entered values. Your entries have been retained.',
      }),
    );

  if (!tabUsable(actionTabs[action])) {
    throw new Error('Required data is unavailable. Refresh and try again.');
  }

  if (action === 'updatePurchaseOrder') {
    const args = toUpdatePurchaseOrderHeaderArgs(formData);
    if (args == null) throw invalidInput();
    await updatePurchaseOrder.mutateAsync(args);
  } else if (action === 'createPurchaseOrder') {
    if ([contactsRead.state, pricelistsRead.state].some((state) => state.status !== 'ready')) {
      throw new Error(
        t('purchasing.forms.refinement.requiredChoicesUnavailable', {
          defaultValue:
            'Required choices are not available. Wait for loading to finish or refresh to try again. Your entries have been retained.',
        }),
      );
    }
    const params = toCreatePurchaseOrderParams(
      formData,
      pricelists as Array<{ id: unknown; currencyId?: unknown }>,
    );
    if (params == null) {
      throw new Error(
        t('purchasing.forms.refinement.requiredOrderContext', {
          defaultValue:
            'Choose a vendor and an available price list with a currency, then check the expected delivery date. Your entries have been retained.',
        }),
      );
    }
    await createPurchaseOrder.mutateAsync(params);
  } else if (action === 'createPurchaseRequisition') {
    const params = toCreatePurchaseRequisitionParams(formData);
    if (params.lines.length === 0) throw invalidInput();
    await createPurchaseRequisition.mutateAsync(params);
  } else if (action === 'addPurchaseOrderLine') {
    const params = toAddPurchaseOrderLineParams(formData);
    const orderId = formData.orderId;
    if (params == null || orderId === '' || orderId == null) {
      throw new Error(
        t('purchasing.forms.refinement.requiredLineContext', {
          defaultValue:
            'Choose the order, product and unit of measure, then check quantity and unit cost. Your entries have been retained.',
        }),
      );
    }
    await addPurchaseOrderLine.mutateAsync({
      orderId: orderId as string | number | bigint,
      params,
    });
  } else if (action === 'updatePurchaseOrderLine') {
    const lineId = formData.lineId;
    const params = toUpdatePurchaseOrderLineParams(formData);
    if (params == null || lineId === '' || lineId == null) {
      throw new Error(
        t('purchasing.forms.refinement.requiredLineContext', {
          defaultValue:
            'Choose the order, product and unit of measure, then check quantity and unit cost. Your entries have been retained.',
        }),
      );
    }
    await updatePurchaseOrderLine.mutateAsync({
      lineId: lineId as string | number | bigint,
      params,
    });
  } else if (action === 'receivePurchaseOrderLine') {
    const input = toReceiveLineInput(toReceivePoLineArgs(formData));
    if (input == null) {
      throw new Error(
        t('purchasing.forms.refinement.requiredReceiptContext', {
          defaultValue:
            'Choose a purchase line and enter a positive quantity. Check the lot or serial reference if supplied. Your entries have been retained.',
        }),
      );
    }
    await purchasingWorkflow.receiveLine.execute(input, { navigateToNext: true });
  } else if (action === 'invoicePurchaseOrderLine') {
    const args = toInvoicePoLineArgs(formData);
    if (args == null) {
      throw new Error(
        t('purchasing.forms.refinement.requiredInvoiceContext', {
          defaultValue:
            'Choose a received purchase line and enter a positive invoiced quantity. Your entries have been retained.',
        }),
      );
    }
    await invoicePurchaseOrderLine.mutateAsync(args);
  } else if (action === 'createPartnerBank') {
    const bankParams = toCreatePartnerBankParams(formData);
    if (!bankParams) throw invalidInput();
    await createPartnerBank.mutateAsync(bankParams);
  } else if (action === 'updatePartnerBank') {
    const u = toUpdatePartnerBankParams(formData);
    if (!u) throw invalidInput();
    await updatePartnerBank.mutateAsync(u);
  } else if (action === 'createLandedCost') {
    const params = toCreateLandedCostParams(formData);
    if (!params) throw invalidInput();
    await createLandedCost.mutateAsync(params);
  } else if (action === 'updateLandedCost') {
    const landedCostId = formData.landedCostId;
    if (landedCostId === '' || landedCostId == null) throw invalidInput();
    const params = toUpdateLandedCostParams(formData);
    if (!params) throw invalidInput();
    await updateLandedCost.mutateAsync({
      landedCostId: landedCostId as string | number | bigint,
      params,
    });
  } else if (action === 'addLandedCostLine') {
    const landedCostId = formData.landedCostId;
    if (landedCostId === '' || landedCostId == null) throw invalidInput();
    const params = toAddLandedCostLineParams(formData);
    if (!params) throw invalidInput();
    await addLandedCostLine.mutateAsync({
      landedCostId: landedCostId as string | number | bigint,
      params,
    });
  } else if (action === 'removeLandedCostLine') {
    const lineId = formData.lineId;
    if (lineId === '' || lineId == null) throw invalidInput();
    const line = landedCostLines.find((row) => String(row.id) === String(lineId));
    const landedCostId = line?.landedCostId;
    if (landedCostId == null || String(landedCostId) === '') throw invalidInput();
    await removeLandedCostLine.mutateAsync({
      landedCostId: landedCostId as string | number | bigint,
      lineId: lineId as string | number | bigint,
    });
  } else if (action === 'submitSupplierIntake') {
    const companyName = formData.companyName;
    const contactName = formData.contactName;
    const email = formData.email;
    if (!companyName || !contactName || !email) throw invalidInput();
    await submitSupplierIntake.mutateAsync({
      companyName: String(companyName),
      contactName: String(contactName),
      email: String(email),
      phone: optionalFormString(formData.phone),
      website: optionalFormString(formData.website),
      industry: optionalFormString(formData.industry),
      notes: optionalFormString(formData.notes),
      productCategories: [],
      qualityCertificates: [],
      documents: [],
    });
  } else if (action === 'reviewSupplierIntake') {
    const intakeId = formData.intakeId;
    if (intakeId === '' || intakeId == null) throw invalidInput();
    await purchasingWorkflow.reviewIntake.execute({
      intakeId: String(intakeId),
      notes: optionalFormString(formData.reviewerNotes),
    });
  } else if (action === 'updateSupplierIntake') {
    const intakeId = formData.intakeId;
    if (intakeId === '' || intakeId == null) throw invalidInput();
    const params: EntityRow = {};
    const companyName = optionalFormString(formData.companyName);
    if (companyName != null) params.companyName = companyName;
    const contactName = optionalFormString(formData.contactName);
    if (contactName != null) params.contactName = contactName;
    const email = optionalFormString(formData.email);
    if (email != null) params.email = email;
    const phone = optionalFormString(formData.phone);
    if (phone != null) params.phone = phone;
    const notes = optionalFormString(formData.notes);
    if (notes != null) params.notes = notes;
    if (Object.keys(params).length === 0) throw invalidInput();
    await updateSupplierIntake.mutateAsync({
      intakeId: intakeId as string | number | bigint,
      params,
    });
  } else {
    throw new Error(t('purchasing.forms.refinement.unsupportedAction'));
  }
}
