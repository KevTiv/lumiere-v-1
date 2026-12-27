'use client';

import { useCallback, useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { parseRecordId, recordIdFromRow } from '@lumiere/erp-shared/u64';
import {
  DEFAULT_KANBAN_COLUMN_COLORS,
  changeOpportunityStageForm,
  editContactAddressForm,
  editContactBusinessForm,
  editContactDetailsForm,
  editContactForm,
  editLeadAddressForm,
  editLeadDetailsForm,
  editLeadRevenueForm,
  editOpportunityForm,
  mergeFieldDefaultValues,
  mergeSelectOptionsByFieldName,
  useRBAC,
  type EntityRow,
} from '@lumiere/ui';
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { phCapture } from '@/lib/posthog-browser';
import { timestampToDateInputValue } from '@/lib/crm-update-params';
import {
  crmOpportunityBoardMoveParams,
  crmOpportunityVisibleOnBoard,
  crmWorkflowActions,
  type CrmActionContext,
  type CrmActionId,
  type CrmRecordKind,
} from '../crm-workflow';
import {
  leadStateRaw,
  oppIsClosed,
  partnerId,
  rowCompanyId,
  type WorkflowModal,
} from '../lib/crm-row-helpers';
import type { CrmDataState } from './use-crm-data';
import type { CrmFormsState } from './use-crm-forms';

export interface UseCrmWorkflowModalsParams {
  organizationId: number;
  operatingCompanyId: bigint;
  crmData: CrmDataState;
  crmForms: CrmFormsState;
  setWorkflowModal: (modal: WorkflowModal) => void;
}

export function useCrmWorkflowModals({
  organizationId,
  operatingCompanyId,
  crmData,
  crmForms,
  setWorkflowModal,
}: UseCrmWorkflowModalsParams) {
  const { t } = useTranslation();
  const { checkPermission } = useRBAC();
  const {
    leadsRead,
    opportunitiesRead,
    contactsRead,
    activitiesRead,
    opportunityStagesQuery,
    opportunityStages,
    lostReasonsQuery,
    pricelistsQuery,
    activityTypesQuery,
    wonStageId,
    updateOpportunity,
    updateLead,
    isFormMutationPending,
  } = crmData;
  const {
    activityTypeOptions,
    activityForm,
    opportunityStageOptions,
    partnerSelectOptions,
    assignTagFormConfig,
    assignCategoryFormConfig,
    addContactToSegmentFormConfig,
    lostReasonSelectOptions,
    markOpportunityLostFormConfig,
    pricelistSelectOptions,
    buildConvertLeadForm,
    buildConvertOppForm,
  } = crmForms;

  const openConvertLeadModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      if (leadStateRaw(row) !== 'qualified') {
        showWorkflowToast({ kind: 'info', title: t('crm.actions.convertLeadQualifiedOnly') });
        return;
      }
      setWorkflowModal({ kind: 'convertLead', leadId: recordId, form: buildConvertLeadForm() });
    },
    [t, buildConvertLeadForm, setWorkflowModal],
  );

  const openConvertOppModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const pid = partnerId(row);
      if (pid == null || pid === '') {
        showWorkflowToast({ kind: 'info', title: t('crm.actions.convertOppNeedsPartner') });
        return;
      }
      setWorkflowModal({
        kind: 'convertOpp',
        opportunityId: recordId,
        companyId: rowCompanyId(row, operatingCompanyId),
        form: buildConvertOppForm(),
      });
    },
    [t, buildConvertOppForm, operatingCompanyId, setWorkflowModal],
  );

  const openAssignTagModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      setWorkflowModal({
        kind: 'assignTag',
        contactId: recordId,
        form: assignTagFormConfig,
      });
    },
    [assignTagFormConfig, setWorkflowModal],
  );

  const openAssignCategoryModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      setWorkflowModal({
        kind: 'assignCategory',
        contactId: recordId,
        form: assignCategoryFormConfig,
      });
    },
    [assignCategoryFormConfig, setWorkflowModal],
  );

  const openAddSegmentModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      setWorkflowModal({
        kind: 'addSegment',
        contactId: recordId,
        form: addContactToSegmentFormConfig,
      });
    },
    [addContactToSegmentFormConfig, setWorkflowModal],
  );

  const openChangeStageModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      if (oppIsClosed(row)) {
        showWorkflowToast({ kind: 'info', title: t('crm.actions.alreadyClosed') });
        return;
      }
      let base = changeOpportunityStageForm(t, opportunityStageOptions);
      base = mergeSelectOptionsByFieldName(base, 'stageId', opportunityStageOptions);
      const form = mergeFieldDefaultValues(base, {
        stageId: String(row.stageId ?? row.stage_id ?? ''),
      });
      setWorkflowModal({
        kind: 'changeStage',
        opportunityId: recordId,
        companyId: rowCompanyId(row, operatingCompanyId),
        form,
      });
    },
    [t, opportunityStageOptions, operatingCompanyId, setWorkflowModal],
  );

  const openEditOpportunityModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      let base = editOpportunityForm(t);
      base = mergeSelectOptionsByFieldName(base, 'stageId', opportunityStageOptions);
      base = mergeSelectOptionsByFieldName(base, 'partnerId', partnerSelectOptions);
      const form = mergeFieldDefaultValues(base, {
        partnerId: String(row.partnerId ?? row.partner_id ?? ''),
        expectedRevenue: Number(row.expectedRevenue ?? row.expected_revenue ?? 0),
        dateDeadline: timestampToDateInputValue(row.dateDeadline ?? row.date_deadline),
        stageId: String(row.stageId ?? row.stage_id ?? ''),
        description: row.description != null ? String(row.description) : '',
      });
      setWorkflowModal({
        kind: 'editOpportunity',
        opportunityId: recordId,
        companyId: rowCompanyId(row, operatingCompanyId),
        form,
      });
    },
    [t, opportunityStageOptions, partnerSelectOptions, operatingCompanyId, setWorkflowModal],
  );

  const openEditContactModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editContactForm(t), {
        name: String(row.name ?? ''),
        email: String(row.email ?? ''),
        phone: String(row.phone ?? ''),
        mobile: String(row.mobile ?? ''),
        isCustomer: Boolean(row.isCustomer ?? row.is_customer),
        isVendor: Boolean(row.isVendor ?? row.is_vendor),
        isProspect: Boolean(row.isProspect ?? row.is_prospect),
      });
      setWorkflowModal({ kind: 'editContact', contactId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const openEditContactAddressModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editContactAddressForm(t), {
        street: String(row.street ?? ''),
        street2: String(row.street2 ?? row.street_2 ?? ''),
        city: String(row.city ?? ''),
        stateCode: String(row.stateCode ?? row.state_code ?? ''),
        zip: String(row.zip ?? ''),
        countryCode: String(row.countryCode ?? row.country_code ?? ''),
      });
      setWorkflowModal({ kind: 'editContactAddress', contactId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const openEditContactBusinessModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editContactBusinessForm(t), {
        taxId: String(row.taxId ?? row.tax_id ?? ''),
        companyRegistry: String(row.companyRegistry ?? row.company_registry ?? ''),
        industry: String(row.industry ?? ''),
        employeesCount: Number(row.employeesCount ?? row.employees_count ?? 0),
        annualRevenue: Number(row.annualRevenue ?? row.annual_revenue ?? 0),
      });
      setWorkflowModal({ kind: 'editContactBusiness', contactId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const openEditContactDetailsModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editContactDetailsForm(t), {
        firstName: String(row.firstName ?? row.first_name ?? ''),
        lastName: String(row.lastName ?? row.last_name ?? ''),
        title: String(row.title ?? ''),
        emailSecondary: String(row.emailSecondary ?? row.email_secondary ?? ''),
        fax: String(row.fax ?? ''),
        website: String(row.website ?? ''),
        description: row.description != null ? String(row.description) : '',
      });
      setWorkflowModal({ kind: 'editContactDetails', contactId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const openEditLeadDetailsModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editLeadDetailsForm(t), {
        contactName: String(row.contactName ?? row.contact_name ?? ''),
        title: String(row.title ?? ''),
        website: String(row.website ?? ''),
        industry: String(row.industry ?? ''),
        referredBy: String(row.referredBy ?? row.referred_by ?? ''),
        description: row.description != null ? String(row.description) : '',
      });
      setWorkflowModal({ kind: 'editLeadDetails', leadId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const openEditLeadAddressModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editLeadAddressForm(t), {
        street: String(row.street ?? ''),
        city: String(row.city ?? ''),
        zip: String(row.zip ?? ''),
        countryCode: String(row.countryCode ?? row.country_code ?? ''),
      });
      setWorkflowModal({ kind: 'editLeadAddress', leadId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const openEditLeadRevenueModal = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      const form = mergeFieldDefaultValues(editLeadRevenueForm(t), {
        expectedRevenue: Number(row.expectedRevenue ?? row.expected_revenue ?? 0),
        probability: Number(row.probability ?? 0),
      });
      setWorkflowModal({ kind: 'editLeadRevenue', leadId: recordId, form });
    },
    [t, setWorkflowModal],
  );

  const markOpportunityWon = useCallback(
    async (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      if (oppIsClosed(row)) {
        showWorkflowToast({ kind: 'info', title: t('crm.actions.alreadyClosed') });
        return;
      }
      const params: EntityRow = {
        desiredState: { tag: 'Won' },
      };
      if (wonStageId != null) params.stageId = wonStageId;
      await updateOpportunity.mutateAsync({
        opportunityId: recordId,
        companyId: rowCompanyId(row, operatingCompanyId),
        params,
      });
      showWorkflowToast({ kind: 'success', title: t('crm.workflow.feedback.won') });
    },
    [t, wonStageId, updateOpportunity, operatingCompanyId],
  );

  const markOpportunityLost = useCallback(
    (rows: EntityRow[]) => {
      const row = rows[0];
      const recordId = row && recordIdFromRow(row);
      if (!recordId) return;
      if (oppIsClosed(row)) {
        showWorkflowToast({ kind: 'info', title: t('crm.actions.alreadyClosed') });
        return;
      }
      setWorkflowModal({
        kind: 'markOppLost',
        opportunityId: recordId,
        companyId: rowCompanyId(row, operatingCompanyId),
        form: markOpportunityLostFormConfig,
      });
    },
    [t, operatingCompanyId, markOpportunityLostFormConfig, setWorkflowModal],
  );

  const handleOpportunityStageMove = useCallback(
    async ({
      opportunityId,
      companyId,
      params,
    }: {
      opportunityId: bigint;
      companyId: bigint;
      params: { stageId: bigint; desiredState?: { tag: 'Open' | 'Won' } };
    }) => {
      await updateOpportunity.mutateAsync({ opportunityId, companyId, params });
      showWorkflowToast({
        kind: 'success',
        title:
          params.desiredState?.tag === 'Won'
            ? t('crm.workflow.feedback.won')
            : t('crm.workflow.feedback.stageChanged'),
      });
    },
    [t, updateOpportunity],
  );

  const opportunityBoardColumns = useMemo(
    () =>
      [...opportunityStages]
        .filter((s) => {
          const row = s as EntityRow;
          return !!recordIdFromRow(row) && row.isActive !== false && row.is_active !== false;
        })
        .sort(
          (a, b) =>
            Number((a as EntityRow).sequence ?? 0) - Number((b as EntityRow).sequence ?? 0),
        )
        .map((s, index) => {
          const row = s as EntityRow;
          const isWonStage = row.isWon === true || row.is_won === true;
          return {
            id: String(recordIdFromRow(row)),
            title: String(row.name ?? row.id ?? '—'),
            colorClass: isWonStage
              ? 'bg-success'
              : (DEFAULT_KANBAN_COLUMN_COLORS[index % DEFAULT_KANBAN_COLUMN_COLORS.length] ??
                'bg-primary'),
          };
        }),
    [opportunityStages],
  );

  const wonStageIdSet = useMemo(
    () =>
      new Set(
        opportunityStages
          .filter((s) => {
            const row = s as EntityRow;
            return (row.isWon === true || row.is_won === true) && recordIdFromRow(row) != null;
          })
          .map((s) => String(recordIdFromRow(s as EntityRow))),
      ),
    [opportunityStages],
  );

  const entityBoardContext = useMemo(
    () => ({
      opportunities: {
        columns: opportunityBoardColumns,
        filterItem: (row: EntityRow) => crmOpportunityVisibleOnBoard(row),
        onMove: async ({ item, toColumnId }: { item: EntityRow; toColumnId: string }) => {
          const opportunityId = recordIdFromRow(item);
          const stageId = parseRecordId(toColumnId);
          if (!opportunityId || !stageId) throw new RangeError('Invalid opportunity or stage ID');
          const params = crmOpportunityBoardMoveParams(
            item,
            stageId,
            wonStageIdSet.has(toColumnId),
          );
          await handleOpportunityStageMove({
            opportunityId,
            companyId: rowCompanyId(item, operatingCompanyId),
            params,
          });
        },
      },
    }),
    [handleOpportunityStageMove, opportunityBoardColumns, operatingCompanyId, wonStageIdSet],
  );

  const recordActionContext = useCallback(
    (kind: CrmRecordKind): CrmActionContext => ({
      ready:
        (kind === 'lead'
          ? leadsRead.state.status
          : kind === 'opportunity'
            ? opportunitiesRead.state.status
            : contactsRead.state.status) === 'ready',
      canWrite: checkPermission(kind, 'write').allowed,
      canCreateActivity: checkPermission('activity', 'create').allowed,
      canConvertLead:
        checkPermission('contact', 'create').allowed &&
        checkPermission('opportunity', 'create').allowed,
      busy: isFormMutationPending,
      companyReady: operatingCompanyId !== 0n,
      stagesReady:
        moduleQueryState(opportunityStagesQuery).status === 'ready' &&
        opportunityStageOptions.length > 0,
      wonStageReady:
        moduleQueryState(opportunityStagesQuery).status === 'ready' && wonStageId != null,
      lostReasonsReady:
        moduleQueryState(lostReasonsQuery).status === 'ready' &&
        lostReasonSelectOptions.some((option) => option.value !== ''),
      orderSetupReady:
        moduleQueryState(pricelistsQuery).status === 'ready' &&
        pricelistSelectOptions.length > 0 &&
        wonStageId != null,
      activityTypesReady:
        activitiesRead.state.status === 'ready' &&
        moduleQueryState(activityTypesQuery).status === 'ready' &&
        activityTypeOptions.length > 0,
    }),
    [
      leadsRead.state.status,
      opportunitiesRead.state.status,
      contactsRead.state.status,
      checkPermission,
      isFormMutationPending,
      operatingCompanyId,
      opportunityStagesQuery,
      opportunityStageOptions.length,
      wonStageId,
      lostReasonsQuery,
      lostReasonSelectOptions,
      pricelistsQuery,
      pricelistSelectOptions.length,
      activitiesRead.state.status,
      activityTypesQuery,
      activityTypeOptions.length,
    ],
  );

  const handleRecordAction = useCallback(
    async (kind: CrmRecordKind, action: CrmActionId, row: EntityRow) => {
      const recordId = recordIdFromRow(row);
      const availability = crmWorkflowActions(kind, row, recordActionContext(kind)).find(
        (item) => item.id === action,
      );
      if (!recordId || !availability || availability.reason) {
        showWorkflowToast({
          kind: 'info',
          title: t(`crm.workflow.reasons.${availability?.reason ?? 'sourceUnavailable'}`),
        });
        return;
      }
      phCapture('crm_record_action', {
        organization_id: organizationId,
        record_kind: kind,
        action,
      });
      try {
        if (action === 'qualify') {
          await updateLead.mutateAsync({ leadId: recordId, params: { state: 'qualified' } });
          showWorkflowToast({ kind: 'success', title: t('crm.workflow.feedback.qualified') });
        } else if (action === 'convertLead') openConvertLeadModal([row]);
        else if (action === 'changeStage') openChangeStageModal([row]);
        else if (action === 'won') await markOpportunityWon([row]);
        else if (action === 'lost') await markOpportunityLost([row]);
        else if (action === 'createOrder') openConvertOppModal([row]);
        else if (action === 'followUp') {
          setWorkflowModal({
            kind: 'scheduleActivity',
            targetKind: kind,
            targetId: recordId,
            form: activityForm,
          });
        } else if (kind === 'lead') openEditLeadDetailsModal([row]);
        else if (kind === 'opportunity') openEditOpportunityModal([row]);
        else openEditContactModal([row]);
      } catch (error) {
        showWorkflowToast({
          kind: 'error',
          title: t('crm.workflow.feedback.failed'),
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [
      recordActionContext,
      t,
      organizationId,
      updateLead,
      openConvertLeadModal,
      openChangeStageModal,
      markOpportunityWon,
      markOpportunityLost,
      openConvertOppModal,
      activityForm,
      openEditLeadDetailsModal,
      openEditOpportunityModal,
      openEditContactModal,
      setWorkflowModal,
    ],
  );

  return {
    openConvertLeadModal,
    openConvertOppModal,
    openAssignTagModal,
    openAssignCategoryModal,
    openAddSegmentModal,
    openChangeStageModal,
    openEditOpportunityModal,
    openEditContactModal,
    openEditContactAddressModal,
    openEditContactBusinessModal,
    openEditContactDetailsModal,
    openEditLeadDetailsModal,
    openEditLeadAddressModal,
    openEditLeadRevenueModal,
    markOpportunityWon,
    markOpportunityLost,
    entityBoardContext,
    recordActionContext,
    handleRecordAction,
  };
}

export type CrmWorkflowModals = ReturnType<typeof useCrmWorkflowModals>;
