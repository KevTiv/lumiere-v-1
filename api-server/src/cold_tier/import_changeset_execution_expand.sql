-- Task events are the optimistic review head and request replay log. No mutable cursor.
create table lumiere_platform.import_changeset_event (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    actor_identity text not null,
    request_id text not null,
    version integer not null check (version > 0),
    request_key text not null check (request_key ~ '^[0-9a-f]{32}$'),
    payload_sha256 text not null check (payload_sha256 ~ '^[0-9a-f]{64}$'),
    operator_identity text not null check (length(operator_identity) > 0),
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    created_at timestamptz not null default now(),
    primary key (organization_id, company_id, actor_identity, request_id, version),
    unique (organization_id, company_id, actor_identity, request_id, request_key),
    foreign key (organization_id, company_id, actor_identity, request_id)
        references lumiere_platform.import_task (organization_id, company_id, actor_identity, request_id)
);

-- A verified record contributes to coverage at most once, even across imports.
create table lumiere_platform.import_changeset_detail (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    operation_id text not null,
    group_id text not null check (length(group_id) between 1 and 128),
    journal_id numeric(20,0) not null check (journal_id > 0),
    record_id bigint not null,
    batch_id bigint not null,
    item_id bigint not null,
    source_revision integer not null check (source_revision > 0),
    product_id numeric(20,0) not null check (product_id > 0),
    primary key (organization_id, company_id, operation_id, record_id),
    unique (organization_id, company_id, record_id),
    unique (organization_id, company_id, item_id),
    foreign key (organization_id, company_id, operation_id)
        references lumiere_platform.import_changeset_receipt (organization_id, company_id, operation_id),
    foreign key (organization_id, company_id, record_id)
        references lumiere_platform.module_backfill_record (organization_id, company_id, id),
    foreign key (organization_id, company_id, batch_id)
        references lumiere_platform.import_review_batch (organization_id, company_id, id),
    foreign key (organization_id, company_id, item_id)
        references lumiere_platform.import_review_item (organization_id, company_id, id)
);
create index import_changeset_journal on lumiere_platform.import_changeset_detail
    (organization_id, company_id, journal_id);

create trigger keep_changeset_event before update or delete on lumiere_platform.import_changeset_event
    for each row execute function lumiere_platform.keep_import_changeset_history();
create trigger keep_changeset_detail before update or delete on lumiere_platform.import_changeset_detail
    for each row execute function lumiere_platform.keep_import_changeset_history();
