//! Private views for rule participants. Only project a reviewed source while
//! the exact local version and the proposer's access remain valid.
use super::*;
use lumiere_policy_core::formalities::{Actor, Proof};

#[derive(Deserialize)]
struct Pins {
    proposer: Actor,
    pins: BTreeMap<String, Proof>,
}
async fn current(scope: &Scope, p: &Pins) -> Result<bool, ApiError> {
    let owner = hex::encode(p.proposer);
    if p.pins.is_empty() || !owner_access(scope, &owner).await? {
        return Ok(false);
    }
    let sources = Sources::load_revisions(
        scope,
        p.pins.values().map(|p| p.document_id).collect(),
        p.pins.values().map(|p| p.version_id).collect(),
        None,
    )
    .await?;
    Ok(p.pins.values().all(|pin| {
        pin.scope.organization_id == scope.org()
            && pin.scope.company_id == scope.company
            && sources
                .draft(pin.document_id, &owner)
                .is_some_and(|v| v.id == pin.version_id && v.checksum == hex::encode(pin.sha256))
    }))
}

pub(crate) async fn rules(
    state: &AppState,
    session: &ApiSession,
    company: u64,
) -> Result<Value, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let org = ctx.organization_id();
    let actor = parse_stdb_identity_hex(ctx.actor_identity()).ok_or_else(hidden)?;
    let access = ctx.field_access();
    if !allowed(access)
        || !publication_read_allowed(access)
        || !has_resource_field_read_permission(Some(access), "formalities", "proposal_json")
    {
        return Err(hidden());
    }
    let scope = Scope::checked(state, session, org, company).await?;
    let manage = permission_allowed(access, "formal_occurrence", "admin");
    let sql = format!(
        "SELECT id, pack, revision, stage, reviewer, proposal_hash, proposal_json FROM formal_rule_revision \
         WHERE organization_id = {org} AND company_id = {company}");
    let rows = state
        .stdb
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let mut list = Vec::new();
    let mut ids = std::collections::BTreeSet::new();
    for row in rows {
        let reviewer = identity_cell_to_hex(&row["reviewer"]).ok_or_else(hidden)?;
        if !manage && reviewer != actor {
            continue;
        }
        let raw = row["proposalJson"].as_str().ok_or_else(hidden)?;
        let pins: Pins = serde_json::from_str(raw).map_err(|_| hidden())?;
        if !current(&scope, &pins).await? {
            continue;
        }
        let proposal: Value = serde_json::from_str(raw).map_err(|_| hidden())?;
        ids.insert(row["id"].as_u64().ok_or_else(hidden)?);
        list.push(json!({"pack":row["pack"],"revision":row["revision"],"stage":row["stage"],"reviewer":reviewer,
            "hash":row["proposalHash"],"configuration":proposal["pack"],"bindings":proposal["bindings"],
            "proposer":hex::encode(pins.proposer),"plans":proposal["plans"],"revert":proposal["revert"],"reason":proposal["reason"]}));
    }
    let sql = format!(
        "SELECT rule_key,rule_revision_id,status,next_micros,updated_at,kind,recipient FROM formal_job \
         WHERE organization_id = {org} AND company_id = {company} \
         AND (kind = 'Schedule' OR status = 'DeadLetter' OR status = 'NeedsReview' OR status = 'Escalated')");
    let mut jobs = state
        .stdb
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    jobs.retain_mut(|row| {
        let visible = row["ruleRevisionId"]
            .as_u64()
            .is_some_and(|id| ids.contains(&id));
        let addressed = identity_cell_to_hex(&row["recipient"]).as_ref() == Some(&actor)
            && matches!(row["status"].as_str(), Some("DeadLetter" | "Escalated"));
        let quarantined = manage && row["status"] == "Quarantined";
        if !visible && !addressed && !quarantined {
            return false;
        }
        // A backup receives an escalation without gaining access to the
        // proposal, source or former owner's copy of the task.
        if !visible {
            row["ruleKey"] = json!(if quarantined {
                "Restricted schedule"
            } else {
                "Assigned escalation"
            })
        }
        row["updatedAt"] = json!(micros(&row["updatedAt"]).ok());
        if let Some(fields) = row.as_object_mut() {
            fields.remove("recipient");
            fields.remove("ruleRevisionId");
        }
        true
    });
    let fresh = load_field_access_context(&state.stdb, &actor, org)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(hidden)?;
    if !allowed(&fresh)
        || !publication_read_allowed(&fresh)
        || !has_resource_field_read_permission(Some(&fresh), "formalities", "proposal_json")
        || (manage && !permission_allowed(&fresh, "formal_occurrence", "admin"))
    {
        return Err(hidden());
    }
    resolve_membership_company_id(ctx.client(), org, &actor, Some(company), "Company changed")
        .await?;
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(json!({"actor":actor,"canManage":manage,"data":list,"jobs":jobs}))
}
pub(crate) async fn rule_result(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    request: &str,
) -> Result<Value, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let org = ctx.organization_id();
    let actor = parse_stdb_identity_hex(ctx.actor_identity()).ok_or_else(hidden)?;
    if !lumiere_policy_core::formality_rules::identifier(request) || !allowed(ctx.field_access()) {
        return Err(hidden());
    }
    resolve_membership_company_id(
        ctx.client(),
        org,
        &actor,
        Some(company),
        "Select your company",
    )
    .await?;
    let sql = format!(
        "SELECT revision,stage FROM formal_rule_revision \
         WHERE organization_id = {org} AND company_id = {company} \
         AND request_key = '{org}:{company}:{actor}:{request}'"
    );
    let rows = state
        .stdb
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let [row] = rows.as_slice() else {
        return Err(hidden());
    };
    let _ = CHANGES.send((org, company));
    Ok(json!({"revision":row["revision"],"stage":row["stage"]}))
}

pub(super) async fn enrich(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    org: u64,
    result: &mut Register,
) -> Result<(), ApiError> {
    let mut jobs = BTreeMap::<u64, Vec<Value>>::new();
    let ids: Vec<u64> = result
        .rows
        .iter()
        .filter(|r| r["kind"] == "Scheduled")
        .filter_map(|r| r["id"].as_str()?.parse().ok())
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    let scope = Scope::checked(state, session, org, company).await?;
    let mut valid = BTreeMap::new();
    for batch in ids.chunks(64) {
        let sql = format!(
        "SELECT occurrence_id,rule_revision_id,recipient,kind,status,payload_json FROM formal_job \
         WHERE organization_id = {org} AND company_id = {company} \
         AND ({})",
            predicate("occurrence_id", &batch.iter().copied().collect())
        );
        for row in state
            .stdb
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?
        {
            if let Some(id) = row["occurrenceId"].as_u64() {
                jobs.entry(id).or_default().push(row)
            }
        }
    }
    for job in jobs.values().flatten().filter(|row| row["kind"] == "Start") {
        let id = job["ruleRevisionId"].as_u64().ok_or_else(hidden)?;
        if valid.contains_key(&id) {
            continue;
        }
        let sql = format!(
            "SELECT proposal_json FROM formal_rule_revision \
         WHERE organization_id = {org} AND company_id = {company} \
         AND id = {id} AND stage = 'active'"
        );
        let rows = state
            .stdb
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?;
        let [pin] = rows.as_slice() else { continue };
        let pins: Pins = serde_json::from_str(pin["proposalJson"].as_str().ok_or_else(hidden)?)
            .map_err(|_| hidden())?;
        valid.insert(id, current(&scope, &pins).await?);
    }
    result.rows.retain_mut(|row| {
        if row["kind"] != "Scheduled" {
            return true;
        }
        let Some(items) = row["id"]
            .as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .and_then(|id| jobs.get(&id))
        else {
            return false;
        };
        let Some(job) = items.iter().find(|job| {
            job["kind"] == "Start"
                && job["ruleRevisionId"]
                    .as_u64()
                    .is_some_and(|id| valid.get(&id) == Some(&true))
        }) else {
            return false;
        };
        let Ok(start) =
            serde_json::from_str::<Value>(job["payloadJson"].as_str().unwrap_or_default())
        else {
            return false;
        };
        let inbox = items
            .iter()
            .filter(|item| {
                item["status"] == "Delivered"
                    && identity_cell_to_hex(&item["recipient"]).as_ref() == Some(&result.actor)
            })
            .count();
        let escalated = items.iter().any(|item| {
            matches!(
                item["status"].as_str(),
                Some("DeadLetter" | "Escalated" | "NeedsReview")
            )
        });
        row["schedule"] = json!({
            "state": job["status"],
            "workflow": start["instance"],
            "target": start["slot"]["targetMicros"],
            "trace": start["slot"]["trace"],
            "hash": start["slot"]["hash"],
            "consent": start["consent"],
            "inbox": inbox,
            "escalated": escalated
        });
        true
    });
    result.actionable = result
        .rows
        .iter()
        .filter(|r| r["actionable"] == true)
        .count();
    Ok(())
}
