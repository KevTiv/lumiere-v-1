-- A profile grants review of one section on a single saved preparation.
-- Never create an import_task_handoff (which can authorize whole-task reads).
create table lumiere_platform.import_source_profile_revision (
    organization_id numeric(20,0) not null check (organization_id > 0),
    company_id numeric(20,0) not null check (company_id > 0),
    profile_id text not null check (profile_id ~ '^[0-9a-f]{32}$'),
    revision integer not null check (revision > 0),
    publisher_identity text not null,
    recipe_key text,
    recipe_version integer,
    recipient_identity text,
    grant_json jsonb,
    created_at timestamptz not null default now(),
    primary key (organization_id, company_id, profile_id, revision),
    foreign key (organization_id, company_id, publisher_identity, recipe_key, recipe_version)
        references lumiere_platform.import_recipe_version
            (organization_id, company_id, actor_identity, recipe_key, version),
    -- A revocation appends a tombstone without copying the previous grant.
    check ((recipe_key is null and recipe_version is null
            and recipient_identity is null and grant_json is null)
        or (recipe_key is not null and recipe_version is not null
            and recipient_identity is not null and recipient_identity ~ '^[0-9a-f]{64}$'
            and grant_json is not null and jsonb_typeof(grant_json) = 'object'))
);

create function lumiere_platform.reject_import_source_profile_mutation()
returns trigger language plpgsql as $$
begin
    raise exception 'source profile revisions are immutable';
end;
$$;

create trigger import_source_profile_immutable
before update or delete on lumiere_platform.import_source_profile_revision
for each row execute function lumiere_platform.reject_import_source_profile_mutation();
