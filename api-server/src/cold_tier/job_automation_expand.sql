-- Durable delivery for an immutable step. No session credentials or wage data.
CREATE TABLE lumiere_platform.job_automation (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    batch_id bigint NOT NULL,
    step_number integer NOT NULL,
    action text NOT NULL CHECK (action IN ('consume', 'invoice', 'payroll')),
    target_id numeric(20,0) NOT NULL CHECK (target_id > 0),
    operation_key uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    baseline jsonb NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    last_attempt_at timestamptz,
    attempted_by text,
    outcome text NOT NULL DEFAULT 'pending'
        CHECK (outcome IN ('pending', 'review', 'uncertain', 'verified')),
    result_id numeric(20,0),
    verified_at timestamptz,
    PRIMARY KEY (organization_id, company_id, batch_id, step_number),
    FOREIGN KEY (organization_id, company_id, batch_id, step_number)
        REFERENCES lumiere_platform.batch_step_completion
        (organization_id, company_id, batch_id, step_number),
    CHECK ((outcome = 'verified') = (verified_at IS NOT NULL AND result_id IS NOT NULL))
);

-- A whole material run or payslip can only be claimed by one job.
-- Sales orders may be invoiced again after a later partial delivery.
CREATE UNIQUE INDEX job_automation_once
    ON lumiere_platform.job_automation (organization_id, company_id, action, target_id)
    WHERE action <> 'invoice' OR outcome <> 'verified';
