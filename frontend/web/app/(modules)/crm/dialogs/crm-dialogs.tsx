'use client';

import { useMemo, type ReactNode } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { Button } from '@lumiere/ui/components/button';
import { EntityRecordSheet } from '@lumiere/ui/entity-views/entity-record-sheet';
import {
  ImportAssistantWizard,
  RuntimeFormModal,
  mergeSelectOptionsByFieldName,
  newLeadForm,
  newOpportunityForm,
  type EntityRow,
  type FormConfig,
} from '@lumiere/ui';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import { moduleQueryState, type ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import type { CrmRecordKind } from '../crm-workflow';
import {
  closedWorkflowFormConfig,
  type CrmCsvImportKind,
  type WorkflowModal,
} from '../lib/crm-row-helpers';
import type { CrmDataState } from '../hooks/use-crm-data';
import type { CrmFormsState } from '../hooks/use-crm-forms';
import type { CrmRecordSheets } from '../tabs/use-crm-record-sheets';

export interface CrmDialogsProps {
  organizationId: number;
  runtimeRoleId: string | undefined;
  crmData: CrmDataState;
  crmForms: CrmFormsState;
  recordSheets: CrmRecordSheets;
  focusedRecord: { kind: CrmRecordKind; id: string } | null;
  focusedLiveRecord: EntityRow | null;
  setFocusedRecord: (value: { kind: CrmRecordKind; id: string } | null) => void;
  quickActionForm: { form: FormConfig; action: string } | null;
  quickActionUsable: boolean;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
  handleFormSubmit: (
    tabId: string,
    action: string,
    formData: FormValues,
    onActivationSaved?: (recordId: string) => void,
  ) => Promise<void>;
  promptsUsable: boolean;
  formDialog: ReactNode;
  workflowModal: WorkflowModal;
  workflowUsable: boolean;
  workflowUnavailableReason: string | undefined;
  workflowSourceState: ModuleDataState | undefined;
  workflowSubmitError: string | null;
  setWorkflowModal: (modal: WorkflowModal) => void;
  setWorkflowSubmitError: (error: string | null) => void;
  handleWorkflowSubmit: (formData: FormValues) => Promise<void>;
  csvKind: CrmCsvImportKind | null;
  csvSourceState: ModuleDataState | undefined;
  setCsvKind: (kind: CrmCsvImportKind | null) => void;
}

export function CrmDialogs({
  organizationId,
  runtimeRoleId,
  crmData,
  crmForms,
  recordSheets,
  focusedRecord,
  focusedLiveRecord,
  setFocusedRecord,
  quickActionForm,
  quickActionUsable,
  setQuickActionForm,
  handleFormSubmit,
  promptsUsable,
  formDialog,
  workflowModal,
  workflowUsable,
  workflowUnavailableReason,
  workflowSourceState,
  workflowSubmitError,
  setWorkflowModal,
  setWorkflowSubmitError,
  handleWorkflowSubmit,
  csvKind,
  csvSourceState,
  setCsvKind,
}: CrmDialogsProps) {
  const { t } = useTranslation();
  const {
    activitiesRead,
    opportunityStagesQuery,
    lostReasonsQuery,
    pricelistsQuery,
    activityTypesQuery,
    csvImports,
    isFormMutationPending,
    dataState,
    actionTabs,
  } = crmData;
  const {
    activityForm,
    opportunityStageOptions,
    lostReasonSelectOptions,
    csvImportTitle,
    buildConvertLeadForm,
    buildConvertOppForm,
  } = crmForms;
  const { leadRecordSheet, opportunityRecordSheet, contactRecordSheet } = recordSheets;

  const workflowStaticConfig = useMemo((): FormConfig => {
    if (!workflowModal) return closedWorkflowFormConfig;
    if (workflowModal.kind === 'convertLead') return buildConvertLeadForm();
    if (workflowModal.kind === 'convertOpp') return buildConvertOppForm();
    if (workflowModal.kind === 'scheduleActivity') return activityForm;
    if (workflowModal.kind === 'changeStage') {
      return mergeSelectOptionsByFieldName(workflowModal.form, 'stageId', opportunityStageOptions);
    }
    if (workflowModal.kind === 'markOppLost') {
      return mergeSelectOptionsByFieldName(
        workflowModal.form,
        'lostReasonId',
        lostReasonSelectOptions,
      );
    }
    return workflowModal.form;
  }, [
    workflowModal,
    buildConvertLeadForm,
    buildConvertOppForm,
    activityForm,
    opportunityStageOptions,
    lostReasonSelectOptions,
  ]);

  // Drafts of record edits are kept per record so one lead's notes never reopen on another.
  const workflowDraftKey =
    workflowModal == null
      ? undefined
      : workflowModal.kind === 'scheduleActivity'
        ? `follow-up-${workflowModal.targetKind}-${workflowModal.targetId}`
        : 'leadId' in workflowModal
          ? `lead-${workflowModal.leadId.toString()}`
          : 'opportunityId' in workflowModal
            ? `opportunity-${workflowModal.opportunityId.toString()}`
            : `contact-${workflowModal.contactId.toString()}`;

  // Source retries update options without remounting the form or losing the user's entries.
  const workflowModalKey =
    workflowModal == null ? 'closed' : `${workflowModal.kind}-${workflowDraftKey}`;

  return (
    <>
      {focusedRecord && (
        <EntityRecordSheet
          open={focusedLiveRecord != null}
          onOpenChange={(open) => !open && setFocusedRecord(null)}
          record={focusedLiveRecord}
          config={
            focusedRecord.kind === 'lead'
              ? leadRecordSheet
              : focusedRecord.kind === 'opportunity'
                ? opportunityRecordSheet
                : contactRecordSheet
          }
        />
      )}
      <RuntimeFormModal
        open={quickActionForm !== null}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        staticConfig={
          quickActionForm?.action === 'createOpportunity'
            ? newOpportunityForm(t, opportunityStageOptions)
            : quickActionForm?.action === 'createActivity'
              ? activityForm
              : (quickActionForm?.form ?? newLeadForm(t))
        }
        submissionDisabled={
          !quickActionUsable ||
          (quickActionForm?.action === 'createOpportunity' &&
            moduleQueryState(opportunityStagesQuery).status !== 'ready')
        }
        formLeadingActions={
          !quickActionUsable || quickActionForm?.action === 'createOpportunity' ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const tab = quickActionForm ? actionTabs[quickActionForm.action] : undefined;
                  const state = tab ? dataState[tab] : undefined;
                  if (state && 'onRetry' in state) state.onRetry?.();
                  if (quickActionForm?.action === 'createOpportunity') {
                    void opportunityStagesQuery.refetch();
                  }
                  if (quickActionForm?.action === 'createActivity') {
                    void activityTypesQuery.refetch();
                  }
                }}
              >
                {t('common.retry', { defaultValue: 'Retry' })}
              </Button>
              {quickActionForm?.action === 'createOpportunity' ? (
                <a className="text-sm text-primary underline" href="/crm?tab=pipeline-admin">
                  {t('crm.forms.openPipelineSetup', { defaultValue: 'Open Pipeline setup' })}
                </a>
              ) : null}
            </div>
          ) : undefined
        }
        submitError={
          !quickActionUsable
            ? t('crm.forms.sourceUnavailable', {
                defaultValue:
                  'Required records could not be verified. Retry the source list before saving. Your entries are retained.',
              })
            : quickActionForm?.action === 'createOpportunity' &&
                moduleQueryState(opportunityStagesQuery).status !== 'ready'
              ? t('crm.forms.pipelineSourceUnavailable', {
                  defaultValue:
                    'Pipeline stages could not be verified. Retry Pipeline setup before saving. Your entries are retained.',
                })
              : null
        }
        moduleId="crm"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        isPending={isFormMutationPending}
        showSubmitSuccessToast={false}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit('dashboard', quickActionForm.action, formData);
            setQuickActionForm(null);
          }
        }}
      />
      {promptsUsable && formDialog}
      <RuntimeFormModal
        key={workflowModalKey}
        open={workflowModal !== null}
        submissionDisabled={!workflowUsable}
        formLeadingActions={
          !workflowUsable ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (workflowSourceState && 'onRetry' in workflowSourceState) {
                  workflowSourceState.onRetry?.();
                }
                if (workflowModal?.kind === 'scheduleActivity') {
                  if ('onRetry' in activitiesRead.state) activitiesRead.state.onRetry?.();
                  void activityTypesQuery.refetch();
                }
                if (workflowModal?.kind === 'convertLead' || workflowModal?.kind === 'changeStage') {
                  void opportunityStagesQuery.refetch();
                }
                if (workflowModal?.kind === 'markOppLost') void lostReasonsQuery.refetch();
                if (workflowModal?.kind === 'convertOpp') {
                  void pricelistsQuery.refetch();
                  void opportunityStagesQuery.refetch();
                }
              }}
            >
              {t('common.retry')}
            </Button>
          ) : undefined
        }
        onOpenChange={(open) => {
          if (!open) {
            setWorkflowModal(null);
            setWorkflowSubmitError(null);
          }
        }}
        staticConfig={workflowStaticConfig}
        moduleId="crm"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        isPending={isFormMutationPending}
        showSubmitSuccessToast={false}
        submitError={
          !workflowUsable ? t(`crm.workflow.reasons.${workflowUnavailableReason}`) : workflowSubmitError
        }
        draftKey={workflowDraftKey}
        onSubmit={(formData) => handleWorkflowSubmit(formData)}
      />
      {csvKind ? (
        <ImportAssistantWizard
          sourceState={csvSourceState}
          key={csvKind}
          open
          organizationId={organizationId}
          onOpenChange={(open) => !open && setCsvKind(null)}
          targetEntity={csvKind}
          title={csvImportTitle}
          isImportPending={
            csvImports.importContact.isPending ||
            csvImports.importLead.isPending ||
            csvImports.importOpportunity.isPending
          }
          onImport={async (csvData) => {
            if (csvKind === 'contact') return csvImports.importContact.mutateAsync(csvData);
            else if (csvKind === 'lead') await csvImports.importLead.mutateAsync(csvData);
            else await csvImports.importOpportunity.mutateAsync(csvData);
          }}
        />
      ) : null}
    </>
  );
}
