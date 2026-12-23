-- Private, append-only routing metadata. Re-project the authorized fields
-- from the source at read time. Never copy cells or grant destination rights.
create table lumiere_platform.import_source_review_request (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    profile_id text not null,
    revision integer not null,
    request_id text not null check (request_id ~ '^[0-9a-f]{32}$'),
    review_token text not null check (review_token ~ '^[0-9a-f]{64}$'),
    requester_identity text not null check (requester_identity ~ '^[0-9a-f]{64}$'),
    reviewer_identity text not null check (reviewer_identity ~ '^[0-9a-f]{64}$'),
    selection jsonb not null check (jsonb_typeof(selection) = 'object'),
    created_at timestamptz not null default now(),
    primary key (organization_id, company_id, profile_id, revision, request_id),
    foreign key (organization_id, company_id, profile_id, revision)
        references lumiere_platform.import_source_profile_revision
            (organization_id, company_id, profile_id, revision),
    check (requester_identity <> reviewer_identity)
);

create index import_source_review_inbox on lumiere_platform.import_source_review_request
    (organization_id, company_id, profile_id, revision, review_token, created_at desc);

create table lumiere_platform.import_source_review_decision (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    profile_id text not null,
    revision integer not null,
    request_id text not null,
    reviewer_identity text not null check (reviewer_identity ~ '^[0-9a-f]{64}$'),
    decision text not null check (decision in ('acknowledge', 'return_for_revision')),
    created_at timestamptz not null default now(),
    primary key (organization_id, company_id, profile_id, revision, request_id),
    foreign key (organization_id, company_id, profile_id, revision, request_id)
        references lumiere_platform.import_source_review_request
            (organization_id, company_id, profile_id, revision, request_id)
);

create trigger import_source_request_immutable
before update or delete on lumiere_platform.import_source_review_request
for each row execute function lumiere_platform.reject_import_source_profile_mutation();

create trigger import_source_decision_immutable
before update or delete on lumiere_platform.import_source_review_decision
for each row execute function lumiere_platform.reject_import_source_profile_mutation();
