-- Only signed provider timestamps can start the service window. A late retry
-- must not renew a conversation. Message bodies stay in the CRM.
CREATE TABLE IF NOT EXISTS work.meta_source (
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    received_epoch BIGINT NOT NULL,
    sender_hash TEXT NOT NULL,
    PRIMARY KEY (organization_id, company_id, account_id, provider_id)
);

-- One irrevocable claim per user-approved effect. Never re-send an uncertain
-- claim, including after process death or transport timeout.
CREATE TABLE IF NOT EXISTS work.meta_dispatch (
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    effect TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('individual','group','create_group')),
    source_id TEXT NOT NULL,
    body TEXT NOT NULL,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    state TEXT NOT NULL DEFAULT 'uncertain'
        CHECK (state IN ('uncertain','accepted','sent','delivered','failed')),
    provider_id TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (organization_id, company_id, effect),
    UNIQUE (organization_id, company_id, account_id, provider_id)
);
CREATE INDEX IF NOT EXISTS meta_dispatch_source ON work.meta_dispatch
    (organization_id,company_id,account_id,source_id,claimed_at DESC);
