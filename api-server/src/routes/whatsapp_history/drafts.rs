use super::{conflict, denied, model::Module, store, ApiError, Scope};
use crate::{
    trusted_context::TrustedOperationContext,
    work_store::{connection, db_error},
};
use serde_json::{json, Value};
use tokio_postgres::{Client, Transaction};

pub(in crate::routes) async fn approved_pos(
    ctx: &TrustedOperationContext,
    company: u64,
    id: i64,
) -> Result<Value, ApiError> {
    let s = Scope::from_context(ctx, company)?;
    let db = connection().await?;
    let item = store::item(&db, &s, id).await?;
    if !store::cleared(&item)
        || item["proposal"]["module"] != "pos"
        || !matches!(item["status"].as_str(), Some("approved" | "applied"))
    {
        return Err(denied());
    }
    Ok(item)
}

// This call and the register report share a transaction. No source body or
// contact name is copied into financial records.
pub(in crate::routes) async fn record_pos(
    tx: &Transaction<'_>,
    org: u64,
    company: u64,
    id: i64,
    actor: &str,
    session: u64,
    revision: i32,
) -> Result<(), ApiError> {
    let scope = Scope {
        organization_id: org.to_string(),
        company_id: company.to_string(),
        actor_id: actor.to_owned(),
        can_approve: false,
        can_import: false,
    };
    finish(tx, &scope, id, revision, Module::Pos, &session.to_string()).await
}

pub(super) async fn reserve(
    db: &Client,
    s: &Scope,
    id: i64,
    revision: i32,
    module: Module,
    renew: bool,
) -> Result<(), ApiError> {
    if matches!(module, Module::Other | Module::Pos) {
        return Err(denied());
    }
    let sql = "UPDATE work.whatsapp_history
        SET reserved_by=$3,reserved_until=clock_timestamp()+interval '20 minutes'
        WHERE organization_id=$1 AND company_id=$2 AND id=$4 AND revision=$5
        AND status='approved' AND proposal->'module'=$6::jsonb
        AND (file_data IS NULL OR work.receipt_scan(whatsapp_history)='clean')
        AND (CASE WHEN $7 THEN reserved_by=$3 AND reserved_until>clock_timestamp()
                  ELSE reserved_until IS NULL OR reserved_until<=clock_timestamp() END)";
    let n = db
        .execute(
            sql,
            &[
                &s.organization_id,
                &s.company_id,
                &s.actor_id,
                &id,
                &revision,
                &json!(module),
                &renew,
            ],
        )
        .await
        .map_err(db_error)?;
    if n != 1 {
        return Err(conflict());
    }
    Ok(())
}

pub(super) async fn finish(
    tx: &Transaction<'_>,
    s: &Scope,
    id: i64,
    revision: i32,
    module: Module,
    record: &str,
) -> Result<(), ApiError> {
    let sql = "WITH changed AS (
        UPDATE work.whatsapp_history SET status='applied',revision=revision+1,applied_id=$7,
            reason='Linked ERP record '||$7,reserved_by=NULL,reserved_until=NULL
        WHERE organization_id=$1 AND company_id=$2 AND id=$4 AND revision=$5
            AND status='approved' AND proposal->'module'=$6::jsonb
            AND ($8 OR (reserved_by=$3 AND reserved_until>clock_timestamp()))
        RETURNING id,revision,proposal,reason)
        INSERT INTO work.whatsapp_history_log(item_id,revision,actor_id,action,proposal,reason)
        SELECT id,revision,$3,'apply',proposal,reason FROM changed";
    let args: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[
        &s.organization_id,
        &s.company_id,
        &s.actor_id,
        &id,
        &revision,
        &json!(module),
        &record,
        &(module == Module::Pos),
    ];
    let changed = tx.execute(sql, args).await.map_err(db_error)?;
    if changed == 0 {
        let linked = tx
            .query_opt(
                "SELECT applied_id FROM work.whatsapp_history
            WHERE organization_id=$1 AND company_id=$2 AND id=$3 AND status='applied'
            AND proposal->'module'=$4::jsonb AND applied_id=$5",
                &[
                    &s.organization_id,
                    &s.company_id,
                    &id,
                    &json!(module),
                    &record,
                ],
            )
            .await
            .map_err(db_error)?;
        if linked.is_none() {
            return Err(conflict());
        }
    }
    Ok(())
}
