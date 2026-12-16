//! An approval is a temporary read of the owner's exact submitted versions.
//! A payment ID, current file link or unrelated publication cannot authorize it.
use super::*;
use crate::{
    auth_password::identity_cell_to_hex,
    query_exec::execute_authorized_resource_record,
    wire_format::{lower_hex, positive_decimal_id, sha256_hex},
    workflow_reads::{read_work_board, WorkBoardRequest, WorkTaskReadbackRequest},
};

const RESOURCE: &str = "workflow-human-tasks";
const BOARD: Option<&str> = Some("accounting");

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Review {
    organization_id: u64,
    company_id: u64,
    task_id: u64,
    revision: u64,
    acting_for: Option<String>,
    version_id: Option<u64>,
}

fn inaccessible() -> ApiError {
    ApiError::NotFound("Payment review is no longer available".into())
}

fn actor_permitted(row: &Value, acting_for: Option<&str>) -> bool {
    let principal = match acting_for {
        None => row,
        Some(identity) if lower_hex(identity, 64) => {
            let Some(option) = row["actingForOptions"].as_array().and_then(|options| {
                options
                    .iter()
                    .find(|option| option["identityHex"] == identity)
            }) else {
                return false;
            };
            option
        }
        Some(_) => return false,
    };
    principal["workActions"].as_array().is_some_and(|actions| {
        actions
            .iter()
            .any(|action| action == "approve" || action == "reject")
    })
}

struct Pin {
    doc: u64,
    version: u64,
    checksum: String,
}

fn pins(
    event: &Value,
    author: &str,
    payment: u64,
    updated_at: i64,
    hash: &str,
    live: &BTreeSet<u64>,
) -> Option<Vec<Pin>> {
    if identity_cell_to_hex(&event["actorIdentity"])?.as_str() != author {
        return None;
    }
    let changes: Vec<Value> = serde_json::from_str(event["changesJson"].as_str()?).ok()?;
    let mut fields = BTreeMap::new();
    for change in &changes {
        if change.get("before") != Some(&Value::Null)
            || fields
                .insert(change["field"].as_str()?, change["after"].as_str()?)
                .is_some()
        {
            return None;
        }
    }
    if positive_decimal_id(fields.get("payment_id")?)? != payment
        || fields.get("payment_updated_at")?.parse::<i64>().ok()? != updated_at
        || *fields.get("subject_revision")? != hash
    {
        return None;
    }
    let raw: Vec<Value> = serde_json::from_str(fields.get("file_versions")?).ok()?;
    let mut remaining = live.clone();
    let mut versions = BTreeSet::new();
    let mut result = Vec::new();
    for item in raw {
        let doc = positive_decimal_id(item["documentId"].as_str()?)?;
        let version = positive_decimal_id(item["versionId"].as_str()?)?;
        let checksum = item["checksum"].as_str()?;
        if !remaining.remove(&doc) || !versions.insert(version) || !sha256_hex(checksum) {
            return None;
        }
        result.push(Pin {
            doc,
            version,
            checksum: checksum.into(),
        });
    }
    remaining.is_empty().then_some(result)
}

struct Evidence {
    files: Vec<Revision>,
    summary: Value,
}

async fn authorized(
    state: &AppState,
    session: &ApiSession,
    q: &Review,
) -> Result<Evidence, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let org = ctx.organization_id();
    let company = q.company_id;
    if q.organization_id != org
        || !has_resource_field_read_permission(
            Some(ctx.field_access()),
            "payment-transactions",
            "evidence_document_ids",
        )
    {
        return Err(inaccessible());
    }
    // Reuse the exact company/actor/SoD/claim/quorum-aware command readback.
    let request = WorkBoardRequest::parse(RESOURCE, Some(company), BOARD, None, None, None, None)?
        .ok_or_else(inaccessible)?
        .with_readback(WorkTaskReadbackRequest::parse(
            RESOURCE,
            BOARD,
            Some(q.task_id),
            None,
            None,
            None,
            None,
        )?)?;
    let board = read_work_board(&state.stdb, &ctx, request).await?;
    let [task] = board.rows.as_slice() else {
        return Err(inaccessible());
    };
    if task["paymentPosting"] != true
        || task["revision"].as_u64() != Some(q.revision)
        || !actor_permitted(task, q.acting_for.as_deref())
    {
        return Err(inaccessible());
    }
    let author = identity_cell_to_hex(&task["requestedBy"]).ok_or_else(inaccessible)?;
    let hash = task["subjectRevisionHash"]
        .as_str()
        .ok_or_else(inaccessible)?;
    let payment = task["subjectId"].as_u64().ok_or_else(inaccessible)?;
    let row = execute_authorized_resource_record(
        ctx.client(),
        "payment-transactions",
        org,
        company,
        payment,
        Some(ctx.field_access()),
    )
    .await?
    .ok_or_else(inaccessible)?;
    let ids = row["evidenceDocumentIds"]
        .as_array()
        .filter(|v| v.len() <= 10)
        .ok_or_else(inaccessible)?;
    let live = ids
        .iter()
        .map(Value::as_u64)
        .collect::<Option<BTreeSet<_>>>()
        .ok_or_else(inaccessible)?;
    if live.len() != ids.len() {
        return Err(inaccessible());
    }
    let events = state.stdb.query_sql(&format!(
        "SELECT actor_identity, changes_json FROM business_change WHERE organization_id = {org} AND company_id = {company} AND resource = 'workflow_human_task' AND record_id = {} AND operation = 'submit_payment_evidence' LIMIT 2", q.task_id
    )).await.map_err(ApiError::internal)?;
    let summary = json!({
        "paymentId": payment.to_string(), "revisionHash":hash,
        "reference":row["externalReference"], "settlement":row["settlementAmount"],
        "currencyId":row["currencyId"].as_u64().map(|id| id.to_string()),
        "partnerId": row["partnerId"].as_u64().map(|id| id.to_string()),
    });
    let files = if live.is_empty() && events.is_empty() {
        Vec::new()
    } else {
        let [event] = events.as_slice() else {
            return Err(inaccessible());
        };
        let submitted = pins(
            event,
            &author,
            payment,
            micros(&row["updatedAt"])?,
            hash,
            &live,
        )
        .ok_or_else(inaccessible)?;
        let scope = Scope::checked(state, session, org, company).await?;
        let mut sources = Sources::load_revisions(
            &scope,
            live,
            submitted.iter().map(|p| p.version).collect(),
            None,
        )
        .await?;
        submitted
            .iter()
            .map(|pin| {
                sources
                    .draft(pin.doc, &author)
                    .filter(|v| v.id == pin.version && v.checksum == pin.checksum)
                    .ok_or_else(inaccessible)?;
                sources
                    .versions
                    .remove(&pin.version)
                    .ok_or_else(inaccessible)
            })
            .collect::<Result<Vec<_>, ApiError>>()?
    };
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(Evidence { files, summary })
}

pub(super) async fn read(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<Review>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let evidence = authorized(&state, &session, &q).await?;
    let Some(id) = q.version_id else {
        return Ok((
            [(header::CACHE_CONTROL, "private, no-store")],
            Json(json!({
                "payment": evidence.summary,
                "files": evidence.files.iter().map(revision_json).collect::<Vec<_>>(),
            })),
        )
            .into_response());
    };
    let version = evidence
        .files
        .iter()
        .find(|v| v.id == id)
        .ok_or_else(inaccessible)?;
    let scope = Scope::checked(&state, &session, q.organization_id, q.company_id).await?;
    let bytes = verified_bytes(&state, &scope, version).await?;
    let fresh = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if !creator_matches(Some(&session.identity_hex), &fresh.identity_hex) {
        return Err(inaccessible());
    }
    let current = authorized(&state, &fresh, &q).await?;
    if current.summary != evidence.summary
        || !current.files.iter().any(|v| {
            v.id == id
                && v.document_id == version.document_id
                && v.url == version.url
                && v.checksum == version.checksum
                && v.file_name == version.file_name
        })
    {
        return Err(inaccessible());
    }
    scope
        .ctx
        .require_current_placement(&state.organization_placements)?;
    Ok(file_response(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permissions_come_from_only_the_selected_principal() {
        let delegate = "ab".repeat(32);
        let row = json!({"workActions":["claim"],"actingForOptions":[
            {"identityHex":delegate,"workActions":["approve"]}]});
        assert!(!actor_permitted(&row, None));
        assert!(!actor_permitted(&row, Some(&"cd".repeat(32))));
        assert!(actor_permitted(&row, Some(&delegate)));
        assert!(!actor_permitted(
            &json!({"workActions":["approve"]}),
            Some(&delegate)
        ));
        assert!(!actor_permitted(&json!({"workActions":["resubmit"]}), None));
    }

    #[test]
    fn payment_task_and_file_set_must_match_private_evidence() {
        let author = "ab".repeat(32);
        let file = json!({"documentId":"8","versionId":"11","checksum":"ef".repeat(32)});
        let event = |files: Value| {
            json!({"actorIdentity":author, "changesJson":json!([
            {"field":"subject_revision","before":null,"after":"rev"},
            {"field":"payment_updated_at","before":null,"after":"100"},
            {"field":"payment_id","before":null,"after":"7"},
            {"field":"file_versions","before":null,"after":files.to_string()},
        ]).to_string()})
        };
        let saved = event(json!([file]));
        let live = BTreeSet::from([8]);
        assert_eq!(
            pins(&saved, &author, 7, 100, "rev", &live).unwrap()[0].version,
            11
        );
        assert!(pins(&saved, &author, 7, 101, "rev", &live).is_none());
        assert!(pins(&saved, &author, 6, 100, "rev", &live).is_none());
        assert!(pins(&saved, &author, 7, 100, "new", &live).is_none());
        assert!(pins(&saved, &author, 7, 100, "rev", &BTreeSet::from([9])).is_none());
        assert!(pins(&saved, &"cd".repeat(32), 7, 100, "rev", &live).is_none());
        assert!(pins(&event(json!([file, file])), &author, 7, 100, "rev", &live).is_none());
    }
}
