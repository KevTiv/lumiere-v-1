import { parseRecordId } from '@lumiere/erp-shared/u64';
import type { EntityRow, EntityViewConfig, FormConfig } from '@lumiere/ui';
import { contactPrimaryLabel } from '@lumiere/stdb/read-models';
import type { Contact, Lead, Opportunity } from '@lumiere/query-hooks/hooks/crm';
import { crmLeadState, crmOpportunityClosed, type CrmRecordKind } from '../crm-workflow';

export interface CrmClientProps {
  initialLeads?: Lead[];
  initialOpportunities?: Opportunity[];
  initialContacts?: Contact[];
  organizationId?: number;
}

export type CrmClientLoadedProps = Omit<CrmClientProps, 'organizationId'> & {
  organizationId: number;
};

export type CrmCsvImportKind = 'contact' | 'lead' | 'opportunity';

export type WorkflowModal =
  | { kind: 'convertLead'; form: FormConfig; leadId: bigint }
  | { kind: 'convertOpp'; form: FormConfig; opportunityId: bigint; companyId: bigint }
  | { kind: 'scheduleActivity'; form: FormConfig; targetKind: CrmRecordKind; targetId: bigint }
  | { kind: 'assignTag'; form: FormConfig; contactId: bigint }
  | { kind: 'assignCategory'; form: FormConfig; contactId: bigint }
  | { kind: 'addSegment'; form: FormConfig; contactId: bigint }
  | { kind: 'changeStage'; form: FormConfig; opportunityId: bigint; companyId: bigint }
  | { kind: 'editOpportunity'; form: FormConfig; opportunityId: bigint; companyId: bigint }
  | { kind: 'markOppLost'; form: FormConfig; opportunityId: bigint; companyId: bigint }
  | { kind: 'editContact'; form: FormConfig; contactId: bigint }
  | { kind: 'editContactAddress'; form: FormConfig; contactId: bigint }
  | { kind: 'editContactBusiness'; form: FormConfig; contactId: bigint }
  | { kind: 'editContactDetails'; form: FormConfig; contactId: bigint }
  | { kind: 'editLeadDetails'; form: FormConfig; leadId: bigint }
  | { kind: 'editLeadAddress'; form: FormConfig; leadId: bigint }
  | { kind: 'editLeadRevenue'; form: FormConfig; leadId: bigint }
  | null;

export const closedWorkflowFormConfig: FormConfig = {
  id: 'closed-crm-workflow',
  title: '',
  sections: [],
};

export function attachEmptyStateAction(
  view: EntityViewConfig['view'],
  onAction: () => void,
): EntityViewConfig['view'] {
  if (view.mode === 'table') {
    if (!view.emptyState) return view;
    return { ...view, emptyState: { ...view.emptyState, onAction } };
  }
  if (view.mode === 'table-or-board') {
    if (!view.table.emptyState) return view;
    return {
      ...view,
      table: { ...view.table, emptyState: { ...view.table.emptyState, onAction } },
    };
  }
  return view;
}

export function crmRowChatterLabel(tabId: string, row: EntityRow): string {
  const id = String(row.id ?? '');
  if (tabId === 'activities') {
    const s = String(row.summary ?? row.name ?? '').trim();
    return s || `Activity #${id}`;
  }
  if (tabId === 'leads') {
    const s = String(
      row.contactName ?? row.contact_name ?? row.name ?? row.emailFrom ?? row.email_from ?? '',
    ).trim();
    return s || `Lead #${id}`;
  }
  if (tabId === 'opportunities') {
    const s = String(row.name ?? '').trim();
    return s || `Opportunity #${id}`;
  }
  if (tabId === 'contacts') {
    const label = contactPrimaryLabel(row).trim();
    return label || `Contact #${id}`;
  }
  return id ? `Record #${id}` : 'Record';
}

export function scalarFieldString(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.toLowerCase();
  if (typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as EntityRow;
    if ('some' in obj) return scalarFieldString(obj.some);
    if ('tag' in obj && typeof obj.tag === 'string') return obj.tag.toLowerCase();
  }
  return String(value).toLowerCase();
}

export function leadStateRaw(row: EntityRow): string {
  return crmLeadState(row);
}

export function oppIsClosed(row: EntityRow): boolean {
  return crmOpportunityClosed(row);
}

export function rowCompanyId(row: EntityRow, fallback: bigint): bigint {
  const raw = row.companyId ?? row.company_id;
  if (raw == null || raw === '') return fallback;
  const id = parseRecordId(raw);
  if (!id) throw new RangeError('Invalid company ID');
  return id;
}

export function partnerId(row: EntityRow): unknown {
  return row.partnerId ?? row.partner_id;
}

export function leadStateFilterFromCategory(category: string): string {
  const trimmed = category.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return trimmed;
  return trimmed.toLowerCase();
}

export function leadStageLabel(row: EntityRow): string {
  const raw = row.state ?? row.State;
  if (raw == null) return 'Unknown';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as EntityRow;
    if ('tag' in obj && typeof obj.tag === 'string') return obj.tag;
  }
  return String(raw);
}
