CREATE TABLE lumiere_platform.sales_workbook (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    id text NOT NULL,
    name text NOT NULL,
    row_key_column text NOT NULL,
    mapping_json jsonb NOT NULL,
    revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
    current_source_json jsonb,
    current_rows_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, company_id, id)
);

CREATE TABLE lumiere_platform.sales_workbook_proposal (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    workbook_id text NOT NULL,
    id text NOT NULL,
    submitting_actor text NOT NULL,
    expected_revision integer NOT NULL CHECK (expected_revision >= 0),
    source_json jsonb NOT NULL,
    payload text NOT NULL,
    preview_json jsonb NOT NULL,
    receipt_json jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, company_id, workbook_id, id),
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook (organization_id, company_id, id)
);

CREATE INDEX sales_workbook_directory_by_name
    ON lumiere_platform.sales_workbook (organization_id, company_id, lower(name), id)
    WHERE revision > 0;
CREATE UNIQUE INDEX sales_workbook_one_accepted_version
    ON lumiere_platform.sales_workbook_proposal (organization_id, company_id, workbook_id, expected_revision)
    WHERE receipt_json IS NOT NULL;

-- Serialize the cursor within the company transaction. A global sequence can
-- expose a higher ID while a lower one is still waiting to commit.
CREATE TABLE lumiere_platform.sales_workbook_activity_clock (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    last_position bigint NOT NULL CHECK (last_position > 0),
    PRIMARY KEY (organization_id, company_id)
);

CREATE TABLE lumiere_platform.sales_workbook_activity (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    position bigint NOT NULL,
    workbook_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('connected', 'review_prepared', 'revision_applied',
        'remote_linked', 'remote_pulled', 'remote_published', 'remote_change_reported')),
    revision integer CHECK (revision >= 0),
    proposal_id text,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (organization_id, company_id, position),
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook (organization_id, company_id, id)
);

CREATE FUNCTION lumiere_platform.append_sales_workbook_event(
    org numeric, company numeric, book text, event_kind text, version integer, proposal text
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    next_position bigint;
BEGIN
    INSERT INTO lumiere_platform.sales_workbook_activity_clock AS clock
        (organization_id, company_id, last_position) VALUES (org, company, 1)
    ON CONFLICT (organization_id, company_id) DO UPDATE SET last_position = clock.last_position + 1
    RETURNING last_position INTO next_position;
    INSERT INTO lumiere_platform.sales_workbook_activity
        (organization_id, company_id, position, workbook_id, kind, revision, proposal_id)
    VALUES (org, company, next_position, book, event_kind, version, proposal);
END;
$$;

CREATE FUNCTION lumiere_platform.capture_sales_workbook_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'sales_workbook' THEN
        PERFORM lumiere_platform.append_sales_workbook_event(NEW.organization_id, NEW.company_id,
            NEW.id, 'connected', NEW.revision, NULL);
    ELSIF TG_OP = 'INSERT' THEN
        PERFORM lumiere_platform.append_sales_workbook_event(NEW.organization_id, NEW.company_id,
            NEW.workbook_id, 'review_prepared', NEW.expected_revision, NEW.id);
    ELSE
        PERFORM lumiere_platform.append_sales_workbook_event(NEW.organization_id, NEW.company_id,
            NEW.workbook_id, 'revision_applied', NEW.expected_revision + 1, NEW.id);
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER sales_workbook_registered AFTER INSERT ON lumiere_platform.sales_workbook
    FOR EACH ROW EXECUTE FUNCTION lumiere_platform.capture_sales_workbook_event();
CREATE TRIGGER sales_workbook_review_prepared AFTER INSERT ON lumiere_platform.sales_workbook_proposal
    FOR EACH ROW EXECUTE FUNCTION lumiere_platform.capture_sales_workbook_event();
CREATE TRIGGER sales_workbook_revision_applied AFTER UPDATE OF receipt_json ON lumiere_platform.sales_workbook_proposal
    FOR EACH ROW WHEN (OLD.receipt_json IS NULL AND NEW.receipt_json IS NOT NULL)
    EXECUTE FUNCTION lumiere_platform.capture_sales_workbook_event();

CREATE TABLE lumiere_platform.sales_workbook_remote (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    workbook_id text NOT NULL,
    document_id numeric(20,0) NOT NULL,
    connection_id numeric(20,0) NOT NULL,
    external_id text NOT NULL,
    bound_by text NOT NULL,
    original_sha256 text NOT NULL,
    last_etag text NOT NULL,
    PRIMARY KEY (organization_id, company_id, workbook_id),
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook (organization_id, company_id, id)
);

CREATE TABLE lumiere_platform.sales_workbook_remote_review (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    workbook_id text NOT NULL,
    id text NOT NULL,
    actor text NOT NULL,
    revision integer NOT NULL,
    etag text NOT NULL,
    source_sha256 text NOT NULL,
    output_sha256 text NOT NULL,
    output_plan jsonb NOT NULL,
    published_etag text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, company_id, workbook_id, id),
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook_remote (organization_id, company_id, workbook_id)
);

-- A cell is owned only after an operator publishes a change and the remote bytes are verified.
CREATE TABLE lumiere_platform.sales_workbook_remote_cell (
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    workbook_id text NOT NULL,
    sheet_name text NOT NULL,
    match_header text NOT NULL,
    value_header text NOT NULL,
    row_key text NOT NULL,
    source_field text NOT NULL CHECK (source_field IN ('orderId', 'importStatus')),
    published_value text NOT NULL,
    PRIMARY KEY (organization_id, company_id, workbook_id, sheet_name, match_header, value_header, row_key),
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook_remote (organization_id, company_id, workbook_id)
);

CREATE TABLE lumiere_platform.sales_workbook_remote_watch (
    channel_id text PRIMARY KEY CHECK (channel_id ~ '^[0-9a-f]{32}$'),
    organization_id numeric(20,0) NOT NULL,
    company_id numeric(20,0) NOT NULL,
    workbook_id text NOT NULL,
    document_id numeric(20,0) NOT NULL,
    connection_id numeric(20,0) NOT NULL,
    external_id text NOT NULL,
    token_sha256 bytea NOT NULL CHECK (octet_length(token_sha256) = 32),
    resource_id text CHECK (length(resource_id) BETWEEN 1 AND 256),
    pending_resource_id text CHECK (length(pending_resource_id) BETWEEN 1 AND 256),
    pending_change boolean NOT NULL DEFAULT false,
    last_message_number numeric(20,0) CHECK (last_message_number > 0),
    last_change_at timestamptz,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (organization_id, company_id, workbook_id)
        REFERENCES lumiere_platform.sales_workbook_remote (organization_id, company_id, workbook_id),
    CHECK (resource_id IS NULL OR (pending_resource_id IS NULL AND NOT pending_change))
);

CREATE UNIQUE INDEX sales_workbook_remote_watch_stage
    ON lumiere_platform.sales_workbook_remote_watch
        (organization_id, company_id, workbook_id, (resource_id IS NOT NULL));
