'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
  activitiesTableConfig,
  contactCategoriesTableConfig,
  contactsTableConfig,
  leadsTableConfig,
  newContactForm,
  newLeadForm,
  opportunitiesTableConfig,
  type EntityTableConfig,
  type EntityViewConfig,
  type FormConfig,
} from '@lumiere/ui';
import type { EntityAction, EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { formText, recordOptions, type useFormDialog } from '@lumiere/ui/forms/use-form-dialog';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { contactPrimaryLabel } from '@lumiere/stdb/read-models';
import { requireRecordId } from '@/lib/record-chatter';
import {
  activeCategories,
  canArchiveCategory,
  canManageContactCategories,
} from '../contact-category-actions';
import {
  crmLeadState,
  crmWorkflowActions,
  type CrmActionId,
  type CrmRecordKind,
} from '../crm-workflow';
import { attachEmptyStateAction } from '../lib/crm-row-helpers';
import type { CrmDataState } from '../hooks/use-crm-data';
import type { CrmFormsState } from '../hooks/use-crm-forms';
import type { CrmWorkflowModals } from '../hooks/use-crm-workflow-modals';

export interface UseCrmEntityConfigsParams {
  ownerLabelMap: Map<string, string>;
  leadsTableRuntime: EntityTableConfig;
  contactsTableRuntime: EntityTableConfig;
  opportunitiesTableRuntime: EntityTableConfig;
  crmData: CrmDataState;
  crmForms: CrmFormsState;
  workflowModals: CrmWorkflowModals;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  onImportLeadCsv: () => void;
  onImportOpportunityCsv: () => void;
  onImportContactCsv: () => void;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
}

export function useCrmEntityConfigs({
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
}: UseCrmEntityConfigsParams) {
  const { t } = useTranslation();
  const {
    contactNamesForLists,
    contactCategories,
    deleteLead,
    deleteContact,
    completeActivity,
    updateContactCategory,
    archiveContactCategory,
    replaceContactCategories,
    removeContactCategories,
    clearContactCategories,
  } = crmData;
  const { newOpportunityFormConfig } = crmForms;
  const {
    openAssignTagModal,
    openAssignCategoryModal,
    openAddSegmentModal,
    openEditOpportunityModal,
    openEditContactModal,
    openEditContactAddressModal,
    openEditContactBusinessModal,
    openEditContactDetailsModal,
    openEditLeadDetailsModal,
    openEditLeadAddressModal,
    openEditLeadRevenueModal,
    recordActionContext,
    handleRecordAction,
  } = workflowModals;

  return useMemo(() => {
    const workflowTableAction = (
      kind: CrmRecordKind,
      action: CrmActionId,
    ): Pick<EntityAction, 'permission' | 'isApplicable' | 'onClick'> => ({
      permission: { resource: kind, action: 'write' },
      isApplicable: (rows) =>
        rows.length === 1 &&
        crmWorkflowActions(kind, rows[0]!, recordActionContext(kind)).some(
          (item) => item.id === action && !item.reason,
        ),
      onClick: async (rows) => {
        if (rows[0]) await handleRecordAction(kind, action, rows[0]);
      },
    });

    const leadsCfg = leadsTableConfig(t);
    const oppCfg = opportunitiesTableConfig(t, {
      ownerLabelMap,
      partnerLabelMap: contactNamesForLists,
    });
    const contactCfg = contactsTableConfig(t, {
      formatContactDisplayName: contactPrimaryLabel,
    });
    const actCfg = activitiesTableConfig(t);
    const editGroup = { id: 'edit', label: t('common.edit') };
    const organizeGroup = { id: 'organize', label: 'Organize' };

    const leadsEntity: EntityViewConfig = {
      ...leadsCfg,
      view: attachEmptyStateAction(
        {
          ...leadsTableRuntime,
          actions: [
            {
              id: 'csv-leads',
              label: t('crm.csvImport.toolbarLeads'),
              permission: { resource: 'lead', action: 'create' },
              onClick: onImportLeadCsv,
            },
            {
              id: 'edit-lead-details',
              toolbarGroup: editGroup,
              label: t('crm.actions.editLeadDetails'),
              requiresSelection: true,
              onClick: openEditLeadDetailsModal,
            },
            {
              id: 'edit-lead-address',
              toolbarGroup: editGroup,
              label: t('crm.actions.editLeadAddress'),
              requiresSelection: true,
              onClick: openEditLeadAddressModal,
            },
            {
              id: 'edit-lead-revenue',
              toolbarGroup: editGroup,
              label: t('crm.actions.editLeadRevenue'),
              requiresSelection: true,
              onClick: openEditLeadRevenueModal,
            },
            {
              id: 'qualify-lead',
              label: t('crm.workflow.actions.qualify'),
              variant: 'default',
              permission: { resource: 'lead', action: 'write' },
              requiresSelection: true,
              isApplicable: (rows) => rows.length === 1 && crmLeadState(rows[0]!) === 'new',
              onClick: async (rows) => {
                if (rows[0]) await handleRecordAction('lead', 'qualify', rows[0]);
              },
            },
            {
              id: 'convert-lead',
              label: t('crm.actions.convertToCustomer'),
              variant: 'default',
              requiresSelection: true,
              ...workflowTableAction('lead', 'convertLead'),
            },
            {
              id: 'delete-lead',
              label: t('crm.actions.deleteLead'),
              requiresSelection: true,
              variant: 'destructive',
              successMessage: t('common.actionCompleted', { action: t('crm.actions.deleteLead') }),
              confirm: {
                title: t('crm.actions.deleteLead'),
                description: t('crm.actions.deleteLeadConfirm'),
                confirmLabel: t('common.confirm'),
                cancelLabel: t('common.cancel'),
              },
              onClick: async (rows) => {
                const row = rows[0];
                const recordId = requireRecordId(row);
                await deleteLead.mutateAsync(recordId);
              },
            },
          ],
        },
        () => setQuickActionForm({ form: newLeadForm(t), action: 'createLead' }),
      ),
    };

    const oppEntity: EntityViewConfig =
      oppCfg.view.mode === 'table-or-board'
        ? {
            ...oppCfg,
            view: attachEmptyStateAction(
              {
                ...oppCfg.view,
                table: {
                  ...opportunitiesTableRuntime,
                  actions: [
                    {
                      id: 'csv-opportunities',
                      label: t('crm.csvImport.toolbarOpportunities'),
                      onClick: onImportOpportunityCsv,
                    },
                    {
                      id: 'edit-opportunity',
                      label: t('crm.actions.editOpportunity'),
                      requiresSelection: true,
                      onClick: openEditOpportunityModal,
                    },
                    {
                      id: 'change-stage',
                      label: t('crm.actions.changeStage'),
                      requiresSelection: true,
                      ...workflowTableAction('opportunity', 'changeStage'),
                    },
                    {
                      id: 'mark-won',
                      label: t('crm.actions.markWon'),
                      requiresSelection: true,
                      ...workflowTableAction('opportunity', 'won'),
                    },
                    {
                      id: 'mark-lost',
                      label: t('crm.actions.markLost'),
                      requiresSelection: true,
                      variant: 'destructive',
                      ...workflowTableAction('opportunity', 'lost'),
                    },
                    {
                      id: 'convert-opp-order',
                      label: t('crm.actions.convertToSaleOrder'),
                      requiresSelection: true,
                      ...workflowTableAction('opportunity', 'createOrder'),
                    },
                  ],
                },
              },
              () =>
                setQuickActionForm({
                  form: newOpportunityFormConfig,
                  action: 'createOpportunity',
                }),
            ),
          }
        : {
            ...oppCfg,
            view: {
              ...opportunitiesTableRuntime,
              actions: [],
            },
          };

    const contactEntity: EntityViewConfig = {
      ...contactCfg,
      view: attachEmptyStateAction(
        {
          ...contactsTableRuntime,
          actions: [
            {
              id: 'csv-contacts',
              label: t('crm.csvImport.toolbarContacts'),
              permission: { resource: 'contact', action: 'create' },
              onClick: onImportContactCsv,
            },
            {
              id: 'edit-contact',
              toolbarGroup: editGroup,
              label: t('crm.actions.editContact'),
              requiresSelection: true,
              onClick: openEditContactModal,
            },
            {
              id: 'edit-contact-address',
              toolbarGroup: editGroup,
              label: t('crm.actions.editContactAddress'),
              requiresSelection: true,
              onClick: openEditContactAddressModal,
            },
            {
              id: 'edit-contact-business',
              toolbarGroup: editGroup,
              label: t('crm.actions.editContactBusiness'),
              requiresSelection: true,
              onClick: openEditContactBusinessModal,
            },
            {
              id: 'edit-contact-details',
              toolbarGroup: editGroup,
              label: t('crm.actions.editContactDetails'),
              requiresSelection: true,
              onClick: openEditContactDetailsModal,
            },
            {
              id: 'assign-tag',
              toolbarGroup: organizeGroup,
              label: t('crm.actions.assignTag'),
              requiresSelection: true,
              onClick: openAssignTagModal,
            },
            {
              id: 'assign-category',
              toolbarGroup: organizeGroup,
              label: t('crm.actions.assignCategory'),
              requiresSelection: true,
              onClick: openAssignCategoryModal,
            },
            {
              id: 'replace-contact-categories',
              toolbarGroup: organizeGroup,
              label: t('crm.actions.replaceContactCategories', {
                defaultValue: 'Replace categories',
              }),
              requiresSelection: true,
              isApplicable: (rows) => rows.every(canManageContactCategories),
              successMessage: t('common.actionCompleted', {
                action: t('crm.actions.replaceContactCategories', {
                  defaultValue: 'Replace categories',
                }),
              }),
              onClick: async (rows) => {
                const row = rows[0];
                const recordId = requireRecordId(row);
                const active = activeCategories(contactCategories as EntityRow[]);
                if (active.length === 0) throw new Error(t('crm.contactCategories.emptyMessage'));
                const values = await askForm({
                  title: t('crm.actions.replaceContactCategories', {
                    defaultValue: 'Replace categories',
                  }),
                  description: t('crm.actions.replaceContactCategoriesHint', {
                    defaultValue:
                      'The contact keeps only the categories ticked here. Leave all unticked to clear them.',
                  }),
                  fields: active.map((c) => ({
                    id: `cat-${String(c.id)}`,
                    name: `cat-${String(c.id)}`,
                    label: String(c.name ?? `#${String(c.id)}`),
                    type: 'checkbox' as const,
                  })),
                });
                if (!values) return;
                await replaceContactCategories.mutateAsync({
                  contactId: recordId.toString(),
                  categoryIds: active
                    .filter((c) => values[`cat-${String(c.id)}`] === true)
                    .map((c) => String(c.id)),
                });
              },
            },
            {
              id: 'remove-contact-category',
              toolbarGroup: organizeGroup,
              label: t('crm.actions.removeContactCategory', { defaultValue: 'Remove category' }),
              requiresSelection: true,
              isApplicable: (rows) => rows.every(canManageContactCategories),
              successMessage: t('common.actionCompleted', {
                action: t('crm.actions.removeContactCategory', {
                  defaultValue: 'Remove category',
                }),
              }),
              onClick: async (rows) => {
                const row = rows[0];
                const recordId = requireRecordId(row);
                const values = await askForm({
                  title: t('crm.actions.removeContactCategory', {
                    defaultValue: 'Remove category',
                  }),
                  size: 'sm',
                  fields: [
                    {
                      id: 'categoryId',
                      name: 'categoryId',
                      label: t('crm.forms.assignCategory.fields.categoryId', {
                        defaultValue: 'Category',
                      }),
                      type: 'select',
                      required: true,
                      searchable: true,
                      options: recordOptions(contactCategories as EntityRow[], (c) =>
                        String(c.name ?? `#${String(c.id)}`),
                      ),
                    },
                  ],
                });
                const categoryId = values ? formText(values.categoryId) : undefined;
                if (!categoryId) return;
                await removeContactCategories.mutateAsync({
                  contactId: recordId.toString(),
                  categoryIds: [categoryId],
                });
              },
            },
            {
              id: 'clear-contact-categories',
              toolbarGroup: organizeGroup,
              label: t('crm.actions.clearContactCategories', {
                defaultValue: 'Clear categories',
              }),
              requiresSelection: true,
              variant: 'destructive',
              isApplicable: (rows) => rows.every(canManageContactCategories),
              successMessage: t('common.actionCompleted', {
                action: t('crm.actions.clearContactCategories', {
                  defaultValue: 'Clear categories',
                }),
              }),
              confirm: {
                title: t('crm.actions.clearContactCategories', {
                  defaultValue: 'Clear categories',
                }),
                description: t('crm.actions.clearContactCategoriesConfirm', {
                  defaultValue: 'Remove every category from this contact?',
                }),
                confirmLabel: t('common.confirm'),
                cancelLabel: t('common.cancel'),
              },
              onClick: async (rows) => {
                const row = rows[0];
                const recordId = requireRecordId(row);
                await clearContactCategories.mutateAsync(recordId.toString());
              },
            },
            {
              id: 'add-segment',
              label: t('crm.actions.addToSegment'),
              requiresSelection: true,
              onClick: openAddSegmentModal,
            },
            {
              id: 'delete-contact',
              label: t('crm.actions.deleteContact'),
              requiresSelection: true,
              variant: 'destructive',
              successMessage: t('common.actionCompleted', {
                action: t('crm.actions.deleteContact'),
              }),
              confirm: {
                title: t('crm.actions.deleteContact'),
                description: t('crm.actions.deleteContactConfirm'),
                confirmLabel: t('common.confirm'),
                cancelLabel: t('common.cancel'),
              },
              onClick: async (rows) => {
                const row = rows[0];
                const recordId = requireRecordId(row);
                await deleteContact.mutateAsync(recordId);
              },
            },
          ],
        },
        () => setQuickActionForm({ form: newContactForm(t), action: 'createContact' }),
      ),
    };

    const activitiesEntity: EntityViewConfig = {
      ...actCfg,
      view: {
        ...(actCfg.view as EntityTableConfig),
        actions: [
          {
            id: 'complete-activity',
            label: t('crm.actions.markComplete'),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.every(
                (row) =>
                  !(row.isDone === true || String(row.state ?? '').toLowerCase() === 'done'),
              ),
            successMessage: t('common.actionCompleted', { action: t('crm.actions.markComplete') }),
            onClick: async (rows) => {
              const row = rows[0];
              const recordId = requireRecordId(row);
              if (row.isDone === true || String(row.state ?? '').toLowerCase() === 'done') {
                showWorkflowToast({ kind: 'info', title: t('crm.actions.alreadyComplete') });
                return;
              }
              await completeActivity.mutateAsync(recordId);
            },
          },
        ],
      },
    };

    const contactCategoriesBase = contactCategoriesTableConfig(
      t,
      new Map(
        contactCategories.flatMap((row) =>
          typeof row.name === 'string' && row.name.trim() ? [[String(row.id), row.name] as const] : [],
        ),
      ),
    );
    const contactCategoriesEntity: EntityViewConfig = {
      ...contactCategoriesBase,
      view: {
        ...(contactCategoriesBase.view as EntityTableConfig),
        actions: [
          {
            id: 'edit-contact-category',
            label: t('crm.actions.editContactCategory', { defaultValue: 'Edit category' }),
            requiresSelection: true,
            successMessage: t('common.actionCompleted', {
              action: t('crm.actions.editContactCategory', { defaultValue: 'Edit category' }),
            }),
            onClick: async (rows) => {
              const row = rows[0];
              const recordId = requireRecordId(row);
              const values = await askForm({
                title: t('crm.actions.editContactCategory', { defaultValue: 'Edit category' }),
                fields: [
                  {
                    id: 'name',
                    name: 'name',
                    label: t('crm.contactCategories.columns.name'),
                    type: 'text',
                    required: true,
                    defaultValue: String(row.name ?? ''),
                  },
                  {
                    id: 'color',
                    name: 'color',
                    label: t('crm.contactCategories.columns.color'),
                    type: 'text',
                    placeholder: '#3b82f6',
                    defaultValue: String(row.color ?? ''),
                  },
                ],
              });
              if (!values) return;
              const name = formText(values.name);
              if (!name) {
                throw new Error(
                  t('crm.inlineEdit.nameRequired', { defaultValue: 'A name is required' }),
                );
              }
              await updateContactCategory.mutateAsync({
                categoryId: recordId.toString(),
                params: { name, color: formText(values.color) },
              });
            },
          },
          {
            id: 'archive-contact-category',
            label: t('crm.actions.archiveContactCategory', { defaultValue: 'Archive category' }),
            requiresSelection: true,
            variant: 'destructive',
            isApplicable: (rows) => rows.every(canArchiveCategory),
            successMessage: t('common.actionCompleted', {
              action: t('crm.actions.archiveContactCategory', { defaultValue: 'Archive category' }),
            }),
            confirm: {
              title: t('crm.actions.archiveContactCategory', { defaultValue: 'Archive category' }),
              description: t('crm.actions.archiveContactCategoryConfirm', {
                defaultValue: 'Archive this category? Contacts already assigned to it keep it.',
              }),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              const row = rows[0];
              const recordId = requireRecordId(row);
              await archiveContactCategory.mutateAsync(recordId.toString());
            },
          },
        ],
      },
    };

    return {
      leadsEntity,
      oppEntity,
      contactEntity,
      activitiesEntity,
      contactCategoriesEntity,
    };
  }, [
    t,
    ownerLabelMap,
    contactNamesForLists,
    leadsTableRuntime,
    contactsTableRuntime,
    opportunitiesTableRuntime,
    onImportLeadCsv,
    onImportOpportunityCsv,
    onImportContactCsv,
    openEditLeadDetailsModal,
    openEditLeadAddressModal,
    openEditLeadRevenueModal,
    openEditOpportunityModal,
    openEditContactModal,
    openEditContactAddressModal,
    openEditContactBusinessModal,
    openEditContactDetailsModal,
    openAssignTagModal,
    openAssignCategoryModal,
    openAddSegmentModal,
    handleRecordAction,
    recordActionContext,
    newOpportunityFormConfig,
    contactCategories,
    askForm,
    deleteLead,
    deleteContact,
    completeActivity,
    updateContactCategory,
    archiveContactCategory,
    replaceContactCategories,
    removeContactCategories,
    clearContactCategories,
    setQuickActionForm,
  ]);
}
