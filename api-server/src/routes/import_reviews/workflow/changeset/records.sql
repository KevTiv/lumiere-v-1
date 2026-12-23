-- Historical facts and the source decision that actually produced each record.
-- Never use a later decision as the previous baseline.
select jsonb_build_object(
    'companyId', r.company_id::text, 'id', r.id::text, 'facts', r.facts,
    'start', r.period_start, 'endExclusive', r.period_end + 1,
    'source', jsonb_build_object('sha256', r.source_sha256, 'row', r.source_row, 'sheet', r.source_worksheet),
    'acceptedHistory', d.state = 'confirmed',
    'baseline', case when d.state = 'confirmed' then i.source_json ||
        jsonb_build_object('proposed', d.proposed_json, 'revision', d.revision) end
) as payload
from lumiere_platform.module_backfill_record r
join lumiere_platform.import_review_item i
    on (i.organization_id, i.company_id, i.id) = (r.organization_id, r.company_id, r.item_id)
left join lumiere_platform.import_review_decision d
    on (d.organization_id, d.company_id, d.item_id, d.revision)
       = (r.organization_id, r.company_id, r.item_id, r.source_revision)
where r.organization_id = $1::text::numeric and r.company_id = $2::text::numeric
    and r.module = 'sales' and r.facts->>'kind' = 'shop_sale'
order by r.id
limit 16001
