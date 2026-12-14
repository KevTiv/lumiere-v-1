-- Company-approved Shop Sales wording. Each bounded snapshot can be replayed
-- with the exact source task, independent of later publications or revocation.
create table lumiere_platform.import_product_vocabulary (
    organization_id numeric(20,0) not null check (organization_id > 0),
    company_id numeric(20,0) not null check (company_id > 0),
    revision integer not null check (revision > 0),
    actor_identity text not null,
    request_id text not null check (request_id ~ '^[0-9a-f]{32}$'),
    request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
    term text not null check (octet_length(term) between 1 and 160),
    product_id numeric(20,0) check (product_id > 0),
    reason text not null check (octet_length(reason) between 3 and 500),
    entries jsonb not null check (jsonb_typeof(entries) = 'array' and jsonb_array_length(entries) <= 100),
    created_at timestamptz not null default now(),
    primary key (organization_id, company_id, revision),
    unique (organization_id, company_id, actor_identity, request_id)
);

alter table lumiere_platform.import_task
    add column product_vocabulary_revision integer,
    add foreign key (organization_id, company_id, product_vocabulary_revision)
        references lumiere_platform.import_product_vocabulary (organization_id, company_id, revision);

create function lumiere_platform.keep_import_product_vocabulary() returns trigger language plpgsql as $$
begin
    raise exception 'product vocabulary snapshots and task bindings are immutable';
end;
$$;

create trigger keep_import_product_vocabulary
    before update or delete on lumiere_platform.import_product_vocabulary
    for each row execute function lumiere_platform.keep_import_product_vocabulary();

create trigger keep_import_task_product_vocabulary
    before update of product_vocabulary_revision on lumiere_platform.import_task
    for each row when (new.product_vocabulary_revision is distinct from old.product_vocabulary_revision)
    execute function lumiere_platform.keep_import_product_vocabulary();
