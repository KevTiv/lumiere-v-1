-- Fenced, disposable POS fixture only. Run psql -XqAt -v ON_ERROR_STOP=1
-- -v org=4097 -f scripts/p7/reconcile.sql > pg.json inside the external fence.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
WITH scope AS (
    SELECT organization_id, applied_sequence, commit_checksum
    FROM organization_projection_watermark
    WHERE organization_id = :'org'::numeric
), latest AS (
    SELECT DISTINCT ON (table_name, row_identity_json)
           table_name, row_identity_json, commit_sequence, change_kind
    FROM organization_row_change JOIN scope USING (organization_id)
    WHERE table_name IN ('pos_order', 'pos_order_line', 'pos_payment')
    ORDER BY table_name, row_identity_json, commit_sequence DESC, ordinal DESC
)
SELECT jsonb_build_object(
    'organization_id', s.organization_id,
    'watermark', s.applied_sequence,
    'commit_checksum', s.commit_checksum,
    'rows', jsonb_build_object(
        'pos_order', ARRAY(SELECT to_jsonb(r) FROM pos_order r WHERE r.organization_id = s.organization_id),
        'pos_order_line', ARRAY(SELECT to_jsonb(r) FROM pos_order_line r WHERE r.organization_id = s.organization_id),
        'pos_payment', ARRAY(SELECT to_jsonb(r) FROM pos_payment r WHERE r.organization_id = s.organization_id)
    ),
    'changes', ARRAY(SELECT to_jsonb(c) FROM latest c WHERE change_kind <> 'delete'),
    'cold', ARRAY(SELECT to_jsonb(r) - 'archived_at' FROM cold_pos_order r WHERE r.organization_id = s.organization_id),
    'transfers', ARRAY(
        SELECT to_jsonb(t) FROM archive_transfer t
        WHERE t.organization_id = s.organization_id AND resource = 'pos_order'
    )
) FROM scope s;
COMMIT;
