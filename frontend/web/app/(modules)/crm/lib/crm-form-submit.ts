import { recordIdFromForm } from '@lumiere/erp-shared/u64';
import { buildModuleTabHref, type EntityRow } from '@lumiere/ui';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { phCapture } from '@/lib/posthog-browser';
import {
  toConvertLeadParams,
  toConvertOpportunityParams,
  toCreateActivityParams,
  toCreateContactParams,
  toCreateLeadParams,
  toCreateOpportunityLineParams,
  toCreateOpportunityParams,
} from '@/lib/crm-create-params';
import {
  toCreateContactCategoryParamsFromForm,
  toCreateContactSegmentParamsFromForm,
  toCreateContactTagParamsFromForm,
  toUpdateContactAddressParams,
  toUpdateContactBusinessParams,
  toUpdateContactDetailsParams,
  toUpdateContactParams,
  toUpdateLeadAddressParams,
  toUpdateLeadDetailsParams,
  toUpdateLeadRevenueParams,
  toUpdateOpportunityParams,
  toUpdateOpportunityStageParams,
} from '@/lib/crm-update-params';
import type { WorkflowModal } from './crm-row-helpers';
import type { CrmDataState } from '../hooks/use-crm-data';
import type { CrmFormsState } from '../hooks/use-crm-forms';

export interface CrmFormSubmitDeps {
  t: (key: string, options?: { defaultValue?: string }) => string;
  organizationId: number;
  operatingCompanyId: bigint;
  crmData: CrmDataState;
  crmForms: CrmFormsState;
  pushRoute: (href: string) => void;
}

export async function submitCrmForm(
  deps: CrmFormSubmitDeps,
  _tabId: string,
  action: string,
  formData: FormValues,
  onActivationSaved?: (recordId: string) => void,
): Promise<void> {
  const { t, organizationId, operatingCompanyId, crmData, crmForms, pushRoute } = deps;
  const {
    tabUsable,
    actionTabs,
    opportunityStagesQuery,
    activityTypesQuery,
    createLead,
    createOpportunity,
    createContact,
    createActivity,
    createContactCategory,
    createContactTag,
    createContactSegment,
    createOpportunityLine,
  } = crmData;
  const { activityTypeOptions } = crmForms;

  if (!tabUsable(actionTabs[action])) {
    throw new Error(
      t('crm.forms.sourceUnavailable', {
        defaultValue:
          'Required records could not be verified. Retry the source list before saving. Your entries are retained.',
      }),
    );
  }
  if (action === 'createLead') {
    const p = toCreateLeadParams(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createLead', {
          defaultValue: 'Enter the lead contact name before saving.',
        }),
      );
    }
    const savedId = await createLead.mutateAsync(p);
    pushRoute(buildModuleTabHref('crm', 'leads', { id: savedId }));
    phCapture('lead_created', { organization_id: organizationId });
  } else if (action === 'createOpportunity') {
    if (moduleQueryState(opportunityStagesQuery).status !== 'ready') {
      throw new Error(
        t('crm.forms.pipelineSourceUnavailable', {
          defaultValue:
            'Pipeline stages could not be verified. Retry Pipeline setup before saving. Your entries are retained.',
        }),
      );
    }
    const p = toCreateOpportunityParams(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createOpportunity', {
          defaultValue: 'Enter an opportunity name and select a pipeline stage.',
        }),
      );
    }
    const savedId = await createOpportunity.mutateAsync(p);
    pushRoute(buildModuleTabHref('crm', 'opportunities', { id: savedId }));
  } else if (action === 'createContact') {
    const p = toCreateContactParams(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createContact', {
          defaultValue: 'Enter a contact name before saving.',
        }),
      );
    }
    const savedId = await createContact.mutateAsync(p);
    if (onActivationSaved) {
      onActivationSaved(savedId);
      return;
    }
    pushRoute(buildModuleTabHref('crm', 'contacts', { id: savedId }));
  } else if (action === 'createActivity') {
    if (
      moduleQueryState(activityTypesQuery).status !== 'ready' ||
      activityTypeOptions.length === 0
    ) {
      throw new Error(t('crm.workflow.reasons.activityTypeRequired'));
    }
    const p = toCreateActivityParams(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createActivity', {
          defaultValue: 'Enter an activity summary and a valid due date.',
        }),
      );
    }
    await createActivity.mutateAsync(p);
  } else if (action === 'createContactCategory') {
    const p = toCreateContactCategoryParamsFromForm(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createContactCategory', {
          defaultValue: 'Enter a category name before saving.',
        }),
      );
    }
    await createContactCategory.mutateAsync(p);
  } else if (action === 'createContactTag') {
    const p = toCreateContactTagParamsFromForm(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createContactTag', {
          defaultValue: 'Enter a tag name before saving.',
        }),
      );
    }
    await createContactTag.mutateAsync(p);
  } else if (action === 'createContactSegment') {
    const p = toCreateContactSegmentParamsFromForm(formData);
    if (!p) {
      throw new Error(
        t('crm.forms.validation.createContactSegment', {
          defaultValue: 'Enter a segment name before saving.',
        }),
      );
    }
    await createContactSegment.mutateAsync(p);
  } else if (action === 'createOpportunityLine') {
    const opportunityId = formData.opportunityId;
    const params = toCreateOpportunityLineParams(formData);
    if (opportunityId == null || String(opportunityId).trim() === '' || params == null) {
      throw new Error(t('crm.forms.addOpportunityLine.validation.requiredFields'));
    }
    await createOpportunityLine.mutateAsync({
      opportunityId: String(opportunityId),
      params,
      companyId: operatingCompanyId ?? undefined,
    });
  } else {
    throw new Error(
      t('crm.forms.unsupportedAction', {
        defaultValue: 'This form action is unavailable. Close and reopen the form before trying again.',
      }),
    );
  }

  const feedback =
    action === 'createLead'
      ? 'leadCreated'
      : action === 'createOpportunity'
        ? 'opportunityCreated'
        : action === 'createContact'
          ? 'contactCreated'
          : action === 'createActivity'
            ? 'scheduled'
            : 'created';
  const resultTab = ['createLead', 'createOpportunity', 'createContact', 'createActivity'].includes(
    action,
  )
    ? actionTabs[action]
    : undefined;
  showWorkflowToast({
    kind: 'success',
    title: t(`crm.workflow.feedback.${feedback}`),
    ...(resultTab
      ? {
          action: {
            label: t(
              action === 'createLead'
                ? 'crm.workflow.viewLeads'
                : action === 'createOpportunity'
                  ? 'crm.workflow.openOpportunities'
                  : action === 'createContact'
                    ? 'crm.workflow.openContacts'
                    : 'crm.workflow.viewActivities',
            ),
            onClick: () => pushRoute(buildModuleTabHref('crm', resultTab, undefined, 'my-activities')),
          },
        }
      : {}),
  });
}

export interface CrmWorkflowSubmitDeps {
  t: (key: string) => string;
  organizationId: number;
  operatingCompanyId: bigint;
  workflowModal: WorkflowModal;
  workflowUsable: boolean;
  crmData: CrmDataState;
  pushRoute: (href: string) => void;
  setWorkflowModal: (modal: WorkflowModal) => void;
  setWorkflowSubmitError: (error: string | null) => void;
}

export async function submitCrmWorkflowModal(
  deps: CrmWorkflowSubmitDeps,
  formData: FormValues,
): Promise<void> {
  const {
    t,
    organizationId,
    operatingCompanyId,
    workflowModal,
    workflowUsable,
    crmData,
    pushRoute,
    setWorkflowModal,
    setWorkflowSubmitError,
  } = deps;
  const {
    warehouseSelectOptions,
    lostStageId,
    persistCrmCustomFields,
    createActivity,
    convertLead,
    convertOppToOrder,
    assignTag,
    addContactCategories,
    addToSegment,
    updateOpportunity,
    updateContact,
    updateContactAddress,
    updateContactBusiness,
    updateContactDetails,
    updateLead,
  } = crmData;

  if (!workflowModal) return;
  if (!workflowUsable) throw new Error('Required data is unavailable. Refresh and try again.');
  setWorkflowSubmitError(null);
  try {
    if (workflowModal.kind === 'scheduleActivity') {
      const p = toCreateActivityParams({
        ...formData,
        resModel: workflowModal.targetKind,
        resId: workflowModal.targetId.toString(),
      });
      if (!p) throw new Error(t('crm.forms.validation.createActivity'));
      await createActivity.mutateAsync(p);
      phCapture('crm_follow_up_scheduled', {
        organization_id: organizationId,
        record_kind: workflowModal.targetKind,
      });
    } else if (workflowModal.kind === 'convertLead') {
      if (!formData.createContact && !formData.createOpportunity) {
        throw new Error(t('crm.workflow.chooseConversionResult'));
      }
      const p = toConvertLeadParams({
        ...formData,
        companyId:
          formData.companyId ??
          (operatingCompanyId && operatingCompanyId !== 0n ? operatingCompanyId : undefined),
      });
      if (!p) throw new Error(t('crm.forms.convertLead.validation.stageRequired'));
      await convertLead.mutateAsync({ leadId: workflowModal.leadId, params: p });
    } else if (workflowModal.kind === 'convertOpp') {
      const p = toConvertOpportunityParams(formData);
      if (
        !p ||
        !warehouseSelectOptions.some((choice) => choice.value === String(formData.warehouseId))
      ) {
        throw new Error(t('crm.forms.convertToSaleOrder.validation.pricelistWarehouse'));
      }
      await convertOppToOrder.mutateAsync({
        opportunityId: workflowModal.opportunityId,
        params: p,
        companyId: workflowModal.companyId,
      });
      phCapture('opportunity_converted_to_order', { organization_id: organizationId });
    } else if (workflowModal.kind === 'assignTag') {
      const tagId = recordIdFromForm(formData.tagId);
      if (tagId == null) {
        throw new Error(t('crm.forms.assignTag.validation.tagId'));
      }
      await assignTag.mutateAsync({
        contactId: workflowModal.contactId,
        tagId: String(tagId),
      });
    } else if (workflowModal.kind === 'assignCategory') {
      const categoryId = recordIdFromForm(formData.categoryId);
      if (categoryId == null) {
        throw new Error(t('crm.forms.assignCategory.validation.categoryId'));
      }
      await addContactCategories.mutateAsync({
        contactId: workflowModal.contactId,
        categoryIds: [String(categoryId)],
      });
    } else if (workflowModal.kind === 'addSegment') {
      const segmentId = recordIdFromForm(formData.segmentId);
      if (segmentId == null) {
        throw new Error(t('crm.forms.addToSegment.validation.segmentId'));
      }
      await addToSegment.mutateAsync({
        segmentId: String(segmentId),
        contactId: workflowModal.contactId,
      });
    } else if (workflowModal.kind === 'changeStage') {
      const p = toUpdateOpportunityStageParams(formData);
      if (!p) throw new Error(t('crm.forms.changeStage.validation.stageRequired'));
      await updateOpportunity.mutateAsync({
        opportunityId: workflowModal.opportunityId,
        companyId: workflowModal.companyId,
        params: p,
      });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'opportunity',
          recordId: workflowModal.opportunityId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'markOppLost') {
      const lostReasonId = recordIdFromForm(formData.lostReasonId);
      if (lostReasonId == null) {
        throw new Error(t('crm.forms.markLost.validation.reasonRequired'));
      }
      // CRM-RI-011: `lost_reason_id` is Option<Option<u64>> on the reducer.
      const params: EntityRow = {
        desiredState: { tag: 'Lost' },
        lostReasonId: { some: { some: lostReasonId } },
      };
      if (lostStageId != null) params.stageId = lostStageId;
      await updateOpportunity.mutateAsync({
        opportunityId: workflowModal.opportunityId,
        companyId: workflowModal.companyId,
        params,
      });
    } else if (workflowModal.kind === 'editOpportunity') {
      const p = toUpdateOpportunityParams(formData);
      if (!p) throw new Error(t('crm.forms.editOpportunity.validation.noChanges'));
      await updateOpportunity.mutateAsync({
        opportunityId: workflowModal.opportunityId,
        companyId: workflowModal.companyId,
        params: p,
      });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'opportunity',
          recordId: workflowModal.opportunityId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editContact') {
      const p = toUpdateContactParams(formData);
      if (!p) throw new Error(t('crm.forms.editContact.validation.noChanges'));
      await updateContact.mutateAsync({ contactId: workflowModal.contactId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'contact',
          recordId: workflowModal.contactId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editContactAddress') {
      const p = toUpdateContactAddressParams(formData);
      if (!p) throw new Error(t('crm.forms.editContactAddress.validation.noChanges'));
      await updateContactAddress.mutateAsync({ contactId: workflowModal.contactId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'contact',
          recordId: workflowModal.contactId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editContactBusiness') {
      const p = toUpdateContactBusinessParams(formData);
      if (!p) throw new Error(t('crm.forms.editContactBusiness.validation.noChanges'));
      await updateContactBusiness.mutateAsync({ contactId: workflowModal.contactId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'contact',
          recordId: workflowModal.contactId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editContactDetails') {
      const p = toUpdateContactDetailsParams(formData);
      if (!p) throw new Error(t('crm.forms.editContactDetails.validation.noChanges'));
      await updateContactDetails.mutateAsync({ contactId: workflowModal.contactId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'contact',
          recordId: workflowModal.contactId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editLeadDetails') {
      const p = toUpdateLeadDetailsParams(formData);
      if (!p) throw new Error(t('crm.forms.editLeadDetails.validation.noChanges'));
      await updateLead.mutateAsync({ leadId: workflowModal.leadId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'lead',
          recordId: workflowModal.leadId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editLeadAddress') {
      const p = toUpdateLeadAddressParams(formData);
      if (!p) throw new Error(t('crm.forms.editLeadAddress.validation.noChanges'));
      await updateLead.mutateAsync({ leadId: workflowModal.leadId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'lead',
          recordId: workflowModal.leadId,
          metadata: formData.metadata,
        });
      }
    } else if (workflowModal.kind === 'editLeadRevenue') {
      const p = toUpdateLeadRevenueParams(formData);
      if (!p) throw new Error(t('crm.forms.editLeadRevenue.validation.noChanges'));
      await updateLead.mutateAsync({ leadId: workflowModal.leadId, params: p });
      if (formData.metadata) {
        await persistCrmCustomFields({
          model: 'lead',
          recordId: workflowModal.leadId,
          metadata: formData.metadata,
        });
      }
    }
    if (workflowModal.kind !== 'convertOpp') {
      showWorkflowToast({
        kind: 'success',
        title: t(
          workflowModal.kind === 'scheduleActivity'
            ? 'crm.workflow.feedback.scheduled'
            : workflowModal.kind === 'convertLead'
              ? 'crm.workflow.feedback.converted'
              : workflowModal.kind === 'changeStage'
                ? 'crm.workflow.feedback.stageChanged'
                : workflowModal.kind === 'markOppLost'
                  ? 'crm.workflow.feedback.lost'
                  : 'crm.workflow.feedback.saved',
        ),
        ...(workflowModal.kind === 'convertLead'
          ? {
              action: {
                label: t(
                  formData.createOpportunity
                    ? 'crm.workflow.openOpportunities'
                    : 'crm.workflow.openContacts',
                ),
                onClick: () =>
                  pushRoute(
                    formData.createOpportunity ? '/crm?tab=opportunities' : '/crm?tab=contacts',
                  ),
              },
            }
          : {}),
      });
    }
    setWorkflowModal(null);
  } catch (e) {
    setWorkflowSubmitError(e instanceof Error ? e.message : 'Action failed');
    throw e;
  }
}
