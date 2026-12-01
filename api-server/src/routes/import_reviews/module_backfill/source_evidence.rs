//! Optional source navigation for the exact saved observation and review revision.

use super::{scope, Module};
use crate::{
    document_blobs::{authorized_spreadsheet_version_company, read_authorized_spreadsheet},
    error::ApiError,
    session::{load_field_access_context, ApiSession},
    state::AppState,
    trusted_context::TrustedOperationContext,
};
use deadpool_postgres::{GenericClient, Pool};
use serde::Serialize;
use serde_json::Value;
use tokio_postgres::Row;

use super::super::{tasks::handoff, StorageScope};

const PREFIX: &str = "managed-document-v1:";

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Enrichment {
    source_evidence: Option<DocumentEvidence>,
    source_task_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentEvidence {
    document_id: String,
    version_id: String,
    document_company_id: Option<String>,
    source_row: i64,
    source_worksheet: Option<String>,
}

async fn original_task(
    client: &impl GenericClient,
    viewer: StorageScope<'_>,
    module: Module,
    record_id: i64,
) -> Result<Option<Row>, ApiError> {
    let mut candidates = client.query(
        "SELECT task.request_id, task.actor_identity, task.conversation_key, task.preparation_json,
                file.file_name, file.source_sha256, record.source_row,
                nullif(record.source_worksheet, '') AS source_worksheet,
                (file.ordinal=0 AND NOT EXISTS (
                    SELECT 1 FROM lumiere_platform.import_task_source sibling
                    WHERE sibling.organization_id=task.organization_id AND sibling.company_id=task.company_id
                      AND sibling.actor_identity=task.actor_identity AND sibling.request_id=task.request_id
                      AND sibling.ordinal<>0
                )) AS only_file
         FROM lumiere_platform.module_backfill_record record
         JOIN lumiere_platform.import_review_item item
           ON (item.organization_id,item.company_id,item.batch_id,item.id)
            = (record.organization_id,record.company_id,record.batch_id,record.item_id)
         JOIN lumiere_platform.import_review_decision decision
           ON (decision.organization_id,decision.company_id,decision.item_id,decision.revision)
            = (record.organization_id,record.company_id,record.item_id,record.source_revision)
         JOIN lumiere_platform.import_task_review link
           ON (link.organization_id,link.company_id,link.batch_id)
            = (record.organization_id,record.company_id,record.batch_id)
         JOIN lumiere_platform.import_task task
           ON (task.organization_id,task.company_id,task.actor_identity,task.request_id)
            = (link.organization_id,link.company_id,link.actor_identity,link.request_id)
         JOIN lumiere_platform.import_task_source file
           ON (file.organization_id,file.company_id,file.actor_identity,file.request_id)
            = (task.organization_id,task.company_id,task.actor_identity,task.request_id)
         WHERE record.organization_id=$1::text::numeric AND record.company_id=$2::text::numeric
           AND record.module=$3 AND record.facts->>'kind'=$4 AND record.id=$5
           AND decision.state='confirmed' AND NOT link.from_inspection AND task.approved_mode='prepare_import'
           AND task.created_at<=record.created_at
           AND item.source_json #>> '{source,file}'=record.source_file
           AND item.source_json #>> '{source,sha256}'=record.source_sha256
           AND item.source_json #>> '{source,row}'=record.source_row::text
           AND coalesce(item.source_json #>> '{source,sheet}', '')=record.source_worksheet
           AND file.file_name=record.source_file AND file.source_sha256=record.source_sha256
         LIMIT 2",
        &[
            &viewer.organization.to_string(),
            &viewer.company.to_string(),
            &module.storage_name(),
            &module.record_kind(),
            &record_id,
        ],
    ).await.map_err(ApiError::internal)?;
    Ok((candidates.len() == 1).then(|| candidates.swap_remove(0)))
}

fn positive_id(value: &str) -> Option<u64> {
    value
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0 && id.to_string() == value)
}

fn managed_version(
    conversation: &str,
    preparation: Option<&Value>,
    file_name: &str,
    checksum: &str,
) -> Option<(u64, u64)> {
    let from_conversation = match conversation.strip_prefix(PREFIX) {
        Some(identity) => {
            let (document, version) = identity.split_once(':')?;
            Some((positive_id(document)?, positive_id(version)?))
        }
        None => None,
    };
    let mut selections = preparation
        .and_then(|value| value["files"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|file| {
            file.get("managedSelection")
                .map(|selection| (file, selection))
        });
    let from_rule = match selections.next() {
        Some((file, selection)) => {
            if selections.next().is_some()
                || file["fileName"].as_str() != Some(file_name)
                || file["sourceSha256"].as_str() != Some(checksum)
            {
                return None;
            }
            Some((
                positive_id(selection["documentId"].as_str()?)?,
                positive_id(selection["versionId"].as_str()?)?,
            ))
        }
        None => None,
    };
    match (from_conversation, from_rule) {
        (Some(conversation), Some(rule)) if conversation != rule => None,
        (conversation, rule) => conversation.or(rule),
    }
}

async fn readable_document(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    candidate: &Row,
) -> Option<DocumentEvidence> {
    if !candidate.get::<_, bool>("only_file") {
        return None;
    }
    let checksum: &str = candidate.get("source_sha256");
    let (document_id, version_id) = managed_version(
        candidate.get("conversation_key"),
        candidate
            .get::<_, Option<Value>>("preparation_json")
            .as_ref(),
        candidate.get("file_name"),
        checksum,
    )?;
    let source_row: i64 = candidate.get("source_row");
    let row_index = usize::try_from(source_row).ok().filter(|row| *row > 0)?;
    let source_worksheet: Option<String> = candidate.get("source_worksheet");
    let (_, workbook) = read_authorized_spreadsheet(
        state,
        session,
        Some(company_id),
        document_id,
        Some(version_id),
        Some(checksum),
    )
    .await
    .ok()?;
    let sheet = workbook
        .sheet_named(source_worksheet.as_deref().unwrap_or("CSV"))
        .ok()?;
    if row_index > sheet.row_count() {
        return None;
    }
    let document_company = authorized_spreadsheet_version_company(
        state,
        session,
        company_id,
        document_id,
        version_id,
        checksum,
    )
    .await
    .ok()?;
    Some(DocumentEvidence {
        document_id: document_id.to_string(),
        version_id: version_id.to_string(),
        document_company_id: document_company.map(|id| id.to_string()),
        source_row,
        source_worksheet,
    })
}

async fn current_session(
    state: &AppState,
    session: &ApiSession,
    viewer: StorageScope<'_>,
) -> Result<ApiSession, ApiError> {
    let access = load_field_access_context(&state.stdb, viewer.actor, viewer.organization)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::Forbidden("Saved source access changed".into()))?;
    Ok(ApiSession {
        stdb_token: session.stdb_token.clone(),
        identity_hex: session.identity_hex.clone(),
        organization_id: session.organization_id,
        field_access: Some(access),
    })
}

pub(super) async fn read(
    state: &AppState,
    session: &ApiSession,
    context: &TrustedOperationContext,
    pool: &Pool,
    company: u64,
    module: Module,
    record_id: i64,
) -> Result<Enrichment, ApiError> {
    let viewer = StorageScope {
        organization: context.organization_id(),
        company,
        actor: context.actor_identity(),
    };
    let client = pool.get().await.map_err(ApiError::internal)?;
    let candidate = original_task(&client, viewer, module, record_id).await?;
    drop(client);
    let Some(candidate) = candidate else {
        return Ok(Enrichment::default());
    };
    let session = current_session(state, session, viewer).await?;
    let active = scope(state, &session, company).await?;
    let source_evidence = readable_document(state, &session, company, &candidate).await;

    // The task route can legitimately permit a handed-off saved copy even
    // when the original document stays private. Authorize the two separately.
    let request: &str = candidate.get("request_id");
    let creator: &str = candidate.get("actor_identity");
    let source_task_id = handoff::read_for(pool, &active, viewer, request)
        .await
        .ok()
        .filter(|(authorized_creator, _)| authorized_creator == creator)
        .map(|_| request.to_string());

    let refreshed = current_session(state, &session, viewer).await?;
    let latest = scope(state, &refreshed, company).await?;
    active.require_current_placement(&state.organization_placements)?;
    if serde_json::to_value(active.field_access()).map_err(ApiError::internal)?
        != serde_json::to_value(latest.field_access()).map_err(ApiError::internal)?
    {
        return Ok(Enrichment::default());
    }
    Ok(Enrichment {
        source_evidence,
        source_task_id,
    })
}

#[cfg(test)]
pub(in crate::routes::import_reviews) async fn exercise_original_task(
    pool: &Pool,
) -> anyhow::Result<()> {
    use anyhow::ensure;
    use serde_json::json;

    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    tx.batch_execute(include_str!(
        "../../../cold_tier/import_workflow_expand.sql"
    ))
    .await?;
    let viewer = StorageScope {
        organization: 8004,
        company: 9004,
        actor: "warehouse-source-reviewer",
    };
    let source = serde_json::from_value::<super::ReviewItem>(json!({
        "key":"row-1168", "label":"Warehouse observation", "issue":"Review", "fields":[],
        "proposed":{}, "source":{
            "file":"count.xlsx", "sheet":"Warehouse 1", "row":1168,
            "sha256":"a".repeat(64), "rowBasis":"import_row"
        }
    }))?;
    let batch: i64 = tx.query_one(
        "INSERT INTO lumiere_platform.import_review_batch
           (organization_id, company_id, title, target_entity, source_file, source_sha256, created_by)
         VALUES (8004, 9004, 'Warehouse', 'source_observation', 'count.xlsx', repeat('a',64), $1)
         RETURNING id",
        &[&viewer.actor],
    ).await?.get(0);
    let item: i64 = tx.query_one(
        "INSERT INTO lumiere_platform.import_review_item
           (organization_id, company_id, batch_id, source_key, source_json, proposed_json, state, revision)
         VALUES (8004, 9004, $1, $2, $3, '{}', 'excluded', 3)
         RETURNING id",
        &[&batch, &source.key, &serde_json::to_value(&source)?],
    ).await?.get(0);
    tx.execute(
        "INSERT INTO lumiere_platform.import_review_decision
           (organization_id, company_id, item_id, revision, request_key, proposed_json, state, reason, actor_identity)
         VALUES (8004, 9004, $1, 2, 'warehouse-confirmed', '{}', 'confirmed', 'reviewed', $2),
                (8004, 9004, $1, 3, 'warehouse-later-excluded', '{}', 'excluded', 'later decision', $2)",
        &[&item, &viewer.actor],
    ).await?;
    let first_task = "a".repeat(32);
    let second_task = "b".repeat(32);
    for (task, conversation) in [
        (&first_task, "managed-document-v1:60:7"),
        (&second_task, "managed-document-v1:61:8"),
    ] {
        tx.execute(
            "INSERT INTO lumiere_platform.import_task
                (organization_id, company_id, actor_identity, request_id, conversation_key, request_sha256,
                 state, approved_mode, decision_request)
             VALUES (8004, 9004, $1, $2, $3, repeat('c',64), 'needs_review', 'prepare_import', '{}')",
            &[&viewer.actor, &task, &conversation],
        ).await?;
        tx.execute(
            "INSERT INTO lumiere_platform.import_task_review
                (organization_id, company_id, actor_identity, request_id, batch_id)
             VALUES (8004, 9004, $1, $2, $3)",
            &[&viewer.actor, &task, &batch],
        )
        .await?;
    }
    let record_id: i64 = tx
        .query_one(
            "INSERT INTO lumiere_platform.module_backfill_record
            (organization_id, company_id, module, batch_id, item_id, source_revision, source_sha256,
             source_row, source_file, source_worksheet, period_start, period_end, facts, created_by)
         VALUES (8004, 9004, 'warehouse', $1, $2, 2, repeat('a',64), 1168, 'count.xlsx',
                 'Warehouse 1', '2022-09-25', '2022-09-25', '{\"kind\":\"warehouse\"}', $3)
         RETURNING id",
            &[&batch, &item, &viewer.actor],
        )
        .await?
        .get(0);
    let find = || original_task(&tx, viewer, Module::Warehouse, record_id);
    tx.execute(
        "INSERT INTO lumiere_platform.import_task_source
           (organization_id, company_id, actor_identity, request_id, ordinal, file_name, source_sha256, original_bytes)
         VALUES (8004, 9004, $1, $2, 0, 'count.xlsx', repeat('b',64), 'different'::bytea)",
        &[&viewer.actor, &second_task],
    ).await?;
    ensure!(
        find().await?.is_none(),
        "a filename alone cannot identify source bytes"
    );
    tx.execute(
        "INSERT INTO lumiere_platform.import_task_source
           (organization_id, company_id, actor_identity, request_id, ordinal, file_name, source_sha256, original_bytes)
         VALUES (8004, 9004, $1, $2, 0, 'count.xlsx', repeat('a',64), 'original'::bytea)",
        &[&viewer.actor, &first_task],
    ).await?;
    let exact = find()
        .await?
        .ok_or_else(|| anyhow::anyhow!("source candidate missing"))?;
    ensure!(exact.get::<_, String>("request_id") == first_task);
    ensure!(exact.get::<_, i64>("source_row") == 1168);
    ensure!(
        exact
            .get::<_, Option<String>>("source_worksheet")
            .as_deref()
            == Some("Warehouse 1")
    );
    ensure!(exact.get::<_, bool>("only_file"));
    ensure!(original_task(&tx, viewer, Module::Sales, record_id)
        .await?
        .is_none());
    ensure!(original_task(
        &tx,
        StorageScope {
            company: 9005,
            ..viewer
        },
        Module::Warehouse,
        record_id
    )
    .await?
    .is_none());

    tx.execute(
        "UPDATE lumiere_platform.module_backfill_record SET source_revision=3 WHERE id=$1",
        &[&record_id],
    )
    .await?;
    ensure!(
        find().await?.is_none(),
        "an excluded revision cannot expose a source"
    );
    tx.execute(
        "UPDATE lumiere_platform.module_backfill_record SET source_revision=2, source_row=1169 WHERE id=$1",
        &[&record_id],
    ).await?;
    ensure!(
        find().await?.is_none(),
        "the original row coordinate must match"
    );
    let other_item: i64 = tx.query_one(
        "WITH other_batch AS (
             INSERT INTO lumiere_platform.import_review_batch
               (organization_id, company_id, title, target_entity, source_file, source_sha256, created_by)
             VALUES (8004, 9004, 'Other review', 'source_observation', 'count.xlsx', repeat('d',64), $1)
             RETURNING id
         ), other_item AS (
             INSERT INTO lumiere_platform.import_review_item
               (organization_id, company_id, batch_id, source_key, source_json, proposed_json, state, revision)
             SELECT 8004, 9004, id, $2, $3, '{}', 'confirmed', 2 FROM other_batch
             RETURNING id
         )
         INSERT INTO lumiere_platform.import_review_decision
           (organization_id, company_id, item_id, revision, request_key, proposed_json, state, reason, actor_identity)
         SELECT 8004, 9004, id, 2, 'warehouse-other-confirmed', '{}', 'confirmed', 'reviewed', $1
         FROM other_item RETURNING item_id",
        &[&viewer.actor, &source.key, &serde_json::to_value(&source)?],
    ).await?.get(0);
    tx.execute(
        "UPDATE lumiere_platform.module_backfill_record SET item_id=$2, source_row=1168 WHERE id=$1",
        &[&record_id, &other_item],
    ).await?;
    ensure!(
        find().await?.is_none(),
        "an identical review item in another batch cannot establish origin"
    );
    tx.execute(
        "UPDATE lumiere_platform.module_backfill_record SET item_id=$2 WHERE id=$1",
        &[&record_id, &item],
    )
    .await?;
    tx.execute(
        "INSERT INTO lumiere_platform.import_task_source
           (organization_id, company_id, actor_identity, request_id, ordinal, file_name, source_sha256, original_bytes)
         VALUES (8004, 9004, $1, $2, 1, 'count.xlsx', repeat('a',64), 'original'::bytea)",
        &[&viewer.actor, &second_task],
    ).await?;
    ensure!(
        find().await?.is_none(),
        "two matching tasks must fail closed"
    );
    tx.rollback().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolves_only_exact_nonconflicting_managed_source_identity() {
        let checksum = "ab".repeat(32);
        let rule = json!({
            "files": [{
                "fileName": "source.xlsx",
                "sourceSha256": checksum,
                "managedSelection": {"documentId": "60", "versionId": "7"}
            }]
        });
        let select = |conversation: &str, preparation, name| {
            managed_version(conversation, preparation, name, &checksum)
        };
        assert_eq!(
            select("prior-chat", Some(&rule), "source.xlsx"),
            Some((60, 7))
        );
        assert_eq!(
            select("managed-document-v1:60:7", None, "source.xlsx"),
            Some((60, 7))
        );
        assert_eq!(
            select("managed-document-v1:60:8", Some(&rule), "source.xlsx"),
            None
        );
        assert_eq!(
            select("managed-document-v1:060:7", None, "source.xlsx"),
            None
        );
        assert_eq!(select("prior-chat", Some(&rule), "other.xlsx"), None);
        assert_eq!(select("prior-chat", None, "source.xlsx"), None);
    }
}
