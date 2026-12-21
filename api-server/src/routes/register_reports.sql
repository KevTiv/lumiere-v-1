-- A session owns one append-only chain. Reports never post a POS movement.
CREATE TABLE IF NOT EXISTS work.register_reports (
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    config_id TEXT NOT NULL,
    revision INT NOT NULL CHECK (revision > 0),
    action TEXT NOT NULL CHECK (action IN ('submit', 'correct', 'review')),
    actor_id TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    reason TEXT,
    source_message_id TEXT,
    source_provider_id TEXT,
    snapshot JSONB NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    PRIMARY KEY (organization_id, company_id, session_id, revision),
    CHECK ((revision = 1) = (action = 'submit')),
    CHECK (action <> 'correct' OR (reason IS NOT NULL AND length(trim(reason)) > 0)),
    CHECK ((source_message_id IS NULL) = (source_provider_id IS NULL))
);
CREATE INDEX IF NOT EXISTS register_reports_source
    ON work.register_reports (organization_id, company_id, source_message_id)
    WHERE source_message_id IS NOT NULL;

-- Approved history is user-supplied evidence. It has no provider message ID.
-- Closed sessions can receive evidence without modifying their report chain.
CREATE TABLE IF NOT EXISTS work.register_imports (
    organization_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    config_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    history_item_id BIGINT NOT NULL CHECK (history_item_id > 0),
    report_revision INT,
    actor_id TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    counted_minor BIGINT NOT NULL CHECK (counted_minor BETWEEN 0 AND 9007199254740991),
    currency_code TEXT NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
    decimals INT NOT NULL CHECK (decimals BETWEEN 0 AND 6),
    PRIMARY KEY (organization_id, company_id, history_item_id),
    FOREIGN KEY (organization_id, company_id, session_id, report_revision)
       REFERENCES work.register_reports (organization_id, company_id, session_id, revision)
);
CREATE INDEX IF NOT EXISTS register_imports_by_session
    ON work.register_imports (organization_id, company_id, session_id, config_id, recorded_at);
