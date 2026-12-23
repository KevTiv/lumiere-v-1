-- Reconstruct precisely the saved CoverageRow before returning any references.
-- An absent sale is a failed readback. Never export a smaller coverage set.
select d.operation_id, d.group_id, d.journal_id::text, d.record_id, d.batch_id, d.item_id,
       d.source_revision, d.product_id::text, s.period_start::text as day,
       case when octet_length(s.facts::text) <= 32768 then s.facts end as facts,
       i.source_json#>>'{source,row}' as source_row,
       i.source_json#>>'{source,sha256}' as source_checksum
from lumiere_platform.import_changeset_receipt r
join lumiere_platform.import_changeset_detail d using (organization_id,company_id,operation_id)
left join lumiere_platform.module_backfill_record s
    on s.organization_id=d.organization_id and s.company_id=d.company_id
    and s.id=d.record_id and s.module='sales' and s.period_start=s.period_end and s.facts->>'kind'='shop_sale'
left join lumiere_platform.import_review_item i
    on i.organization_id=d.organization_id and i.company_id=d.company_id
    and i.batch_id=d.batch_id and i.id=d.item_id
where r.organization_id=$1::text::numeric and r.company_id=$2::text::numeric
    and r.actor_identity=$3 and r.request_id=$4
order by d.operation_id, d.record_id
limit 1025
