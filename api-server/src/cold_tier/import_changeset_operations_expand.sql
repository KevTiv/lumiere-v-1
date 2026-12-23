-- Existing verified receipts describe daily sales coverage of posted journal entries.
alter table lumiere_platform.import_changeset_receipt
    add column operation_type text not null default 'journal'
    check (operation_type in ('journal','period_sale','customer_summary','physical_count',
                              'sku','draft_amendment','expense_link'));

-- Historical observations are evidence. They never add orders, payments,
-- stock movements or ledger entries. Each claim needs a verified receipt.
create table lumiere_platform.import_changeset_observation (
    id bigserial primary key,
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    operation_id text not null,
    group_id text not null check (group_id ~ '^[0-9a-f]{64}$'),
    source_key text not null check (source_key ~ '^[0-9a-f]{64}$'),
    batch_id bigint not null,
    item_id bigint not null,
    source_revision integer not null check (source_revision > 0),
    adapter text not null check (adapter in ('period_sale','customer_summary','physical_count')),
    start_day date not null,
    end_exclusive date not null check (end_exclusive > start_day),
    facts jsonb not null check (jsonb_typeof(facts) = 'object'),
    native_record_id bigint,
    check (adapter <> 'physical_count' or end_exclusive = start_day + 1),
    check (adapter <> 'period_sale' or end_exclusive > start_day + 1),
    unique (organization_id, company_id, operation_id),
    unique (organization_id, company_id, source_key),
    unique (organization_id, company_id, item_id),
    unique (organization_id, company_id, native_record_id),
    foreign key (organization_id, company_id, operation_id)
        references lumiere_platform.import_changeset_receipt (organization_id, company_id, operation_id)
        deferrable initially deferred,
    foreign key (organization_id, company_id, batch_id)
        references lumiere_platform.import_review_batch (organization_id, company_id, id),
    foreign key (organization_id, company_id, item_id)
        references lumiere_platform.import_review_item (organization_id, company_id, id),
    foreign key (organization_id, company_id, native_record_id)
        references lumiere_platform.module_backfill_record (organization_id, company_id, id)
);
create index import_changeset_observation_days on lumiere_platform.import_changeset_observation
    (organization_id, company_id, start_day, end_exclusive);
create trigger keep_changeset_observation before update or delete on lumiere_platform.import_changeset_observation
    for each row execute function lumiere_platform.keep_import_changeset_history();

-- Finance receipts refer to verified accounting records, never to a proposed posting.
create table lumiere_platform.import_changeset_finance (
    organization_id numeric(20,0) not null,
    company_id numeric(20,0) not null,
    operation_id text not null,
    group_id text not null check (group_id ~ '^[0-9a-f]{64}$'),
    kind text not null check (kind in ('draft_amendment','expense_link')),
    journal_entry_id numeric(20,0) not null check (journal_entry_id > 0),
    source_key text not null check (source_key ~ '^[0-9a-f]{64}$'),
    alternate_key text check (alternate_key ~ '^[0-9a-f]{64}$'),
    external_reference text,
    evidence jsonb not null check (jsonb_typeof(evidence)='object'),
    readback jsonb not null check (jsonb_typeof(readback)='object'),
    primary key (organization_id,company_id,operation_id),
    unique (organization_id,company_id,journal_entry_id),
    unique (organization_id,company_id,source_key),
    foreign key (organization_id,company_id,operation_id)
      references lumiere_platform.import_changeset_receipt (organization_id,company_id,operation_id)
);
create unique index changeset_expense_reference on lumiere_platform.import_changeset_finance
    (organization_id,company_id,external_reference) where external_reference is not null;
create trigger keep_changeset_finance before update or delete on lumiere_platform.import_changeset_finance
    for each row execute function lumiere_platform.keep_import_changeset_history();

-- Both routes acquire the same company lock before checking claims. A legacy
-- verified link also reserves this expense against the journal creation route.
create function lumiere_platform.guard_linked_expense() returns trigger language plpgsql as $$
begin
    if new.effect_kind='historical_expense_journals' and new.released_at is null then
        perform pg_advisory_xact_lock(hashtextextended(
            'lumiere-import-expense-claims/v1:' || new.organization_id::text || ':' || new.company_id::text,0));
        if exists (select 1 from lumiere_platform.import_changeset_finance f
            where f.organization_id=new.organization_id and f.company_id=new.company_id and f.kind='expense_link'
              and (new.source_key in (f.source_key,f.alternate_key)
                or new.external_reference=f.external_reference)) then
            raise exception 'An existing accounting entry already covers this expense' using errcode='23505';
        end if;
    end if;
    return new;
end;
$$;
create trigger guard_linked_expense before insert on lumiere_platform.import_workflow_source_claim
    for each row execute function lumiere_platform.guard_linked_expense();
