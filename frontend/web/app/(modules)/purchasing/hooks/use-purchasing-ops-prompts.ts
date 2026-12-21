'use client';

import { useTranslation } from '@lumiere/i18n';
import { formNumber, formText, type EntityRow, type useFormDialog } from '@lumiere/ui';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { useAuthorizedPeople } from '@/lib/use-authorized-people';
import { purchaseOrderRowsToSelectOptions } from '@/lib/form-lookup';
import { toRequisitionLineInput } from '../purchase-requisition-line';
import type { PurchasingDataState } from './use-purchasing-data';
import type { PurchasingFormsState } from './use-purchasing-forms';

export interface UsePurchasingOpsPromptsParams {
  organizationId: number;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  purchasingData: PurchasingDataState;
  purchasingForms: PurchasingFormsState;
}

export function usePurchasingOpsPrompts({
  organizationId,
  askForm,
  purchasingData,
  purchasingForms,
}: UsePurchasingOpsPromptsParams) {
  const { t } = useTranslation();
  const {
    orders,
    addRequisitionLine,
    createPurchaseContract,
    upsertVendorScorecard,
    setVendorRiskFlag,
    createConsignmentAgreement,
    createWorkflowDelegation,
    setCommodityPriceIndex,
    createPurchasingIntegrationIntent,
    recordPurchasingIntegrationResult,
  } = purchasingData;
  const {
    vendorFieldOptions,
    productFieldOptions,
    uomFieldOptions,
    warehouseSelectOptions,
  } = purchasingForms;

  const delegationPeople = useAuthorizedPeople(organizationId);

  const promptAddRequisitionLine = async (requisitionId: string) => {
    const title = t('purchasing.requisition.addLine.title', {
      defaultValue: 'Add requisition line',
    });
    const values = await askForm({
      title,
      fields: [
        {
          id: 'productId',
          name: 'productId',
          label: t('purchasing.ops.prompt.productId', { defaultValue: 'Product' }),
          type: 'select',
          required: true,
          searchable: true,
          options: productFieldOptions,
        },
        {
          id: 'uomId',
          name: 'uomId',
          label: t('purchasing.requisition.addLine.uom', { defaultValue: 'Unit of measure' }),
          type: 'select',
          required: true,
          searchable: true,
          options: uomFieldOptions,
        },
        {
          id: 'quantity',
          name: 'quantity',
          label: t('purchasing.requisition.addLine.quantity', { defaultValue: 'Quantity' }),
          type: 'number',
          required: true,
          min: 0,
          defaultValue: 1,
          width: '1/2',
        },
        {
          id: 'name',
          name: 'name',
          label: t('purchasing.requisition.addLine.description', {
            defaultValue: 'Description (optional)',
          }),
          type: 'text',
        },
      ],
    });
    if (values == null) return;
    const input = toRequisitionLineInput(values);
    if (input == null) {
      showWorkflowToast({
        kind: 'error',
        title: t('purchasing.requisition.addLine.failed', {
          defaultValue: 'Add requisition line failed',
        }),
        description: t('purchasing.requisition.addLine.invalid', {
          defaultValue: 'Choose a product, a unit and a quantity above zero.',
        }),
      });
      return;
    }
    try {
      await addRequisitionLine.mutateAsync({ requisitionId, ...input });
      showWorkflowToast({
        kind: 'success',
        title: t('purchasing.requisition.addLine.done', {
          defaultValue: 'Requisition line added',
        }),
      });
    } catch (error) {
      showWorkflowToast({
        kind: 'error',
        title: t('purchasing.requisition.addLine.failed', {
          defaultValue: 'Add requisition line failed',
        }),
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const promptCreatePurchaseContract = async () => {
    const values = await askForm({
      title: t('purchasing.ops.createContract', { defaultValue: 'New purchase contract' }),
      fields: [
        {
          id: 'name',
          name: 'name',
          label: t('purchasing.ops.prompt.contractName', {
            defaultValue: 'Purchase contract name',
          }),
          type: 'text',
          required: true,
        },
        {
          id: 'partnerId',
          name: 'partnerId',
          label: t('purchasing.ops.prompt.partnerId', { defaultValue: 'Vendor' }),
          type: 'select',
          required: true,
          searchable: true,
          options: vendorFieldOptions,
        },
      ],
    });
    const name = formText(values?.name);
    const partnerId = formText(values?.partnerId);
    if (name == null || partnerId == null) return;
    await createPurchaseContract.mutateAsync({
      name,
      partnerId: BigInt(partnerId),
      dateStart: null,
      dateEnd: null,
      metadata: null,
    });
  };

  const promptUpsertVendorScorecard = async () => {
    const values = await askForm({
      title: t('purchasing.ops.vendorScorecard', { defaultValue: 'Vendor scorecard' }),
      fields: [
        {
          id: 'partnerId',
          name: 'partnerId',
          label: t('purchasing.ops.prompt.partnerId', { defaultValue: 'Vendor' }),
          type: 'select',
          required: true,
          searchable: true,
          options: vendorFieldOptions,
        },
        {
          id: 'otif',
          name: 'otif',
          label: t('purchasing.ops.prompt.otifScore', { defaultValue: 'OTIF score (0–100)' }),
          type: 'number',
          required: true,
          min: 0,
          max: 100,
          defaultValue: 95,
          width: '1/2',
        },
        {
          id: 'quality',
          name: 'quality',
          label: t('purchasing.ops.prompt.qualityScore', {
            defaultValue: 'Quality score (0–100)',
          }),
          type: 'number',
          required: true,
          min: 0,
          max: 100,
          defaultValue: 90,
          width: '1/2',
        },
      ],
    });
    const partnerId = formText(values?.partnerId);
    const otifScore = formNumber(values?.otif);
    const qualityScore = formNumber(values?.quality);
    if (partnerId == null || otifScore == null || qualityScore == null) return;
    await upsertVendorScorecard.mutateAsync({
      partnerId: BigInt(partnerId),
      otifScore,
      qualityScore,
      metadata: null,
    });
  };

  const promptSetVendorRiskFlag = async () => {
    const values = await askForm({
      title: t('purchasing.ops.vendorRiskFlag', { defaultValue: 'Flag vendor risk' }),
      fields: [
        {
          id: 'partnerId',
          name: 'partnerId',
          label: t('purchasing.ops.prompt.partnerId', { defaultValue: 'Vendor' }),
          type: 'select',
          required: true,
          searchable: true,
          options: vendorFieldOptions,
        },
        {
          id: 'riskLevel',
          name: 'riskLevel',
          label: t('purchasing.ops.prompt.riskLevel', { defaultValue: 'Risk level' }),
          type: 'select',
          required: true,
          defaultValue: 'medium',
          options: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
        },
      ],
    });
    const partnerId = formText(values?.partnerId);
    const riskLevel = formText(values?.riskLevel);
    if (partnerId == null || riskLevel == null) return;
    await setVendorRiskFlag.mutateAsync({
      partnerId: BigInt(partnerId),
      isFlagged: true,
      riskLevel,
      reason: 'set via Ops',
      metadata: null,
    });
  };

  const promptCreateConsignmentAgreement = async () => {
    const values = await askForm({
      title: t('purchasing.ops.createConsignment', { defaultValue: 'New consignment agreement' }),
      fields: [
        {
          id: 'name',
          name: 'name',
          label: t('purchasing.ops.prompt.consignmentName', {
            defaultValue: 'Consignment agreement name',
          }),
          type: 'text',
          required: true,
        },
        {
          id: 'partnerId',
          name: 'partnerId',
          label: t('purchasing.ops.prompt.partnerId', { defaultValue: 'Vendor' }),
          type: 'select',
          required: true,
          searchable: true,
          options: vendorFieldOptions,
        },
        {
          id: 'productId',
          name: 'productId',
          label: t('purchasing.ops.prompt.productId', { defaultValue: 'Product' }),
          type: 'select',
          required: true,
          searchable: true,
          options: productFieldOptions,
        },
        {
          id: 'warehouseId',
          name: 'warehouseId',
          label: t('purchasing.ops.prompt.warehouseId', { defaultValue: 'Warehouse' }),
          type: 'select',
          required: true,
          options: warehouseSelectOptions,
        },
      ],
    });
    const name = formText(values?.name);
    const partnerId = formText(values?.partnerId);
    const productId = formText(values?.productId);
    const warehouseId = formText(values?.warehouseId);
    if (name == null || partnerId == null || productId == null || warehouseId == null) return;
    await createConsignmentAgreement.mutateAsync({
      name,
      partnerId: BigInt(partnerId),
      productId: BigInt(productId),
      warehouseId: BigInt(warehouseId),
      metadata: null,
    });
  };

  const promptSetApprovalDelegate = async () => {
    if (delegationPeople.status !== 'ready' || delegationPeople.options.length === 0) {
      showWorkflowToast({
        kind: 'error',
        title: t('purchasing.ops.approvalDelegate', { defaultValue: 'Set approval delegate' }),
        description: t('peoplePicker.unavailable', {
          defaultValue:
            'Named active people could not be verified. Check organization people access and retry.',
        }),
      });
      return;
    }
    const values = await askForm({
      title: t('purchasing.ops.approvalDelegate', { defaultValue: 'Set approval delegate' }),
      fields: [
        {
          id: 'principal',
          name: 'principal',
          label: t('peoplePicker.principal', { defaultValue: 'Person delegating approval' }),
          type: 'select',
          searchable: true,
          required: true,
          options: delegationPeople.options,
        },
        {
          id: 'delegate',
          name: 'delegate',
          label: t('peoplePicker.delegate', { defaultValue: 'Person receiving delegation' }),
          type: 'select',
          searchable: true,
          required: true,
          options: delegationPeople.options,
        },
        {
          id: 'validFrom',
          name: 'validFrom',
          label: t('purchasing.ops.delegationStarts', { defaultValue: 'Starts' }),
          type: 'datetime',
          required: true,
        },
        {
          id: 'validUntil',
          name: 'validUntil',
          label: t('purchasing.ops.delegationEnds', { defaultValue: 'Ends' }),
          type: 'datetime',
          required: true,
        },
        {
          id: 'reason',
          name: 'reason',
          label: t('purchasing.ops.delegationReason', { defaultValue: 'Reason' }),
          type: 'textarea',
          required: true,
        },
      ],
    });
    if (values == null) return;
    const [principalIdentity, delegateIdentity] = await delegationPeople.validateSelection([
      values.principal,
      values.delegate,
    ]);
    if (principalIdentity === delegateIdentity) {
      throw new Error(t('peoplePicker.different', { defaultValue: 'Choose two different people.' }));
    }
    await createWorkflowDelegation.mutateAsync({
      principalIdentity,
      delegateIdentity,
      validFrom: String(values?.validFrom ?? ''),
      validUntil: String(values?.validUntil ?? ''),
      reason: String(values?.reason ?? ''),
    });
  };

  const promptSetCommodityPriceIndex = async () => {
    const values = await askForm({
      title: t('purchasing.ops.commodityPriceIndex', { defaultValue: 'Commodity price index' }),
      fields: [
        {
          id: 'code',
          name: 'code',
          label: t('purchasing.ops.prompt.commodityCode', {
            defaultValue: 'Commodity code (e.g. WTI, CU)',
          }),
          type: 'text',
          required: true,
        },
        {
          id: 'rate',
          name: 'rate',
          label: t('purchasing.ops.prompt.commodityRate', { defaultValue: 'Rate' }),
          type: 'number',
          required: true,
          step: 0.0001,
          defaultValue: 1,
        },
      ],
    });
    const code = formText(values?.code);
    const rate = formNumber(values?.rate);
    if (code == null || rate == null) return;
    await setCommodityPriceIndex.mutateAsync({
      code,
      rate,
      asOf: new Date(),
      metadata: null,
    });
  };

  const promptCreateIntegrationIntent = async () => {
    const orderOptions = [
      { value: '', label: t('purchasing.ops.noOrder', { defaultValue: 'No purchase order' }) },
      ...purchaseOrderRowsToSelectOptions(orders as EntityRow[]),
    ];
    const values = await askForm({
      title: t('purchasing.ops.createIntegrationIntent', {
        defaultValue: 'New integration intent',
      }),
      fields: [
        {
          id: 'provider',
          name: 'provider',
          label: t('purchasing.ops.prompt.intentProvider', {
            defaultValue: 'Provider (e.g. customs, e-invoice)',
          }),
          type: 'text',
          required: true,
          defaultValue: 'customs',
        },
        {
          id: 'intentType',
          name: 'intentType',
          label: t('purchasing.ops.prompt.intentType', {
            defaultValue: 'Intent type (e.g. submit, declare)',
          }),
          type: 'text',
          required: true,
          defaultValue: 'submit',
        },
        {
          id: 'orderId',
          name: 'orderId',
          label: t('purchasing.ops.prompt.intentPoId', {
            defaultValue: 'Purchase order (optional)',
          }),
          type: 'select',
          searchable: true,
          options: orderOptions,
        },
        {
          id: 'idempotencyKey',
          name: 'idempotencyKey',
          label: t('purchasing.ops.prompt.idempotencyKey', { defaultValue: 'Idempotency key' }),
          type: 'text',
          required: true,
          defaultValue: `pur-intent-${Date.now()}`,
        },
      ],
    });
    const provider = formText(values?.provider);
    const intentType = formText(values?.intentType);
    const idempotencyKey = formText(values?.idempotencyKey);
    if (provider == null || intentType == null || idempotencyKey == null) return;
    const orderRaw = formText(values?.orderId);
    await createPurchasingIntegrationIntent.mutateAsync({
      provider,
      intentType,
      purchaseOrderId: orderRaw ? BigInt(orderRaw) : null,
      idempotencyKey,
      requestPayload: null,
      metadata: null,
    });
  };

  // Integration intents have no list query yet, so an intent is still identified by its id.
  const promptRecordIntegrationResult = async () => {
    const values = await askForm({
      title: t('purchasing.ops.recordIntegrationResult', {
        defaultValue: 'Record integration result',
      }),
      fields: [
        {
          id: 'intentId',
          name: 'intentId',
          label: t('purchasing.ops.prompt.intentId', { defaultValue: 'Integration intent id' }),
          type: 'number',
          required: true,
          min: 1,
        },
        {
          id: 'status',
          name: 'status',
          label: t('purchasing.ops.prompt.intentStatus', {
            defaultValue: 'Status (e.g. succeeded, failed)',
          }),
          type: 'text',
          required: true,
          defaultValue: 'succeeded',
        },
        {
          id: 'externalReference',
          name: 'externalReference',
          label: t('purchasing.ops.prompt.externalRef', {
            defaultValue: 'External reference (optional)',
          }),
          type: 'text',
        },
      ],
    });
    const intentId = formText(values?.intentId);
    const status = formText(values?.status);
    if (intentId == null || status == null) return;
    await recordPurchasingIntegrationResult.mutateAsync({
      intentId,
      params: {
        status,
        externalReference: formText(values?.externalReference) ?? null,
        lastError: status === 'failed' ? 'recorded via Ops' : null,
        metadata: null,
      },
    });
  };

  return {
    promptAddRequisitionLine,
    promptCreatePurchaseContract,
    promptUpsertVendorScorecard,
    promptSetVendorRiskFlag,
    promptCreateConsignmentAgreement,
    promptSetApprovalDelegate,
    promptSetCommodityPriceIndex,
    promptCreateIntegrationIntent,
    promptRecordIntegrationResult,
  };
}

export type PurchasingOpsPrompts = ReturnType<typeof usePurchasingOpsPrompts>;
