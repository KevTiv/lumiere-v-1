-- A reviewed source range is a candidate. Same date or amount alone proves nothing.
select jsonb_build_object(
    'id', l.record_id::text, 'companyId', l.company_id::text, 'sha256', l.checksum,
    'sheet', l.sheet, 'first', l.first_row, 'last', l.last_row
) as payload
from lumiere_platform.record_source_link l
where l.organization_id = $1::text::numeric and l.company_id = $2::text::numeric
    and l.record_kind = 'account_move'
    and exists (
        select 1 from lumiere_platform.import_task_review t
        join lumiere_platform.import_review_item i using (organization_id, company_id, batch_id)
        where t.organization_id = l.organization_id and t.company_id = l.company_id
            and t.actor_identity = $3 and t.request_id = $4 and not t.from_inspection
            and i.state <> 'excluded' and i.source_json #>> '{source,sha256}' = l.checksum
            -- Import ordinals do not identify a physical spreadsheet row.
            and coalesce(i.source_json #>> '{source,rowBasis}', 'source_line') = 'source_line'
            and coalesce(i.source_json #>> '{source,sheet}', case
                when lower(i.source_json #>> '{source,file}') like '%.csv'
                    and coalesce(i.source_json #>> '{source,multiWorksheet}', 'false') = 'false'
                then 'CSV' end) = l.sheet
            and (i.source_json #>> '{source,row}')::bigint between l.first_row and l.last_row
    )
order by l.record_id, l.id
limit 257
