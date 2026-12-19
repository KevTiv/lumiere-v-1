-- Credentials stay on the web server. The key hashes the configured connection
-- and account scope. A short lease serializes conditional remote writes.
CREATE TABLE IF NOT EXISTS work.calendar_bindings (
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    connection_key TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    bindings JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(bindings) = 'object'),
    lease_token TEXT,
    lease_local_id TEXT,
    lease_until TIMESTAMPTZ,
    PRIMARY KEY (organization_id, company_id, actor_id, connection_key)
);

-- A sealed opt-in contains only the scope and platform identity. The short
-- batch lease is separate from the per-provider-write lease above.
ALTER TABLE work.calendar_bindings
    ADD COLUMN IF NOT EXISTS background_grant TEXT,
    ADD COLUMN IF NOT EXISTS job_token TEXT,
    ADD COLUMN IF NOT EXISTS job_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_run TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS outcome TEXT CHECK (outcome IN ('ok','review','error'));

-- Only a verified accept reservation can apply inbound time changes. Retain
-- its expected provider result until the original lease is released or saved.
ALTER TABLE work.calendar_bindings
    ADD COLUMN IF NOT EXISTS lease_action TEXT,
    ADD COLUMN IF NOT EXISTS pending_receive JSONB;
