'use client';

import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { recordIdFromRow } from '@lumiere/erp-shared/u64';
import type { EntityRow } from '@lumiere/ui';
import {
  canUseModuleData,
  mergeModuleStates,
  moduleCollection,
} from '@lumiere/ui/lib/module-data-state';
import { fetchQueryList } from '@lumiere/query-hooks/http';
import {
  useActivities,
  useAddContactCategories,
  useAddContactToSegment,
  useArchiveContactCategory,
  useAssignTagToContact,
  useClearContactCategories,
  useCompleteActivity,
  useContactCategories,
  useContactSegments,
  useContactTags,
  useContacts,
  useConvertLeadToCustomer,
  useConvertOpportunityToSaleOrder,
  useCreateActivity,
  useCreateContact,
  useCreateContactCategory,
  useCreateContactSegment,
  useCreateContactTag,
  useCreateForecastSnapshot,
  useCreateLead,
  useCreateOpportunity,
  useCreateOpportunityLine,
  useCrmCsvImportMutations,
  useDeleteContact,
  useDeleteLead,
  useLeadLostReasons,
  useLeads,
  useOpportunities,
  useOpportunityLines,
  useOpportunityStages,
  useRemoveContactCategories,
  useReplaceContactCategories,
  useUpdateContact,
  useUpdateContactAddress,
  useUpdateContactBusiness,
  useUpdateContactCategory,
  useUpdateContactDetails,
  useUpdateLead,
  useUpdateOpportunity,
} from '@lumiere/query-hooks/hooks/crm';
import { usePricelists } from '@lumiere/query-hooks/hooks/sales';
import { useProducts, useUoms } from '@lumiere/query-hooks/hooks/inventory';
import { useAccountTaxes } from '@lumiere/query-hooks/hooks/accounting';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { contactPrimaryLabel } from '@lumiere/stdb/read-models';
import { useWarehouseChoice } from '@/lib/use-warehouse-choice';
import { crmOpportunityListRow } from '@/lib/crm-list-rows';
import {
  customFieldEntriesFromMetadata,
  persistCustomFieldsToEav,
} from '@/lib/persist-record-custom-fields';
import { crmOpportunityStatus } from '../crm-workflow';
import type {
  CrmClientLoadedProps,
  CrmCsvImportKind,
  WorkflowModal,
} from '../lib/crm-row-helpers';

const CRM_CUSTOM_FIELD_MODEL = {
  lead: 'crm_lead',
  opportunity: 'crm_lead',
  contact: 'contact',
} as const;

export interface UseCrmDataParams {
  props: CrmClientLoadedProps;
  orgId: bigint;
  operatingCompanyId: bigint;
  workflowModal: WorkflowModal;
}

export function useCrmData({
  props,
  orgId,
  operatingCompanyId,
  workflowModal,
}: UseCrmDataParams) {
  const { organizationId } = props;

  const persistCrmCustomFields = useCallback(
    async (args: {
      model: keyof typeof CRM_CUSTOM_FIELD_MODEL;
      recordId: bigint;
      metadata: unknown;
    }) => {
      if (!operatingCompanyId || operatingCompanyId === 0n) return;
      if (customFieldEntriesFromMetadata(args.metadata).length === 0) return;
      await persistCustomFieldsToEav({
        organizationId,
        companyId: operatingCompanyId,
        model: CRM_CUSTOM_FIELD_MODEL[args.model],
        recordId: args.recordId,
        metadata: args.metadata,
      });
    },
    [organizationId, operatingCompanyId],
  );

  const leadsRead = moduleCollection(useLeads(orgId, props.initialLeads));
  const leads = leadsRead.rows;
  const leadsLoading = leadsRead.state.status === 'loading';
  const opportunitiesRead = moduleCollection(useOpportunities(orgId, props.initialOpportunities));
  const opportunities = opportunitiesRead.rows;
  const opportunitiesLoading = opportunitiesRead.state.status === 'loading';
  const opportunityLinesRead = moduleCollection(useOpportunityLines(orgId));
  const opportunityLines = opportunityLinesRead.rows;
  const contactsRead = moduleCollection(useContacts(orgId, props.initialContacts));
  const contacts = contactsRead.rows;
  const contactNamesForLists = useMemo(
    () =>
      new Map(
        contacts.map((row) => {
          const entity = row as EntityRow;
          const label = contactPrimaryLabel(entity).trim() || String(row.name ?? '');
          return [String(row.id), label];
        }),
      ),
    [contacts],
  );
  const contactsLoading = contactsRead.state.status === 'loading';
  const contactTagsRead = moduleCollection(useContactTags(orgId));
  const contactTags = contactTagsRead.rows;
  const contactCategoriesRead = moduleCollection(useContactCategories(orgId));
  const contactCategories = contactCategoriesRead.rows;
  const contactSegmentsRead = moduleCollection(useContactSegments(orgId));
  const contactSegments = contactSegmentsRead.rows;
  const activitiesRead = moduleCollection(useActivities(orgId));
  const activities = activitiesRead.rows;
  const opportunityStagesQuery = useOpportunityStages(orgId);
  const { rows: opportunityStages } = moduleCollection(opportunityStagesQuery);
  const lostReasonsQuery = useLeadLostReasons(orgId);
  const { rows: leadLostReasons } = moduleCollection(lostReasonsQuery);
  const pricelistsQuery = usePricelists(orgId);
  const { rows: pricelists } = moduleCollection(pricelistsQuery);
  const warehouseCompanyId =
    workflowModal?.kind === 'convertOpp' ? workflowModal.companyId : operatingCompanyId;
  const {
    options: warehouseSelectOptions,
    help: warehouseChoiceHelp,
    status: warehouseStatus,
  } = useWarehouseChoice(orgId, warehouseCompanyId);
  const activityTypesQuery = useQuery({
    queryKey: ['activity-types', organizationId],
    queryFn: () => fetchQueryList('/api/query/activity-types', 'Could not load activity types'),
    staleTime: 60_000,
  });
  const { data: products = [] } = useProducts(orgId);
  const { data: uoms = [] } = useUoms(orgId);
  const { data: accountTaxes = [] } = useAccountTaxes(orgId);
  const currenciesQuery = useCurrencies();
  const { data: kpiCurrencies = [] } = currenciesQuery;

  const forecastSnapshotsQuery = useQuery({
    queryKey: [
      'crm-forecast-snapshots',
      orgId.toString(),
      'company',
      operatingCompanyId.toString(),
    ],
    queryFn: () =>
      fetchQueryList<'crm-forecast-snapshots'>(
        `/api/query/crm-forecast-snapshots?companyId=${operatingCompanyId}`,
        'Failed to load forecast snapshots',
      ),
    enabled: operatingCompanyId > 0n,
  });

  const stageById = useMemo(
    () =>
      new Map(
        opportunityStages.map((s) => {
          const row = s as EntityRow;
          return [String(row.id ?? ''), String(row.name ?? '—')];
        }),
      ),
    [opportunityStages],
  );

  const wonStageId = useMemo(() => {
    const matches = opportunityStages.filter((s) => (s as EntityRow).isWon === true);
    const stage = (matches.length === 1 ? matches[0] : undefined) as EntityRow | undefined;
    if (!stage?.id || stage.isActive !== true) return null;
    return recordIdFromRow(stage) ?? null;
  }, [opportunityStages]);

  const lostStageId = useMemo(() => {
    const stage = opportunityStages.find((s) => {
      const row = s as EntityRow;
      return String(row.name ?? '') === 'Lost' && row.isActive !== false;
    }) as EntityRow | undefined;
    if (!stage?.id) return null;
    return recordIdFromRow(stage) ?? null;
  }, [opportunityStages]);

  const enrichedOpportunities = useMemo(
    () =>
      opportunities.map((o) => {
        const row = o as EntityRow;
        const display = crmOpportunityListRow(row, stageById, contactNamesForLists);
        return {
          ...o,
          stageName: display.stageName,
          partnerName: display.partnerName,
          contactName: display.contactName,
          workflowStatus: crmOpportunityStatus(row),
        };
      }),
    [opportunities, stageById, contactNamesForLists],
  );

  const createLead = useCreateLead(orgId, { companyId: operatingCompanyId });
  const createOpportunity = useCreateOpportunity(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const createOpportunityLine = useCreateOpportunityLine(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const updateOpportunity = useUpdateOpportunity(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const createContact = useCreateContact(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const createActivity = useCreateActivity(orgId);
  const convertLead = useConvertLeadToCustomer(orgId);
  const convertOppToOrder = useConvertOpportunityToSaleOrder(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const deleteContact = useDeleteContact(orgId);
  const deleteLead = useDeleteLead(orgId);
  const assignTag = useAssignTagToContact(orgId);
  const addContactCategories = useAddContactCategories(orgId);
  const createContactCategory = useCreateContactCategory(orgId);
  const addToSegment = useAddContactToSegment(orgId);
  const completeActivity = useCompleteActivity(orgId);
  const createContactTag = useCreateContactTag(orgId);
  const createContactSegment = useCreateContactSegment(orgId);
  const updateContact = useUpdateContact(orgId);
  const updateContactAddress = useUpdateContactAddress(orgId);
  const updateContactBusiness = useUpdateContactBusiness(orgId);
  const updateContactDetails = useUpdateContactDetails(orgId);
  const updateLead = useUpdateLead(orgId);
  const updateContactCategory = useUpdateContactCategory(orgId);
  const archiveContactCategory = useArchiveContactCategory(orgId);
  const replaceContactCategories = useReplaceContactCategories(orgId);
  const removeContactCategories = useRemoveContactCategories(orgId);
  const clearContactCategories = useClearContactCategories(orgId);
  const csvImports = useCrmCsvImportMutations(orgId);
  const createForecastSnapshot = useCreateForecastSnapshot(orgId);

  const isFormMutationPending =
    createLead.isPending ||
    createOpportunity.isPending ||
    createOpportunityLine.isPending ||
    createContact.isPending ||
    createActivity.isPending ||
    convertLead.isPending ||
    convertOppToOrder.isPending ||
    updateOpportunity.isPending ||
    assignTag.isPending ||
    addContactCategories.isPending ||
    createContactCategory.isPending ||
    addToSegment.isPending ||
    createContactTag.isPending ||
    createContactSegment.isPending ||
    updateContact.isPending ||
    updateContactAddress.isPending ||
    updateContactBusiness.isPending ||
    updateContactDetails.isPending ||
    updateLead.isPending ||
    csvImports.importContact.isPending ||
    csvImports.importLead.isPending ||
    csvImports.importOpportunity.isPending;

  const dataState = {
    dashboard: mergeModuleStates([
      leadsRead.state,
      opportunitiesRead.state,
      contactsRead.state,
      activitiesRead.state,
    ]),
    leads: leadsRead.state,
    opportunities: opportunitiesRead.state,
    'opportunity-lines': opportunityLinesRead.state,
    contacts: contactsRead.state,
    activities: activitiesRead.state,
    'contact-tags': contactTagsRead.state,
    'contact-categories': contactCategoriesRead.state,
    'contact-segments': contactSegmentsRead.state,
  };
  type CrmTab = keyof typeof dataState;
  const tabUsable = (tab: CrmTab | undefined) => tab == null || canUseModuleData(dataState[tab]);
  const actionTabs: Record<string, CrmTab> = {
    createLead: 'leads',
    createOpportunity: 'opportunities',
    createContact: 'contacts',
    createActivity: 'activities',
    createContactCategory: 'contact-categories',
    createContactTag: 'contact-tags',
    createContactSegment: 'contact-segments',
    createOpportunityLine: 'opportunity-lines',
  };
  const csvTabs: Record<CrmCsvImportKind, CrmTab> = {
    contact: 'contacts',
    lead: 'leads',
    opportunity: 'opportunities',
  };

  return {
    persistCrmCustomFields,
    leadsRead,
    leads,
    leadsLoading,
    opportunitiesRead,
    opportunities,
    opportunitiesLoading,
    opportunityLinesRead,
    opportunityLines,
    contactsRead,
    contacts,
    contactNamesForLists,
    contactsLoading,
    contactTagsRead,
    contactTags,
    contactCategoriesRead,
    contactCategories,
    contactSegmentsRead,
    contactSegments,
    activitiesRead,
    activities,
    opportunityStagesQuery,
    opportunityStages,
    lostReasonsQuery,
    leadLostReasons,
    pricelistsQuery,
    pricelists,
    warehouseSelectOptions,
    warehouseChoiceHelp,
    warehouseStatus,
    activityTypesQuery,
    products,
    uoms,
    accountTaxes,
    currenciesQuery,
    kpiCurrencies,
    forecastSnapshotsQuery,
    stageById,
    wonStageId,
    lostStageId,
    enrichedOpportunities,
    createLead,
    createOpportunity,
    createOpportunityLine,
    updateOpportunity,
    createContact,
    createActivity,
    convertLead,
    convertOppToOrder,
    deleteContact,
    deleteLead,
    assignTag,
    addContactCategories,
    createContactCategory,
    addToSegment,
    completeActivity,
    createContactTag,
    createContactSegment,
    updateContact,
    updateContactAddress,
    updateContactBusiness,
    updateContactDetails,
    updateLead,
    updateContactCategory,
    archiveContactCategory,
    replaceContactCategories,
    removeContactCategories,
    clearContactCategories,
    csvImports,
    createForecastSnapshot,
    isFormMutationPending,
    dataState,
    tabUsable,
    actionTabs,
    csvTabs,
  };
}

export type CrmDataState = ReturnType<typeof useCrmData>;
