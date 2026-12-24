-- A verified expense proposal is authoritative only for its original source
-- revision and its verified header. Pending or ambiguous claims stay held.
select s.value ->> 'key' as key, row_to_json(matched)::jsonb as proof
from jsonb_array_elements($3::jsonb) s(value)
cross join lateral (
    select c.source_key as "sourceKey", c.item_id::text as "itemId", c.source_revision as revision,
        p.id::text as proposal, p.proposal_sha256 as digest, p.state, c.posting_date::text as day,
        c.amount::text as amount, c.currency_id::text as currency, c.external_reference as reference,
        p.definition_json->'configuration' as config, e.entry,
        p.verification_json -> 'recordIds' ->> ((e.ordinality - 1)::int) as target
    from lumiere_platform.import_workflow_source_claim c
    join lumiere_platform.import_workflow_proposal p
        on p.organization_id=c.organization_id and p.company_id=c.company_id and p.id=c.proposal_id
    left join lateral jsonb_array_elements(p.definition_json->'entries') with ordinality e(entry,ordinality)
        on e.entry->>'itemId'=c.item_id::text
    where c.organization_id=$1::text::numeric and c.company_id=$2::text::numeric
        and c.effect_kind='historical_expense_journals' and c.released_at is null
        and (c.source_key in (s.value->>'key',s.value->>'alternate')
            or c.external_reference=s.value->>'reference'
            or (c.amount=(s.value->>'amount')::numeric and c.business_date_from<=(s.value->>'day')::date
                and c.business_date_to>(s.value->>'day')::date))
    limit 2
) matched
