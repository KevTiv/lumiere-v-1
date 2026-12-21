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
    ADD COLUMN IF NOT EXISTS pending_receive JSONB,
    ADD COLUMN IF NOT EXISTS sync_token TEXT,
    ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

-- Self-service calendar connections (Google OAuth PKCE, Microsoft Graph OAuth PKCE,
-- and iCloud CalDAV app-specific password). Credentials are AES-256-GCM encrypted
-- and purged immediately upon revocation while preserving historical audit rows.
CREATE TABLE IF NOT EXISTS work.calendar_connections (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft', 'icloud')),
    connection_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
    account_label TEXT NOT NULL DEFAULT '',
    calendar_id TEXT,
    tenant_id TEXT,
    time_zone TEXT,
    credentials_enc TEXT,
    sync_token TEXT,
    token_version BIGINT NOT NULL DEFAULT 1,
    token_rotated_at TIMESTAMPTZ,
    connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ,
    revoked_reason TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status = 'revoked' OR credentials_enc IS NOT NULL),
    CHECK (status = 'active' OR (credentials_enc IS NULL AND revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS calendar_connections_one_active_per_scope
    ON work.calendar_connections (organization_id, company_id, actor_id, provider)
    WHERE status = 'active';

CREATE INDEX IF NOT EXISTS calendar_connections_scope_idx
    ON work.calendar_connections (organization_id, company_id, actor_id, status);

-- Single-use OAuth 2.0 PKCE + state nonces bound to exact actor/company/provider scope.
CREATE TABLE IF NOT EXISTS work.calendar_oauth_states (
    state_nonce TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft')),
    pkce_verifier_enc TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ
);

-- Explicit conflict review queue for simultaneous local and remote calendar edits.
CREATE TABLE IF NOT EXISTS work.calendar_conflicts (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    connection_key TEXT NOT NULL,
    local_id TEXT NOT NULL,
    remote_id TEXT,
    baseline_start TIMESTAMPTZ,
    baseline_stop TIMESTAMPTZ,
    baseline_version TEXT NOT NULL,
    local_start TIMESTAMPTZ,
    local_stop TIMESTAMPTZ,
    local_cancelled BOOLEAN NOT NULL DEFAULT FALSE,
    remote_start TIMESTAMPTZ,
    remote_stop TIMESTAMPTZ,
    remote_version TEXT,
    remote_cancelled BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    resolution TEXT CHECK (resolution IN ('keep_local', 'keep_remote', 'merge')),
    merged_start TIMESTAMPTZ,
    merged_stop TIMESTAMPTZ,
    detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS calendar_conflicts_one_open_per_event
    ON work.calendar_conflicts (organization_id, company_id, actor_id, connection_key, local_id)
    WHERE status = 'open';

-- Immutable audit trail for connection lifecycle, rotation, revocation and conflicts.
CREATE TABLE IF NOT EXISTS work.calendar_connection_audit (
    id BIGSERIAL PRIMARY KEY,
    connection_id TEXT NOT NULL,
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft', 'icloud')),
    event_type TEXT NOT NULL,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS calendar_connection_audit_scope_idx
    ON work.calendar_connection_audit (organization_id, company_id, actor_id, created_at DESC);
