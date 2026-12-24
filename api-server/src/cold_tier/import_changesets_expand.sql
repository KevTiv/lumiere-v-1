-- Private, append-only planning storage. Old task and review readers remain valid.
create table lumiere_platform.import_changeset_revision (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    actor_identity text not null,
    request_id text not null,
    revision text not null check (revision ~ '^[0-9a-f]{64}$'),
    parent_revision text,
    schema_version integer not null check (schema_version = 1),
    policy_version integer not null check (policy_version > 0),
    producer text not null check (producer in ('erp','harness')),
    proposal jsonb not null check (jsonb_typeof(proposal) = 'object'),
    baselines jsonb not null check (jsonb_typeof(baselines) = 'array'),
    created_at timestamptz not null default now(),
    primary key (organization_id, company_id, actor_identity, request_id, revision),
    foreign key (organization_id, company_id, actor_identity, request_id)
        references lumiere_platform.import_task (organization_id, company_id, actor_identity, request_id),
    check (parent_revision is distinct from revision),
    foreign key (organization_id, company_id, actor_identity, request_id, parent_revision)
        references lumiere_platform.import_changeset_revision
        (organization_id, company_id, actor_identity, request_id, revision)
);

create table lumiere_platform.import_changeset_approval (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    actor_identity text not null,
    request_id text not null,
    revision text not null,
    selection text not null check (selection ~ '^[0-9a-f]{64}$'),
    approver text not null check (length(approver) > 0),
    grant_revision integer not null check (grant_revision > 0),
    approved_at timestamptz not null default now(),
    primary key (organization_id, company_id, actor_identity, request_id, revision, selection, approver, grant_revision),
    foreign key (organization_id, company_id, actor_identity, request_id, revision)
        references lumiere_platform.import_changeset_revision
        (organization_id, company_id, actor_identity, request_id, revision)
);

-- A receipt requires an exact approval and a verified native readback digest.
create table lumiere_platform.import_changeset_receipt (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    actor_identity text not null,
    request_id text not null,
    revision text not null,
    selection text not null,
    approver text not null,
    grant_revision integer not null,
    executor text not null check (length(executor) > 0),
    request_key text not null check (length(request_key) between 1 and 128),
    operation_id text not null check (operation_id ~ '^[0-9a-f]{64}$'),
    target_id text not null check (length(target_id) > 0),
    readback text not null check (readback ~ '^[0-9a-f]{64}$'),
    verified_at timestamptz not null,
    primary key (organization_id, company_id, request_key, operation_id),
    unique (organization_id, company_id, operation_id),
    foreign key (organization_id, company_id, actor_identity, request_id, revision, selection, approver, grant_revision)
        references lumiere_platform.import_changeset_approval
        (organization_id, company_id, actor_identity, request_id, revision, selection, approver, grant_revision)
);

create function lumiere_platform.keep_import_changeset_history()
returns trigger language plpgsql as $$
begin
    raise exception 'changeset history is immutable';
end;
$$;

create trigger keep_changeset_revision before update or delete on lumiere_platform.import_changeset_revision
    for each row execute function lumiere_platform.keep_import_changeset_history();
create trigger keep_changeset_approval before update or delete on lumiere_platform.import_changeset_approval
    for each row execute function lumiere_platform.keep_import_changeset_history();
create trigger keep_changeset_receipt before update or delete on lumiere_platform.import_changeset_receipt
    for each row execute function lumiere_platform.keep_import_changeset_history();
