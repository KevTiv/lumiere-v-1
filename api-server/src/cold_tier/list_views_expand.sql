-- A cleared default keeps its revision so an old device cannot recreate it.
create table lumiere_platform.list_view_preferences (
    organization_id numeric(20,0) not null check (organization_id > 0),
    company_id numeric(20,0) not null check (company_id > 0),
    module_id text not null check (module_id ~ '^[a-z0-9-]{1,64}$'),
    list_id text not null check (list_id ~ '^[a-zA-Z0-9_.:-]{1,160}$'),
    audience text not null check (audience ~ '^(company|role:[1-9][0-9]{0,19}|user:[a-f0-9]{64})$'),
    revision bigint not null check (revision > 0),
    views jsonb not null check (jsonb_typeof(views) = 'array'
        and jsonb_array_length(views) <= case when audience like 'user:%' then 20 else 1 end),
    updated_by text not null check (updated_by ~ '^[a-f0-9]{64}$'),
    updated_at timestamptz not null default now(),
    primary key (organization_id, company_id, module_id, list_id, audience)
);
