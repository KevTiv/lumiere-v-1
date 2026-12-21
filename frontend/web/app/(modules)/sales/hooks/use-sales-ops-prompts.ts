'use client';

import { useTranslation } from '@lumiere/i18n';
import { formNumber, formText, recordOptions } from '@lumiere/ui';
import type { EntityRow, FormConfig } from '@lumiere/ui';
import type { useFormDialog } from '@lumiere/ui';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import { recordOptions as linkedRecordOptions, withLinkedPickers } from '@/lib/linked-options';
import type { SalesDataState } from './use-sales-data';
import type { SalesFormsState } from './use-sales-forms';

export interface UseSalesOpsPromptsParams {
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  operatingCompanyId: bigint;
  salesData: SalesDataState;
  partnerFieldOptions: SalesFormsState['partnerFieldOptions'];
}

export function useSalesOpsPrompts({
  askForm,
  operatingCompanyId,
  salesData,
  partnerFieldOptions,
}: UseSalesOpsPromptsParams) {
  const { t } = useTranslation();
  const {
    orders,
    saleCommissionPlans,
    createSaleCommissionPlan,
    createSaleCommissionPlanSplit,
    createSaleContract,
    createSaleCpqConstraint,
    createSalesIntegrationIntent,
    recordSalesIntegrationResult,
    scheduleSalesSlaEscalation,
  } = salesData;

  const label = (key: string, defaultValue: string) =>
    t(`sales.ops.prompt.${key}`, { defaultValue });

  const promptCreateCommissionPlan = async () => {
    const values = await askForm({
      title: t('sales.ops.createCommissionPlan', { defaultValue: 'New commission plan' }),
      fields: [
        {
          id: 'name',
          name: 'name',
          label: label('commissionPlanName', 'Commission plan name'),
          type: 'text',
          required: true,
        },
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
          sections: [
            {
              id: 'main',
              fields: [
                {
                  id: 'planId',
                  name: 'planId',
                  label: label('planId', 'Commission plan'),
                  type: 'number',
                  required: true,
                  min: 1,
                },
                {
                  id: 'partnerId',
                  name: 'partnerId',
                  label: label('partnerId', 'Partner'),
                  type: 'select',
                  required: true,
                  searchable: true,
                  options: partnerFieldOptions,
                },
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
              ],
            },
          ],
        } as FormConfig,
        {
          planId: linkedRecordOptions(
            saleCommissionPlans as EntityRow[],
            (row) => row.name ?? row.Name,
          ),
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
        {
          id: 'name',
          name: 'name',
          label: label('contractName', 'Contract name'),
          type: 'text',
          required: true,
        },
        {
          id: 'partnerId',
          name: 'partnerId',
          label: label('partnerId', 'Partner'),
          type: 'select',
          required: true,
          searchable: true,
          options: partnerFieldOptions,
        },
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
        {
          id: 'name',
          name: 'name',
          label: label('cpqName', 'CPQ constraint name'),
          type: 'text',
          required: true,
        },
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
      ...recordOptions(
        orders as unknown as EntityRow[],
        (order) => saleOrderPrimaryLabel(order as never) || `#${String(order.id)}`,
      ),
    ];
    const values = await askForm({
      title: t('sales.ops.createIntegrationIntent', {
        defaultValue: 'New integration intent',
      }),
      fields: [
        {
          id: 'provider',
          name: 'provider',
          label: label('intentProvider', 'Provider (e.g. fiscal, carrier)'),
          type: 'text',
          required: true,
          defaultValue: 'fiscal',
        },
        {
          id: 'intentType',
          name: 'intentType',
          label: label('intentType', 'Intent type (e.g. submit, book)'),
          type: 'text',
          required: true,
          defaultValue: 'submit',
        },
        {
          id: 'orderId',
          name: 'orderId',
          label: label('intentOrderId', 'Sale order (optional)'),
          type: 'select',
          searchable: true,
          options: orderOptions,
        },
        {
          id: 'idempotencyKey',
          name: 'idempotencyKey',
          label: label('idempotencyKey', 'Idempotency key'),
          type: 'text',
          required: true,
          defaultValue: `intent-${Date.now()}`,
        },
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
      title: t('sales.ops.recordIntegrationResult', {
        defaultValue: 'Record integration result',
      }),
      fields: [
        {
          id: 'intentId',
          name: 'intentId',
          label: label('intentId', 'Integration intent id'),
          type: 'number',
          required: true,
          min: 1,
        },
        {
          id: 'status',
          name: 'status',
          label: label('intentStatus', 'Status (e.g. succeeded, failed)'),
          type: 'text',
          required: true,
          defaultValue: 'succeeded',
        },
        {
          id: 'externalReference',
          name: 'externalReference',
          label: label('externalRef', 'External reference (optional)'),
          type: 'text',
        },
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

  return {
    promptCreateCommissionPlan,
    promptCreateCommissionPlanSplit,
    promptCreateSaleContract,
    promptCreateCpqConstraint,
    promptCreateIntegrationIntent,
    promptRecordIntegrationResult,
    promptScheduleSlaEscalation,
  };
}

export type SalesOpsPrompts = ReturnType<typeof useSalesOpsPrompts>;
