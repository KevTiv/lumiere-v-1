insert into lumiere_platform.import_changeset_observation
    (organization_id, company_id, batch_id, item_id, source_revision, source_key,
     operation_id, group_id, adapter, start_day, end_exclusive, facts, native_record_id)
select i.organization_id, i.company_id, i.batch_id, i.id, i.revision, $8, $9, $10,
       $11, $12::text::date, $13::text::date, $14, $15
from lumiere_platform.import_task_review t
join lumiere_platform.import_review_item i using (organization_id, company_id, batch_id)
where t.organization_id = $1::text::numeric and t.company_id = $2::text::numeric
    and t.actor_identity = $3 and t.request_id = $4 and not t.from_inspection
    and i.batch_id = $5 and i.id = $6 and i.revision = $7 and i.state <> 'excluded'
for share of i
on conflict do nothing
returning id
