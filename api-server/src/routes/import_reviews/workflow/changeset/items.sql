select i.source_json || jsonb_build_object(
    'companyId', i.company_id::text, 'batchId', i.batch_id::text, 'itemId', i.id::text,
    'revision', i.revision, 'state', i.state, 'proposed', i.proposed_json
) as payload
from lumiere_platform.import_task_review t
join lumiere_platform.import_review_item i using (organization_id, company_id, batch_id)
where t.organization_id = $1::text::numeric and t.company_id = $2::text::numeric
    and t.actor_identity = $3 and t.request_id = $4 and not t.from_inspection
    and i.state <> 'excluded'
order by i.batch_id, i.id
limit 10001
