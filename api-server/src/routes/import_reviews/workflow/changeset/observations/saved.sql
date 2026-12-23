-- When $3 is null, read the whole set of receipts including any orphaned
-- receipt. Otherwise read the just-inserted row before recording verification.
with receipts as (
    select operation_id, operation_type, target_id, readback
    from lumiere_platform.import_changeset_receipt
    where organization_id = $1::text::numeric and company_id = $2::text::numeric
        and operation_type in ('period_sale', 'customer_summary', 'physical_count')
        and ($3::text is null or operation_id = $3)
), observations as (
    select *
    from lumiere_platform.import_changeset_observation
    where organization_id = $1::text::numeric and company_id = $2::text::numeric
        and ($3::text is null or operation_id = $3)
)
select o.id, o.operation_id, o.group_id, o.source_key, o.batch_id, o.item_id,
       o.source_revision, o.adapter, o.start_day::text as start_day, o.end_exclusive::text,
       o.facts, o.native_record_id,
       case when n.id is not null then to_jsonb(n) - 'created_at' end as native,
       r.operation_type, r.target_id, r.readback
from observations o
full join receipts r using (operation_id)
left join lumiere_platform.module_backfill_record n
    on n.organization_id = o.organization_id and n.company_id = o.company_id
    and n.id = o.native_record_id
order by o.start_day desc, o.id
limit 2001
