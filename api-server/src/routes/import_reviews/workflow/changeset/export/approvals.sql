-- Only the reviewed group IDs and comparison digest leave the private proposal.
select a.approver, a.grant_revision, a.selection,
       v.proposal->>'revision' as comparison,
       v.proposal#>'{review,staged}' as groups,
       to_char(a.approved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as approved_at
from lumiere_platform.import_changeset_approval a
join lumiere_platform.import_changeset_revision v
    using (organization_id,company_id,actor_identity,request_id,revision)
where a.organization_id=$1::text::numeric and a.company_id=$2::text::numeric
    and a.actor_identity=$3 and a.request_id=$4
order by a.approved_at, a.selection, a.grant_revision, a.approver
limit 129
