// The HTTP projection can carry 64-bit values as decimal strings. Read models
// also receive decoded subscription rows and older snake_case projections.
export type WireInteger = bigint | number | string

export type CompanyScope = {
  organizationId?: WireInteger
  organization_id?: WireInteger
  companyId?: WireInteger | null
  company_id?: WireInteger | null
}

export function inCompany(row: CompanyScope, organizationId: bigint, companyId: number) {
  return String(row.organizationId ?? row.organization_id) === String(organizationId)
    && String(row.companyId ?? row.company_id) === String(companyId)
}

export type WorkflowVersionRow = CompanyScope & {
  id?: WireInteger
  name?: string
  version?: WireInteger
  model?: string
  status?: unknown
  statusTag?: string
  metadata?: unknown
  schedulePaused?: boolean
  scheduleRevision?: WireInteger
}

export type WorkflowInstanceRow = CompanyScope & {
  id?: WireInteger
  workflowVersionId?: WireInteger
  workflow_version_id?: WireInteger
  correlationId?: string
  correlation_id?: string
  startedAt?: unknown
  started_at?: unknown
  state?: unknown
  stateTag?: string
  revision?: WireInteger
  activeTokenCount?: WireInteger
  active_token_count?: WireInteger
}
