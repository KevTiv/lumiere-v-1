CREATE TABLE lumiere_platform.record_source_link (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organization_id numeric(20,0) NOT NULL CHECK (organization_id > 0),
    company_id numeric(20,0) NOT NULL CHECK (company_id > 0),
    record_kind text NOT NULL CHECK (record_kind IN ('account_move', 'account_move_line')),
    record_id numeric(20,0) NOT NULL CHECK (record_id > 0),
    document_id numeric(20,0) NOT NULL CHECK (document_id > 0),
    version_id numeric(20,0) NOT NULL CHECK (version_id > 0),
    checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
    sheet text NOT NULL CHECK (octet_length(sheet) BETWEEN 1 AND 255),
    first_row integer NOT NULL CHECK (first_row > 0),
    last_row integer NOT NULL CHECK (last_row >= first_row),
    reviewed_by text NOT NULL CHECK (reviewed_by <> ''),
    reason text NOT NULL CHECK (octet_length(reason) BETWEEN 1 AND 512),
    reviewed_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, company_id, record_kind, record_id, document_id, version_id, sheet, first_row, last_row)
);

-- The association is the review receipt. Preserve the original decision on
-- retries and keep it independent of the linked accounting record.
CREATE FUNCTION lumiere_platform.keep_record_source_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'record source reviews are immutable';
END;
$$;

CREATE TRIGGER keep_record_source_link BEFORE UPDATE OR DELETE ON lumiere_platform.record_source_link
    FOR EACH ROW EXECUTE FUNCTION lumiere_platform.keep_record_source_link();
