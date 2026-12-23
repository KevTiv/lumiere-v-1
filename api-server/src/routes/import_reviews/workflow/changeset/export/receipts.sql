select r.operation_id, r.selection, r.executor, r.approver, r.grant_revision, r.target_id, r.readback,
       coalesce(to_jsonb(r)->>'operation_type','journal') as operation_type,
       to_char(r.verified_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as verified_at
from lumiere_platform.import_changeset_receipt r
where r.organization_id=$1::text::numeric and r.company_id=$2::text::numeric
    and r.actor_identity=$3 and r.request_id=$4
order by r.verified_at,r.operation_id
limit 513
