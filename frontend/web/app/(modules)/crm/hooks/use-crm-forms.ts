'use client';

import { useCallback, useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
  addContactToSegmentForm,
  addOpportunityLineForm,
  assignCategoryToContactForm,
  assignTagToContactForm,
  convertLeadForm,
  convertOpportunityToOrderForm,
  labelsFromOptions,
  markOpportunityLostForm,
  mergeFieldDefaultValues,
  mergeSelectOptionsByFieldName,
  mergeSelectOptionsForFields,
  newActivityForm,
  newOpportunityForm,
  type EntityRow,
} from '@lumiere/ui';
import { moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { withFormChoiceSetup } from '@lumiere/ui/lib/form-choice-setup';
import { contactPrimaryLabel } from '@lumiere/stdb/read-models';
import {
  contactCategoryRowsToSelectOptions,
  contactSegmentRowsToSelectOptions,
  contactTagRowsToSelectOptions,
  openOpportunityRowsToSelectOptions,
  productRowsToSelectOptions,
  taxRowsToSelectOptions,
  uomRowsToSelectOptions,
} from '@/lib/form-lookup';
import type { CrmCsvImportKind } from '../lib/crm-row-helpers';
import type { CrmDataState } from './use-crm-data';

export interface UseCrmFormsParams {
  crmData: CrmDataState;
  csvKind: CrmCsvImportKind | null;
}

export function useCrmForms({ crmData, csvKind }: UseCrmFormsParams) {
  const { t } = useTranslation();
  const {
    opportunities,
    contacts,
    contactTags,
    contactCategories,
    contactSegments,
    opportunityStages,
    leadLostReasons,
    pricelists,
    warehouseSelectOptions,
    warehouseChoiceHelp,
    activityTypesQuery,
    products,
    uoms,
    accountTaxes,
  } = crmData;

  const activityTypeOptions = useMemo(
    () =>
      moduleCollection(activityTypesQuery)
        .rows.filter((row) => row.isActive === true)
        .map((row) => ({ value: String(row.id), label: String(row.name) })),
    [activityTypesQuery.data, activityTypesQuery.isError, activityTypesQuery.isLoading],
  );

  const activityForm = useMemo(
    () => newActivityForm(t, activityTypeOptions),
    [t, activityTypeOptions],
  );

  const opportunityStageOptions = useMemo(
    () =>
      [...opportunityStages]
        .filter((stage) => stage.isActive !== false)
        .sort(
          (a, b) =>
            Number((a as EntityRow).sequence ?? 0) - Number((b as EntityRow).sequence ?? 0),
        )
        .map((s) => {
          const row = s as EntityRow;
          return {
            value: String(row.id ?? ''),
            label: String(row.name ?? row.id ?? ''),
          };
        }),
    [opportunityStages],
  );

  const partnerSelectOptions = useMemo(
    () =>
      contacts.map((c) => {
        const row = c as EntityRow;
        const label = contactPrimaryLabel(row).trim() || String(row.name ?? row.id ?? '');
        return { value: String(row.id ?? ''), label };
      }),
    [contacts],
  );

  const newOpportunityFormConfig = useMemo(
    () => newOpportunityForm(t, opportunityStageOptions, partnerSelectOptions),
    [t, opportunityStageOptions, partnerSelectOptions],
  );

  const contactTagSelectOptions = useMemo(() => {
    const fromApi = contactTagRowsToSelectOptions(contactTags as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('crm.contactTags.emptyMessage'), disabled: true }];
  }, [contactTags, t]);

  const contactCategorySelectOptions = useMemo(() => {
    const fromApi = contactCategoryRowsToSelectOptions(contactCategories as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('crm.contactCategories.emptyMessage'), disabled: true }];
  }, [contactCategories, t]);

  const contactSegmentSelectOptions = useMemo(() => {
    const fromApi = contactSegmentRowsToSelectOptions(contactSegments as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('crm.contactSegments.emptyMessage'), disabled: true }];
  }, [contactSegments, t]);

  const assignTagFormConfig = useMemo(
    () => mergeSelectOptionsByFieldName(assignTagToContactForm(t), 'tagId', contactTagSelectOptions),
    [t, contactTagSelectOptions],
  );

  const assignCategoryFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(
        assignCategoryToContactForm(t),
        'categoryId',
        contactCategorySelectOptions,
      ),
    [t, contactCategorySelectOptions],
  );

  const addContactToSegmentFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(
        addContactToSegmentForm(t),
        'segmentId',
        contactSegmentSelectOptions,
      ),
    [t, contactSegmentSelectOptions],
  );

  // CRM-RI-011: the backend now requires a valid lost reason before an
  // opportunity may enter the Lost state.
  const lostReasonSelectOptions = useMemo(() => {
    const fromApi = (leadLostReasons as EntityRow[])
      .filter((row) => row.isActive !== false && row.is_active !== false)
      .map((r) => ({ value: String(r.id ?? ''), label: String(r.name ?? r.id ?? '') }))
      .filter((o) => o.value !== '');
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('crm.forms.markLost.noReasonsConfigured'), disabled: true }];
  }, [leadLostReasons, t]);

  const markOpportunityLostFormConfig = useMemo(
    () =>
      mergeSelectOptionsByFieldName(
        markOpportunityLostForm(t),
        'lostReasonId',
        lostReasonSelectOptions,
      ),
    [t, lostReasonSelectOptions],
  );

  const pricelistSelectOptions = useMemo(
    () =>
      pricelists.map((p) => {
        const row = p as EntityRow;
        return {
          value: String(row.id ?? ''),
          label: String(row.name ?? row.id ?? ''),
        };
      }),
    [pricelists],
  );

  const openOpportunityOptions = useMemo(() => {
    const fromApi = openOpportunityRowsToSelectOptions(opportunities as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [
      {
        value: '',
        label: t('crm.forms.addOpportunityLine.fields.opportunityPlaceholder'),
        disabled: true,
      },
    ];
  }, [opportunities, t]);

  const productFieldOptions = useMemo(() => {
    const fromApi = productRowsToSelectOptions(products as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noProducts'), disabled: true }];
  }, [products, t]);

  const entityLabels = useMemo(
    () => ({
      partnerId: labelsFromOptions(partnerSelectOptions),
      productId: labelsFromOptions(productFieldOptions),
    }),
    [partnerSelectOptions, productFieldOptions],
  );

  const uomFieldOptions = useMemo(() => {
    const fromApi = uomRowsToSelectOptions(uoms as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
  }, [uoms, t]);

  const addOpportunityLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(addOpportunityLineForm(t), {
        opportunityId: openOpportunityOptions,
        productId: productFieldOptions,
        uomId: uomFieldOptions,
        taxIds: taxRowsToSelectOptions(accountTaxes, 'Sale'),
      }),
    [t, openOpportunityOptions, productFieldOptions, uomFieldOptions, accountTaxes],
  );

  const csvImportTitle = useMemo(() => {
    if (!csvKind) return '';
    const titleKey: Record<CrmCsvImportKind, string> = {
      contact: 'crm.csvImport.contactsTitle',
      lead: 'crm.csvImport.leadsTitle',
      opportunity: 'crm.csvImport.opportunitiesTitle',
    };
    return t(titleKey[csvKind]);
  }, [csvKind, t]);

  const buildConvertLeadForm = useCallback(() => {
    const base = convertLeadForm(t, opportunityStageOptions);
    const defaults: EntityRow = {
      createContact: true,
      createOpportunity: true,
    };
    if (opportunityStageOptions[0]) {
      defaults.opportunityStageId = opportunityStageOptions[0].value;
    }
    return mergeFieldDefaultValues(base, defaults);
  }, [t, opportunityStageOptions]);

  const buildConvertOppForm = useCallback(() => {
    let base = convertOpportunityToOrderForm(t);
    base = mergeSelectOptionsForFields(base, {
      pricelistId: pricelistSelectOptions,
      warehouseId: warehouseSelectOptions,
    });
    const defaults: EntityRow = {};
    if (pricelistSelectOptions[0]) defaults.pricelistId = pricelistSelectOptions[0].value;
    if (warehouseSelectOptions[0]) defaults.warehouseId = warehouseSelectOptions[0].value;
    return withFormChoiceSetup(mergeFieldDefaultValues(base, defaults), {
      warehouseId: warehouseChoiceHelp,
    });
  }, [t, pricelistSelectOptions, warehouseChoiceHelp, warehouseSelectOptions]);

  return {
    activityTypeOptions,
    activityForm,
    opportunityStageOptions,
    partnerSelectOptions,
    newOpportunityFormConfig,
    contactTagSelectOptions,
    contactCategorySelectOptions,
    contactSegmentSelectOptions,
    assignTagFormConfig,
    assignCategoryFormConfig,
    addContactToSegmentFormConfig,
    lostReasonSelectOptions,
    markOpportunityLostFormConfig,
    pricelistSelectOptions,
    openOpportunityOptions,
    productFieldOptions,
    entityLabels,
    uomFieldOptions,
    addOpportunityLineFormConfig,
    csvImportTitle,
    buildConvertLeadForm,
    buildConvertOppForm,
  };
}

export type CrmFormsState = ReturnType<typeof useCrmForms>;
