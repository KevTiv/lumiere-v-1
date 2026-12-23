'use client';

import { useMemo } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import { Button } from '@lumiere/ui/components/button';
import {
  CrmUtmSettings,
  contactSegmentsTableConfig,
  contactTagsTableConfig,
  newContactCategoryForm,
  newContactSegmentForm,
  newContactTagForm,
  newLeadForm,
  newOpportunityForm,
  useRBAC,
  type EntityTableConfig,
  type FormConfig,
  type ModuleConfig,
} from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { useFormDialog } from '@lumiere/ui/forms/use-form-dialog';
import { withInlineEdits } from '@lumiere/ui/lib/with-inline-edits';
import { crmModuleConfig } from '@/lib/module-dashboard-configs';
import { CrmDuplicateContacts } from '@/lib/crm-duplicate-contacts-panel';
import { requiredInlineEmail, requiredInlineText } from '@/lib/inline-edit-params';
import { CrmCountryPackPanel } from '../crm-country-pack-panel';
import { CrmMyWorkPanel } from '../crm-my-work-panel';
import { CrmPipelineAdminPanel } from '../crm-pipeline-admin-panel';
import type { CrmRecordKind } from '../crm-workflow';
import { SegmentRulesPanel } from '../segment-rules-panel';
import type { CrmDataState } from '../hooks/use-crm-data';
import type { CrmFormsState } from '../hooks/use-crm-forms';
import type { CrmWorkflowModals } from '../hooks/use-crm-workflow-modals';
import type { CrmRecordSheets } from './use-crm-record-sheets';
import { useCrmEntityConfigs } from './use-crm-entity-configs';

export interface UseCrmModuleTabsParams {
  organizationId: number;
  operatingCompanyId: bigint;
  ownerLabelMap: Map<string, string>;
  leadsTableRuntime: EntityTableConfig;
  contactsTableRuntime: EntityTableConfig;
  opportunitiesTableRuntime: EntityTableConfig;
  crmData: CrmDataState;
  crmForms: CrmFormsState;
  workflowModals: CrmWorkflowModals;
  recordSheets: CrmRecordSheets;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  onImportLeadCsv: () => void;
  onImportOpportunityCsv: () => void;
  onImportContactCsv: () => void;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
  setFocusedRecord: (value: { kind: CrmRecordKind; id: string } | null) => void;
}

export function useCrmModuleTabs({
  organizationId,
  operatingCompanyId,
  ownerLabelMap,
  leadsTableRuntime,
  contactsTableRuntime,
  opportunitiesTableRuntime,
  crmData,
  crmForms,
  workflowModals,
  recordSheets,
  askForm,
  onImportLeadCsv,
  onImportOpportunityCsv,
  onImportContactCsv,
  setQuickActionForm,
  setFocusedRecord,
}: UseCrmModuleTabsParams): ModuleConfig {
  const { t } = useTranslation();
  const { checkPermission } = useRBAC();
  const {
    leadsRead,
    opportunitiesRead,
    contactsRead,
    contacts,
    activitiesRead,
    enrichedOpportunities,
    updateContact,
  } = crmData;
  const { activityForm, opportunityStageOptions, addOpportunityLineFormConfig } = crmForms;
  const { leadRecordSheet, opportunityRecordSheet, contactRecordSheet } = recordSheets;

  const {
    leadsEntity,
    oppEntity,
    contactEntity,
    activitiesEntity,
    contactCategoriesEntity,
  } = useCrmEntityConfigs({
    ownerLabelMap,
    leadsTableRuntime,
    contactsTableRuntime,
    opportunitiesTableRuntime,
    crmData,
    crmForms,
    workflowModals,
    askForm,
    onImportLeadCsv,
    onImportOpportunityCsv,
    onImportContactCsv,
    setQuickActionForm,
  });

  return useMemo((): ModuleConfig => {
    const base = crmModuleConfig(t);

    const coreTabs = base.tabs.map((tab) => {
      if (tab.id === 'leads') {
        return { ...tab, entityConfig: leadsEntity, recordSheet: leadRecordSheet };
      }
      if (tab.id === 'opportunities') {
        return {
          ...tab,
          entityConfig: oppEntity,
          recordSheet: opportunityRecordSheet,
          createForm: newOpportunityForm(t, opportunityStageOptions),
          createLabel: t('crm.opportunities.board.newOpportunity'),
        };
      }
      if (tab.id === 'opportunity-lines' && tab.type === 'entity' && tab.entityConfig) {
        return {
          ...tab,
          createForm: addOpportunityLineFormConfig,
          createLabel: t('crm.actions.newOpportunityLine'),
          createAction: 'createOpportunityLine',
        };
      }
      if (tab.id === 'contacts') {
        return {
          ...tab,
          entityConfig: withInlineEdits(contactEntity, {
            name: {
              kind: 'text',
              canEdit: () => checkPermission('contact', 'write').allowed,
              save: async (row, value) => {
                const name = requiredInlineText(
                  value,
                  t('crm.inlineEdit.nameRequired', { defaultValue: 'A contact needs a name' }),
                );
                await updateContact.mutateAsync({
                  contactId: row.id as string | number,
                  params: { name },
                });
              },
            },
            email: {
              kind: 'text',
              canEdit: () => checkPermission('contact', 'write').allowed,
              save: async (row, value) => {
                const email = requiredInlineEmail(
                  value,
                  t('crm.inlineEdit.emailInvalid', {
                    defaultValue: 'Enter a valid email address',
                  }),
                );
                await updateContact.mutateAsync({
                  contactId: row.id as string | number,
                  params: { email },
                });
              },
            },
            phone: {
              kind: 'text',
              canEdit: () => checkPermission('contact', 'write').allowed,
              save: async (row, value) => {
                const phone = requiredInlineText(
                  value,
                  t('crm.inlineEdit.phoneRequired', { defaultValue: 'Enter a phone number' }),
                );
                await updateContact.mutateAsync({
                  contactId: row.id as string | number,
                  params: { phone },
                });
              },
            },
          }),
          recordSheet: contactRecordSheet,
        };
      }
      if (tab.id === 'activities') {
        return {
          ...tab,
          entityConfig: activitiesEntity,
          createForm: activityForm,
          createPermission: { resource: 'activity', action: 'create' as const },
        };
      }
      return tab;
    });

    return {
      ...base,
      defaultTab: 'my-activities',
      tabs: [
        ...coreTabs,
        {
          id: 'contact-tags',
          label: t('crm.contactTags.tabLabel'),
          type: 'entity' as const,
          entityConfig: contactTagsTableConfig(t),
          createForm: newContactTagForm(t),
          createLabel: t('crm.contactTags.createLabel'),
          createAction: 'createContactTag',
        },
        {
          id: 'contact-categories',
          label: t('crm.contactCategories.tabLabel'),
          type: 'entity' as const,
          entityConfig: contactCategoriesEntity,
          createForm: newContactCategoryForm(t),
          createLabel: t('crm.contactCategories.createLabel'),
          createAction: 'createContactCategory',
        },
        {
          id: 'contact-segments',
          label: t('crm.contactSegments.tabLabel'),
          type: 'entity' as const,
          entityConfig: contactSegmentsTableConfig(t),
          createForm: newContactSegmentForm(t),
          createLabel: t('crm.contactSegments.createLabel'),
          createAction: 'createContactSegment',
        },
        {
          id: 'attribution',
          label: t('crm.attribution.tabLabel'),
          type: 'custom' as const,
          customContent: <CrmUtmSettings organizationId={organizationId} />,
        },
        {
          id: 'my-activities',
          label: t('crm.myWork.title'),
          description: t('crm.myWork.description'),
          type: 'custom' as const,
          primaryAction: checkPermission('lead', 'create').allowed ? (
            <Button
              type="button"
              size="sm"
              disabled={leadsRead.state.status !== 'ready'}
              onClick={() => setQuickActionForm({ form: newLeadForm(t), action: 'createLead' })}
              data-testid="module-create-crm-my-activities"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('crm.workflow.newLead')}
            </Button>
          ) : undefined,
          customContent: (
            <CrmMyWorkPanel
              organizationId={organizationId}
              companyId={operatingCompanyId}
              activities={activitiesRead}
              opportunities={{ rows: enrichedOpportunities, state: opportunitiesRead.state }}
              leads={leadsRead}
              contacts={contactsRead}
              canComplete={checkPermission('activity', 'write').allowed}
              canCreateLead={checkPermission('lead', 'create').allowed}
              hideCreateButton
              onCreateLead={() =>
                setQuickActionForm({ form: newLeadForm(t), action: 'createLead' })
              }
              onOpenRecord={(kind, id) => setFocusedRecord({ kind, id })}
            />
          ),
        },
        {
          id: 'pipeline-admin',
          label: t('crm.admin.tabLabel', 'Pipeline admin'),
          type: 'custom' as const,
          customContent: (
            <div className="space-y-(--group-gap)">
              <CrmPipelineAdminPanel organizationId={organizationId} />
              <SegmentRulesPanel organizationId={organizationId} />
              <CrmCountryPackPanel
                organizationId={organizationId}
                companyId={operatingCompanyId}
              />
            </div>
          ),
        },
        {
          id: 'duplicates',
          label: t('crm.duplicates.tabLabel'),
          type: 'custom' as const,
          customContent: (
            <CrmDuplicateContacts
              organizationId={organizationId}
              companyId={operatingCompanyId}
              contacts={contacts as EntityRow[]}
              state={contactsRead.state}
            />
          ),
        },
      ],
    };
  }, [
    t,
    organizationId,
    operatingCompanyId,
    leadsEntity,
    oppEntity,
    contactEntity,
    activitiesEntity,
    contactCategoriesEntity,
    leadRecordSheet,
    opportunityRecordSheet,
    contactRecordSheet,
    opportunityStageOptions,
    addOpportunityLineFormConfig,
    activityForm,
    checkPermission,
    updateContact,
    leadsRead,
    opportunitiesRead.state,
    contactsRead,
    activitiesRead,
    enrichedOpportunities,
    contacts,
    setQuickActionForm,
    setFocusedRecord,
  ]);
}
