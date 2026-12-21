'use client';

import { useCallback, useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { recordIdFromRow } from '@lumiere/erp-shared/u64';
import {
  CrmRecordChatter,
  contactDetailConfig,
  leadDetailConfig,
  opportunityDetailConfig,
  type EntityRecordSheetConfig,
  type EntityRow,
} from '@lumiere/ui';
import { EntityDetail } from '@lumiere/ui/entity-views/entity-detail';
import { withDetailInlineEdits } from '@lumiere/ui/lib/with-inline-edits';
import { requireRecordId, withRecordId } from '@/lib/record-chatter';
import { inlineNumberAtLeast, requiredInlineText } from '@/lib/inline-edit-params';
import { AskAboutRecordButton } from '../../../../components/ask-about-record-button';
import { ContactConsentPanel } from '../contact-consent-panel';
import { ContactFollowupPanel } from '../contact-followup-panel';
import { ContactIdentitiesPanel } from '../contact-identities-panel';
import { ContactPaymentsAndMessagesPanel } from '../contact-payments-and-messages-panel';
import { ContactRelationshipsPanel } from '../contact-relationships-panel';
import { CrmInboxPanel } from '../crm-inbox-panel';
import { CrmRecordActions } from '../crm-record-actions';
import type { CrmRecordKind } from '../crm-workflow';
import { LeadScorePanel } from '../lead-score-panel';
import { OpportunityPresenceBanner } from '../opportunity-presence-banner';
import { RelationshipInsightPanel } from '../relationship-insight-panel';
import { crmRowChatterLabel, rowCompanyId } from '../lib/crm-row-helpers';
import type { CrmDataState } from '../hooks/use-crm-data';
import type { CrmWorkflowModals } from '../hooks/use-crm-workflow-modals';

export interface UseCrmRecordSheetsParams {
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  crmData: CrmDataState;
  workflowModals: CrmWorkflowModals;
}

export function useCrmRecordSheets({
  organizationId,
  orgId,
  operatingCompanyId,
  crmData,
  workflowModals,
}: UseCrmRecordSheetsParams) {
  const { t } = useTranslation();
  const {
    contactsRead,
    activitiesRead,
    activities,
    updateLead,
    updateOpportunity,
  } = crmData;
  const { recordActionContext, handleRecordAction } = workflowModals;

  const updateLeadAsync = updateLead.mutateAsync;
  const updateOpportunityAsync = updateOpportunity.mutateAsync;

  const leadDetail = useMemo(
    () =>
      withDetailInlineEdits(leadDetailConfig(t), {
        contactName: {
          kind: 'text',
          save: async (row, value) => {
            const recordId = requireRecordId(row);
            const contactName = requiredInlineText(
              value,
              t('crm.inlineEdit.leadNameRequired', { defaultValue: 'A lead needs a contact name' }),
            );
            await updateLeadAsync({ leadId: recordId, params: { contactName } });
          },
        },
        expectedRevenue: {
          kind: 'number',
          save: async (row, value) => {
            const recordId = requireRecordId(row);
            const expectedRevenue = inlineNumberAtLeast(
              value,
              0,
              t('crm.inlineEdit.revenueInvalid', { defaultValue: 'Enter a revenue of 0 or more' }),
            );
            await updateLeadAsync({ leadId: recordId, params: { expectedRevenue } });
          },
        },
        description: {
          kind: 'markdown',
          save: async (row, value) => {
            const recordId = requireRecordId(row);
            const description = String(value).trim();
            await updateLeadAsync({
              leadId: recordId,
              params: { description: description || null },
            });
          },
        },
      }),
    [t, updateLeadAsync],
  );

  const opportunityDetail = useMemo(
    () =>
      withDetailInlineEdits(opportunityDetailConfig(t), {
        name: {
          kind: 'text',
          save: async (row, value) => {
            const recordId = requireRecordId(row);
            const name = requiredInlineText(
              value,
              t('crm.inlineEdit.opportunityNameRequired', {
                defaultValue: 'An opportunity needs a name',
              }),
            );
            await updateOpportunityAsync({
              opportunityId: recordId,
              companyId: rowCompanyId(row, operatingCompanyId),
              params: { name },
            });
          },
        },
        expectedRevenue: {
          kind: 'number',
          save: async (row, value) => {
            const recordId = requireRecordId(row);
            const expectedRevenue = inlineNumberAtLeast(
              value,
              0,
              t('crm.inlineEdit.revenueInvalid', { defaultValue: 'Enter a revenue of 0 or more' }),
            );
            await updateOpportunityAsync({
              opportunityId: recordId,
              companyId: rowCompanyId(row, operatingCompanyId),
              params: { expectedRevenue },
            });
          },
        },
        description: {
          kind: 'markdown',
          save: async (row, value) => {
            const recordId = requireRecordId(row);
            await updateOpportunityAsync({
              opportunityId: recordId,
              companyId: rowCompanyId(row, operatingCompanyId),
              params: { description: String(value).trim() },
            });
          },
        },
      }),
    [t, updateOpportunityAsync, operatingCompanyId],
  );

  const renderRecordActions = useCallback(
    (kind: CrmRecordKind, row: EntityRow, close: () => void) => {
      const recordId = recordIdFromRow(row);
      if (!recordId) return null;
      const tab = kind === 'opportunity' ? 'opportunities' : `${kind}s`;
      return (
        <>
          <CrmRecordActions
            kind={kind}
            record={row}
            context={recordActionContext(kind)}
            onAction={(action, record) => handleRecordAction(kind, action, record)}
          />
          <AskAboutRecordButton
            entityType={kind}
            recordId={recordId}
            label={crmRowChatterLabel(tab, row)}
            activeTab={tab}
            closeRecord={close}
          />
        </>
      );
    },
    [recordActionContext, handleRecordAction],
  );

  const leadRecordSheet = useMemo(
    (): EntityRecordSheetConfig => ({
      titleKey: 'contactName',
      actions: (record, close) => renderRecordActions('lead', record, close),
      statusKey: 'state',
      statusBadgeVariants: {
        new: 'secondary',
        qualified: 'outline',
        won: 'default',
        lost: 'destructive',
        converted: 'default',
        New: 'secondary',
        Qualified: 'outline',
        Won: 'default',
        Lost: 'destructive',
      },
      statusBadgeLabels: {
        new: t('crm.leads.states.New'),
        qualified: t('crm.leads.states.Qualified'),
        won: t('crm.leads.states.Won'),
        lost: t('crm.leads.states.Lost'),
        converted: t('crm.leads.states.Converted'),
        New: t('crm.leads.states.New'),
        Qualified: t('crm.leads.states.Qualified'),
        Won: t('crm.leads.states.Won'),
        Lost: t('crm.leads.states.Lost'),
      },
      detailConfig: leadDetail,
      auditTableName: 'lead',
      customTabs: [
        {
          id: 'score',
          label: t('crm.scoring.tabLabel', 'Score'),
          content: withRecordId((recordId) => (
            <LeadScorePanel organizationId={organizationId} leadId={recordId} />
          )),
        },
        {
          id: 'activity',
          label: t('crm.chatter.timeline'),
          content: withRecordId((recordId, record) => (
            <CrmRecordChatter
              organizationId={organizationId}
              resModel="lead"
              resId={recordId}
              recordTitle={crmRowChatterLabel('leads', record)}
            />
          )),
        },
      ],
    }),
    [t, organizationId, leadDetail, renderRecordActions],
  );

  const opportunityRecordSheet = useMemo(
    (): EntityRecordSheetConfig => ({
      titleKey: 'name',
      actions: (record, close) => renderRecordActions('opportunity', record, close),
      statusKey: 'workflowStatus',
      statusBadgeVariants: { open: 'info', won: 'success', lost: 'destructive' },
      statusBadgeLabels: {
        open: t('crm.workflow.status.open'),
        won: t('crm.workflow.status.won'),
        lost: t('crm.workflow.status.lost'),
      },
      detailConfig: opportunityDetail,
      auditTableName: 'opportunity',
      customTabs: [
        {
          id: 'activity',
          label: t('crm.chatter.timeline'),
          content: withRecordId((recordId, record) => (
            <div className="space-y-3">
              <OpportunityPresenceBanner
                organizationId={organizationId}
                opportunityId={recordId}
                userName={t('crm.presence.you', 'You')}
              />
              <CrmRecordChatter
                organizationId={organizationId}
                resModel="opportunity"
                resId={recordId}
                recordTitle={crmRowChatterLabel('opportunities', record)}
              />
            </div>
          )),
        },
      ],
    }),
    [t, organizationId, opportunityDetail, renderRecordActions],
  );

  const contactDetail = useMemo(() => contactDetailConfig(t), [t]);
  const contactRecordSheet = useMemo(
    (): EntityRecordSheetConfig => ({
      titleKey: 'name',
      actions: (record, close) => renderRecordActions('contact', record, close),
      detailConfig: contactDetail,
      overviewContent: (record) => (
        <div className="space-y-4">
          {contactsRead.state.status === 'ready' && activitiesRead.state.status === 'ready' && (
            <ContactFollowupPanel
              key={String(record.id)}
              contact={record}
              activities={activities}
              scope={{ organizationId: orgId, companyId: operatingCompanyId }}
            />
          )}
          <EntityDetail config={contactDetail} data={record} />
        </div>
      ),
      wide: true,
      auditTableName: 'contact',
      customTabs: [
        {
          id: 'phones-and-roles',
          label: 'Phones & roles',
          content: withRecordId((recordId, record) => (
            <ContactIdentitiesPanel
              organizationId={organizationId}
              contactId={recordId}
              companyId={rowCompanyId(record, operatingCompanyId)}
            />
          )),
        },
        {
          id: 'relationships',
          label: t('crm.relationships.tabLabel', 'Relationships'),
          content: withRecordId((recordId, record) => (
            <div className="space-y-4">
              <RelationshipInsightPanel organizationId={organizationId} contactId={recordId} />
              <ContactRelationshipsPanel
                organizationId={organizationId}
                contactId={recordId}
                companyId={rowCompanyId(record, operatingCompanyId)}
              />
            </div>
          )),
        },
        {
          id: 'consent',
          label: t('crm.consent.tabLabel', 'Consent'),
          content: withRecordId((recordId) => (
            <ContactConsentPanel organizationId={organizationId} contactId={recordId} />
          )),
        },
        {
          id: 'inbox',
          label: t('crm.inbox.tabLabel', 'Inbox'),
          content: withRecordId((recordId) => (
            <CrmInboxPanel
              organizationId={organizationId}
              companyId={operatingCompanyId}
              contactId={recordId}
            />
          )),
        },
        {
          id: 'payments-and-messages',
          label: 'Payments & messages',
          content: withRecordId((recordId) => (
            <ContactPaymentsAndMessagesPanel
              organizationId={organizationId}
              contactId={recordId}
            />
          )),
        },
        {
          id: 'activity',
          label: t('crm.chatter.timeline'),
          content: withRecordId((recordId, record) => (
            <CrmRecordChatter
              organizationId={organizationId}
              resModel="contact"
              resId={recordId}
              recordTitle={crmRowChatterLabel('contacts', record)}
            />
          )),
        },
      ],
    }),
    [
      t,
      contactDetail,
      organizationId,
      operatingCompanyId,
      renderRecordActions,
      contactsRead.state.status,
      activitiesRead.state.status,
      activities,
      orgId,
    ],
  );

  return {
    leadRecordSheet,
    opportunityRecordSheet,
    contactRecordSheet,
  };
}

export type CrmRecordSheets = ReturnType<typeof useCrmRecordSheets>;
