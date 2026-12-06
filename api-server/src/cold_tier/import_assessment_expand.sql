-- Assessment prepares a review from uploaded originals, without dispatching
-- native business operations. Existing and manually prepared tasks stay out
-- of the background queue.
alter table lumiere_platform.import_task
    add column assessment_generation numeric(20,0) check (assessment_generation > 0),
    add column assessment_available_at timestamptz,
    add column assessment_attempts integer not null default 0 check (assessment_attempts >= 0),
    add constraint import_assessment_queue_requires_generation
        check (assessment_available_at is null or assessment_generation is not null);

create index import_assessment_due on lumiere_platform.import_task
    (assessment_available_at, created_at, organization_id, actor_identity, request_id)
    where state = 'saved' and assessment_available_at is not null;
