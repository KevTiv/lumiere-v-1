-- A replacement retires the previous definition for new batches only.
CREATE TABLE lumiere_platform.batch_workflow (
    id bigserial PRIMARY KEY,
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('production', 'poultry', 'farming', 'manufacturing', 'service')),
    steps jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 2 AND 32),
    replaces bigint,
    retired_at timestamptz,
    request_key text NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, company_id, id),
    UNIQUE (organization_id, company_id, request_key),
    FOREIGN KEY (organization_id, company_id, replaces)
        REFERENCES lumiere_platform.batch_workflow (organization_id, company_id, id)
);

CREATE UNIQUE INDEX batch_workflow_active_name
    ON lumiere_platform.batch_workflow (organization_id, company_id, lower(name))
    WHERE retired_at IS NULL;

ALTER TABLE lumiere_platform.farm_batch
    ADD COLUMN workflow_id bigint,
    ADD FOREIGN KEY (organization_id, company_id, workflow_id)
        REFERENCES lumiere_platform.batch_workflow (organization_id, company_id, id);

CREATE TABLE lumiere_platform.batch_step_completion (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    batch_id bigint NOT NULL,
    step_number integer NOT NULL CHECK (step_number BETWEEN 1 AND 32),
    business_date date NOT NULL,
    quantity numeric(21,6) CHECK (quantity > 0),
    note text,
    details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
    request_key text NOT NULL,
    recorded_by text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, company_id, batch_id, step_number),
    UNIQUE (organization_id, company_id, batch_id, request_key),
    FOREIGN KEY (organization_id, company_id, batch_id)
        REFERENCES lumiere_platform.farm_batch (organization_id, company_id, id)
);

-- Reverse lookup from the owning ERP record, bounded to this company.
CREATE INDEX batch_step_related_record ON lumiere_platform.batch_step_completion
    (organization_id, company_id, (details->'record'), batch_id DESC)
    WHERE details ? 'record';
