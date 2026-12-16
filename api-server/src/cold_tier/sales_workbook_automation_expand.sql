-- Each row delegates preparation for one previously verified file binding.
-- Jobs re-resolve the grantor's current native principal for every attempt.
CREATE TABLE lumiere_platform.sales_workbook_automation (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    workbook_id text NOT NULL,
    document_id numeric(20,0) NOT NULL,
    connection_id numeric(20,0) NOT NULL,
    external_id text NOT NULL,
    granted_by text NOT NULL,
    platform_user_id text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    renew_watch boolean NOT NULL DEFAULT false,
    next_check_at timestamptz NOT NULL DEFAULT now(),
    lease_id text UNIQUE,
    lease_until timestamptz,
    last_checked_at timestamptz,
    last_outcome text CHECK (last_outcome IN ('prepared','unchanged','needsReview','retry','accessDenied')),
    proposal_id text,
    PRIMARY KEY (organization_id, company_id, workbook_id),
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook_remote (organization_id, company_id, workbook_id) ON DELETE CASCADE,
    CHECK ((lease_id IS NULL) = (lease_until IS NULL))
);
CREATE INDEX sales_workbook_automation_due ON lumiere_platform.sales_workbook_automation(next_check_at) WHERE enabled;
