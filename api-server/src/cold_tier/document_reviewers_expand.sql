-- A missing assignee preserves the company administrator queue. A named
-- assignment never falls back to the queue, even if the person loses access.
alter table lumiere_platform.document_publication
    add column assigned_reviewer text
        check (assigned_reviewer ~ '^[0-9a-f]{64}$' and assigned_reviewer <> author),
    add column review_note text
        check (decision is not null and length(btrim(review_note)) between 1 and 500 or review_note is null),
    add column review_comments jsonb not null default '[]'::jsonb
        check (jsonb_typeof(review_comments) = 'array' and jsonb_array_length(review_comments) <= 50),
    add constraint document_publication_assignee_decides
        check (assigned_reviewer is null or reviewer is null or reviewer = assigned_reviewer);
