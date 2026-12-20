-- Private mobile-money secrets & ephemeral transport queues.
-- NOT a source of truth or financial ledger!
-- Authoritative state (connections, principals, collection intents, verified
-- event receipts, and payment transactions) lives in SpacetimeDB
-- (`spacetimedb/src/integrations/payment_provider.rs` and `payment_management.rs`).
-- Installed only by the explicit `payment-integration-worker --migrate` command.

CREATE TABLE lumiere_payments.provider_secret (
    credentials_reference text PRIMARY KEY CHECK (length(credentials_reference) BETWEEN 8 AND 255),
    organization_id bigint NOT NULL CHECK (organization_id > 0),
    company_id bigint NOT NULL CHECK (company_id > 0),
    payment_account_id bigint NOT NULL CHECK (payment_account_id > 0),
    provider text NOT NULL
        CHECK (provider IN ('mtn_momo', 'airtel_money', 'mpesa_daraja')),
    -- AES-256-GCM JSON payload of provider API secrets (never stored in SpacetimeDB).
    encrypted_credentials text,
    -- AES-256-GCM encrypted webhook URL token (so admin can view/copy callback URL).
    encrypted_webhook_token text NOT NULL,
    -- SHA-256 hex digest for constant-time webhook authentication without decrypting.
    webhook_token_hash text NOT NULL UNIQUE CHECK (length(webhook_token_hash) = 64),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, company_id, payment_account_id)
);

CREATE TABLE lumiere_payments.webhook_inbox (
    id bigserial PRIMARY KEY,
    organization_id bigint NOT NULL CHECK (organization_id > 0),
    company_id bigint NOT NULL CHECK (company_id > 0),
    connection_id bigint NOT NULL CHECK (connection_id > 0),
    provider text NOT NULL CHECK (provider IN ('mtn_momo', 'airtel_money', 'mpesa_daraja')),
    http_method text NOT NULL CHECK (http_method IN ('PUT', 'POST')),
    event_key text NOT NULL CHECK (length(event_key) = 64),
    payload_json text NOT NULL CHECK (octet_length(payload_json) <= 262144),
    state text NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'processing', 'retry', 'processed', 'quarantined')),
    attempts integer NOT NULL DEFAULT 0,
    lease_token text,
    lease_until timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    reason_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (connection_id, event_key)
);

CREATE INDEX payment_webhook_due
    ON lumiere_payments.webhook_inbox (state, next_attempt_at, id)
    WHERE state IN ('pending', 'retry');

CREATE TABLE lumiere_payments.webhook_attempt (
    id bigserial PRIMARY KEY,
    inbox_id bigint NOT NULL REFERENCES lumiere_payments.webhook_inbox(id),
    lease_token text NOT NULL,
    outcome text NOT NULL,
    reason_code text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now()
);

-- Ephemeral polling schedule for non-terminal SpacetimeDB PaymentCollectionIntent rows.
-- Rows are marked 'done' once SpacetimeDB records a terminal state (confirmed/failed/expired).
CREATE TABLE lumiere_payments.poll_schedule (
    intent_id bigint PRIMARY KEY CHECK (intent_id > 0),
    intent_key text NOT NULL UNIQUE CHECK (length(intent_key) BETWEEN 16 AND 128),
    organization_id bigint NOT NULL CHECK (organization_id > 0),
    company_id bigint NOT NULL CHECK (company_id > 0),
    connection_id bigint NOT NULL CHECK (connection_id > 0),
    credentials_reference text NOT NULL REFERENCES lumiere_payments.provider_secret(credentials_reference),
    provider text NOT NULL CHECK (provider IN ('mtn_momo', 'airtel_money', 'mpesa_daraja')),
    environment text NOT NULL CHECK (environment IN ('sandbox', 'live')),
    target_environment text NOT NULL CHECK (length(target_environment) BETWEEN 1 AND 64),
    expected_amount_text text NOT NULL CHECK (length(expected_amount_text) BETWEEN 1 AND 32),
    expected_currency_code text NOT NULL CHECK (length(expected_currency_code) = 3),
    state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'done')),
    attempts integer NOT NULL DEFAULT 0,
    last_polled_at timestamptz,
    next_poll_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    lease_token text,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX payment_poll_due
    ON lumiere_payments.poll_schedule (state, next_poll_at, intent_id)
    WHERE state = 'active';

REVOKE ALL ON ALL TABLES IN SCHEMA lumiere_payments FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA lumiere_payments FROM PUBLIC;
