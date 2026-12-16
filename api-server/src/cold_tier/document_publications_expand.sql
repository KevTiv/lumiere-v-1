-- A grant is limited to one company, author, immutable revision and digest.
-- No copies of the document, object URL, or draft metadata live here.
create table lumiere_platform.document_publication (
    organization_id numeric(20,0) not null check (organization_id > 0),
    company_id numeric(20,0) not null check (company_id > 0),
    document_id numeric(20,0) not null check (document_id > 0),
    version_id numeric(20,0) not null check (version_id > 0),
    checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
    author text not null check (author ~ '^[0-9a-f]{64}$'),
    reason text not null check (length(btrim(reason)) between 1 and 500),
    submitted_at timestamptz not null default now(),
    decision text check (decision in ('published','declined')),
    reviewer text check (reviewer ~ '^[0-9a-f]{64}$' and reviewer <> author),
    decided_at timestamptz,
    withdrawn_by text check (withdrawn_by ~ '^[0-9a-f]{64}$'),
    withdrawn_at timestamptz,
    primary key (organization_id, company_id, document_id, version_id),
    check ((reviewer is null) = (decision is null) and (decided_at is null) = (decision is null)),
    check ((withdrawn_by is null) = (withdrawn_at is null))
);
create index document_publication_list on lumiere_platform.document_publication
    (organization_id, company_id, submitted_at desc, version_id desc);
