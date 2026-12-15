-- Run after the Sales workbook migration in a disposable PostgreSQL database.
BEGIN;
INSERT INTO lumiere_platform.sales_workbook (organization_id, company_id, id, name, row_key_column, mapping_json)
VALUES (410, 11, repeat('a',32), 'Sales ledger', 'Ref', '{}'),
       (410, 12, repeat('a',32), 'Another company', 'Ref', '{}'),
       (411, 11, repeat('a',32), 'Another organization', 'Ref', '{}');

INSERT INTO lumiere_platform.sales_workbook_proposal
    (organization_id, company_id, workbook_id, id, submitting_actor, expected_revision, source_json, payload, preview_json)
VALUES (410, 11, repeat('a',32), repeat('b',32), 'reviewer', 0,
        jsonb_build_object('fileName','fixture.xlsx','sourceSha256',repeat('c',64)), 'reviewed', '{}');
SAVEPOINT stale;
UPDATE lumiere_platform.sales_workbook_proposal SET receipt_json = '{"jobId":"4"}'
WHERE organization_id = 410 AND company_id = 11;
ROLLBACK TO stale;
UPDATE lumiere_platform.sales_workbook_proposal SET receipt_json = jsonb_build_object('jobId','5','sourceSha256',repeat('c',64))
WHERE organization_id = 410 AND company_id = 11;
-- Replaying the same receipt must not create another downstream action.
UPDATE lumiere_platform.sales_workbook_proposal SET receipt_json = receipt_json
WHERE organization_id = 410 AND company_id = 11;

DO $$
DECLARE
    kinds text[];
    positions bigint[];
BEGIN
    SELECT array_agg(kind ORDER BY position), array_agg(position ORDER BY position)
    INTO kinds, positions FROM lumiere_platform.sales_workbook_activity
    WHERE organization_id = 410 AND company_id = 11;
    IF kinds IS DISTINCT FROM ARRAY['connected', 'review_prepared', 'revision_applied']
        OR positions IS DISTINCT FROM ARRAY[1,2,3]::bigint[] THEN
        RAISE EXCEPTION 'incorrect event order %, %', kinds, positions;
    END IF;
    IF (SELECT count(*) FROM lumiere_platform.sales_workbook_activity
        WHERE (organization_id, company_id) IN ((410,12), (411,11))
        AND position = 1 AND kind = 'connected') <> 2 THEN
        RAISE EXCEPTION 'company and organization cursors must be independent';
    END IF;
END;
$$;
-- Durable cell provenance belongs to one workbook, worksheet, key column, output
-- column and key. A second company may publish a different value for that key.
INSERT INTO lumiere_platform.sales_workbook_remote
    (organization_id, company_id, workbook_id, document_id, connection_id, external_id,
     bound_by, original_sha256, last_etag)
VALUES (410, 11, repeat('a',32), 50, 20, 'sales-file', 'owner', repeat('a',64), '"v1"'),
       (410, 12, repeat('a',32), 51, 21, 'other-file', 'owner', repeat('b',64), '"v3"');
INSERT INTO lumiere_platform.sales_workbook_remote_cell
    (organization_id, company_id, workbook_id, sheet_name, match_header, value_header,
     row_key, source_field, published_value)
VALUES (410,11,repeat('a',32),'Sales','Ref','Result','R1','importStatus','created'),
       (410,11,repeat('a',32),'Sales','Ref','Result','R2','importStatus','created'),
       (410,12,repeat('a',32),'Sales','Ref','Result','R1','importStatus','updated');

-- The two approved rows last received the same scalar from the ERP. Only the
-- first still matches it in the uploaded file. The worker must reject the batch.
DO $$
DECLARE
    changed_by_editor text[];
BEGIN
    SELECT array_agg(cell.row_key ORDER BY cell.row_key) INTO changed_by_editor
    FROM lumiere_platform.sales_workbook_remote_cell cell
    JOIN (VALUES ('R1','created'),('R2','on hold')) AS uploaded(key,value)
      ON cell.row_key=uploaded.key
    WHERE cell.organization_id=410 AND cell.company_id=11 AND cell.workbook_id=repeat('a',32)
      AND cell.sheet_name='Sales' AND cell.match_header='Ref' AND cell.value_header='Result'
      AND cell.published_value<>uploaded.value;
    IF changed_by_editor IS DISTINCT FROM ARRAY['R2'] THEN
        RAISE EXCEPTION 'uploaded values must compare against their exact prior scoped scalar';
    END IF;
END;
$$;

SAVEPOINT write_receipt;
UPDATE lumiere_platform.sales_workbook_remote_cell SET published_value='unchanged'
WHERE organization_id=410 AND company_id=11 AND workbook_id=repeat('a',32)
  AND sheet_name='Sales' AND match_header='Ref' AND value_header='Result' AND row_key='R1';
SELECT lumiere_platform.append_sales_workbook_event(410,11,repeat('a',32),'remote_published',1,NULL);
ROLLBACK TO write_receipt;
DO $$
BEGIN
    IF (SELECT count(*) FROM lumiere_platform.sales_workbook_remote_cell
        WHERE organization_id=410 AND company_id=11 AND published_value='created') <> 2
       OR EXISTS (SELECT 1 FROM lumiere_platform.sales_workbook_activity
                  WHERE organization_id=410 AND company_id=11 AND kind='remote_published') THEN
        RAISE EXCEPTION 'partial publication must roll back both ownership and the activity receipt';
    END IF;
    IF (SELECT published_value FROM lumiere_platform.sales_workbook_remote_cell
        WHERE organization_id=410 AND company_id=12 AND row_key='R1') <> 'updated' THEN
        RAISE EXCEPTION 'another company changed';
    END IF;
END;
$$;
INSERT INTO lumiere_platform.sales_workbook_remote_watch
    (channel_id, organization_id, company_id, workbook_id, document_id, connection_id, external_id,
     token_sha256, resource_id, pending_resource_id, pending_change, last_message_number, expires_at)
VALUES (repeat('1',32),410,11,repeat('a',32),50,20,'sales-file',
        decode(repeat('10',32),'hex'),'drive-resource',NULL,false,18446744073709551615,now()+interval '1 hour'),
       (repeat('2',32),410,11,repeat('a',32),50,20,'sales-file',
        decode(repeat('20',32),'hex'),NULL,'drive-resource',true,1,now()+interval '90 seconds'),
       (repeat('3',32),410,12,repeat('a',32),51,21,'other-file',
        decode(repeat('30',32),'hex'),'other-resource',NULL,false,1,now()+interval '1 hour');

DO $$
BEGIN
    IF (SELECT count(*) FROM lumiere_platform.sales_workbook_remote_watch
        WHERE organization_id=410 AND company_id=11) <> 2 THEN
        RAISE EXCEPTION 'a pending renewal must coexist with its active channel';
    END IF;
    IF (SELECT last_message_number FROM lumiere_platform.sales_workbook_remote_watch
        WHERE channel_id=repeat('1',32)) <> 18446744073709551615 THEN
        RAISE EXCEPTION 'provider message number must retain uint64 precision';
    END IF;
    IF (SELECT count(*) FROM lumiere_platform.sales_workbook_activity
        WHERE organization_id=410 AND company_id=11 AND kind='remote_change_reported') <> 0 THEN
        RAISE EXCEPTION 'pending registration must not itself report workbook activity';
    END IF;
    BEGIN
        INSERT INTO lumiere_platform.sales_workbook_remote_watch
            (channel_id, organization_id, company_id, workbook_id, document_id, connection_id,
             external_id, token_sha256, expires_at)
        VALUES (repeat('4',32),410,11,repeat('a',32),50,20,
                'sales-file',decode(repeat('40',32),'hex'),now()+interval '1 hour');
        RAISE EXCEPTION 'a workbook must have at most one pending registration';
    EXCEPTION WHEN unique_violation THEN
        NULL;
    END;
END;
$$;
SELECT lumiere_platform.append_sales_workbook_event(410,11,repeat('a',32),'remote_change_reported',1,NULL);
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM lumiere_platform.sales_workbook_activity
                   WHERE organization_id=410 AND company_id=11 AND position=4
                     AND kind='remote_change_reported' AND proposal_id IS NULL)
       OR EXISTS (SELECT 1 FROM lumiere_platform.sales_workbook_activity
                  WHERE company_id=12 AND kind='remote_change_reported') THEN
        RAISE EXCEPTION 'a Drive change is metadata for its own workbook and company';
    END IF;
END;
$$;
ROLLBACK;
