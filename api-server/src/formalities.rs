//! Actor-scoped manual register. Private tables are read only after membership
//! validation. No raw receipt, storage path or search result bypasses this reader.
use super::*;
use crate::{auth_password::identity_cell_to_hex, session::load_field_access_context};
use lumiere_policy_core::formalities::{Action, Occurrence, Receipt, State as DutyState};
use stdb_auth::{identity_sql_literal, FieldAccessContext};

#[path = "formalities_rules.rs"]
mod rules;
pub(crate) use rules::{rule_result, rules};

fn hidden() -> ApiError {
    ApiError::NotFound("Formality unavailable".into())
}

fn allowed(access: &FieldAccessContext) -> bool {
    [
        "id",
        "company_id",
        "owner",
        "reviewer",
        "created_by",
        "snapshot_json",
        "revision",
    ]
    .iter()
    .all(|f| has_resource_field_read_permission(Some(access), "formalities", f))
}

fn decode(row: &Value, org: u64, company: u64, actor: &str) -> Option<Occurrence> {
    let s: Occurrence = serde_json::from_str(row["snapshotJson"].as_str()?).ok()?;
    if s.key.scope.organization_id != org
        || s.key.scope.company_id != company
        || row["organizationId"] != org
        || row["companyId"] != company
        || row["id"] != s.key.occurrence_id
        || row["obligationId"] != s.key.obligation_id
        || row["revision"] != s.revision
        || s.revision == 0
        || s.owner == s.reviewer
        || s.created_by == s.reviewer
    {
        return None;
    }
    let mut participant = false;
    for (column, id) in [
        ("owner", s.owner),
        ("reviewer", s.reviewer),
        ("createdBy", s.created_by),
    ] {
        let hex = hex::encode(id);
        if identity_cell_to_hex(&row[column])? != hex {
            return None;
        }
        participant |= actor == hex;
    }
    if !participant || s.proof.is_some_and(|p| p.scope != s.key.scope) {
        return None;
    }
    Some(s)
}

fn copy_allowed(s: &Occurrence, actor: &str) -> bool {
    s.proof.is_some()
        && (actor == hex::encode(s.owner)
            || (actor == hex::encode(s.reviewer)
                && matches!(s.state, DutyState::InReview | DutyState::Verified)))
}

fn event(r: &Receipt) -> Value {
    let (label, reason) = match &r.command.action {
        Action::Create { .. } => ("Created", None),
        Action::Assign { .. } => ("Reassigned", None),
        Action::Attach { .. } => ("Attached proof", None),
        Action::RequestReview => ("Requested review", None),
        Action::Rescheduled => ("Schedule updated", None),
        Action::Acknowledge => ("Acknowledged", None),
        Action::Snooze { .. } => ("Snoozed reminders", None),
        Action::ReminderConsent { enabled } => (
            if *enabled {
                "Enabled reminders"
            } else {
                "Muted reminders"
            },
            None,
        ),
        Action::RequestEvidence { reason } => ("Requested evidence", Some(reason)),
        Action::Return { reason } => ("Returned for correction", Some(reason)),
        Action::Escalate { reason } => ("Escalated", Some(reason)),
        Action::Extend { reason, .. } => ("Deadline extended", Some(reason)),
        Action::Verify => ("Verified", None),
        Action::Waive { reason } => ("Waived", Some(reason)),
        Action::Cancel { reason } => ("Cancelled", Some(reason)),
        Action::Correct { reason } => ("Reopened", Some(reason)),
    };
    json!({"revision":r.outcome.revision,"actor":hex::encode(r.actor),"atMicros":r.at_micros.to_string(),
        "action":label,"reason":reason,"state":r.outcome.state})
}

async fn history(state: &AppState, s: &Occurrence) -> Result<Vec<Value>, ApiError> {
    let key = s.key;
    let sql = format!("SELECT revision, receipt_json FROM formal_receipt WHERE organization_id = {} AND company_id = {} AND occurrence_id = {}",key.scope.organization_id,key.scope.company_id,key.occurrence_id);
    let mut rows = state
        .stdb
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    rows.sort_by_key(|r| r["revision"].as_u64());
    if rows.len() as u64 != s.revision {
        return Err(stale());
    }
    rows.iter()
        .enumerate()
        .map(|(index, row)| {
            let receipt: Receipt =
                serde_json::from_str(row["receiptJson"].as_str().ok_or_else(hidden)?)
                    .map_err(|_| hidden())?;
            if receipt.command.key != key
                || receipt.outcome.key != key
                || receipt.outcome.revision != index as u64 + 1
                || row["revision"] != receipt.outcome.revision
                || (receipt.outcome.revision == s.revision && &receipt.outcome != s)
            {
                return Err(hidden());
            }
            Ok(event(&receipt))
        })
        .collect()
}

async fn owner_access(scope: &Scope, owner: &str) -> Result<bool, ApiError> {
    let a = load_field_access_context(&scope.history, owner, scope.org())
        .await
        .map_err(ApiError::Internal)?;
    if !a.is_some_and(|access| {
        allowed(&access)
            && permission_allowed(&access, "formal_occurrence", "write")
            && publication_read_allowed(&access)
    }) {
        return Ok(false);
    }
    match resolve_membership_company_id(
        &scope.history,
        scope.org(),
        owner,
        Some(scope.company),
        "Proof unavailable",
    )
    .await
    {
        Ok(company) => Ok(company == scope.company),
        Err(ApiError::Forbidden(_) | ApiError::NotFound(_)) => Ok(false),
        Err(e) => Err(e),
    }
}

struct Register {
    rows: Vec<Value>,
    files: Vec<Revision>,
    actionable: usize,
    actor: String,
    manage: bool,
    create: bool,
    write: bool,
}

async fn register(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    id: Option<u64>,
    search: Option<&str>,
) -> Result<Register, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let org = ctx.organization_id();
    let actor = parse_stdb_identity_hex(ctx.actor_identity()).ok_or_else(hidden)?;
    let access = ctx.field_access();
    if company == 0 || !allowed(access) {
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
    let identity = identity_sql_literal(&actor).map_err(|_| hidden())?;
    let filter = id.map(|n| format!(" AND id = {n}")).unwrap_or_default();
    let sql = format!("SELECT id, organization_id, company_id, obligation_id, owner, reviewer, created_by, revision, snapshot_json FROM formal_occurrence WHERE organization_id = {org} AND company_id = {company} AND (owner = {identity} OR reviewer = {identity} OR created_by = {identity}){filter}");
    let rows = state
        .stdb
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let needle = search.unwrap_or_default().trim().to_lowercase();
    let items: Vec<_> = rows
        .iter()
        .filter_map(|row| decode(row, org, company, &actor))
        .filter(|s| {
            id.is_none_or(|n| n == s.key.occurrence_id) && s.title.to_lowercase().contains(&needle)
        })
        .collect();
    let mut duties = BTreeMap::new();
    let mut proofs = BTreeMap::new();
    // Bound the size of SQL predicates and batch document validation.
    for batch in items.chunks(64) {
        let ids = batch.iter().map(|s| s.key.obligation_id).collect();
        let sql = format!("SELECT id, kind, tax_deadline_id FROM formal_obligation WHERE organization_id = {org} AND company_id = {company} AND ({})",predicate("id",&ids));
        for duty in state
            .stdb
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?
        {
            if let Some(key) = duty["id"].as_u64() {
                duties.insert(key, duty);
            }
        }
        if !publication_read_allowed(access) || !batch.iter().any(|s| s.proof.is_some()) {
            continue;
        }
        let scope = Scope::checked(state, session, org, company).await?;
        let sources = Sources::load_revisions(
            &scope,
            batch
                .iter()
                .filter_map(|s| s.proof.map(|p| p.document_id))
                .collect(),
            batch
                .iter()
                .filter_map(|s| s.proof.map(|p| p.version_id))
                .collect(),
            None,
        )
        .await?;
        let mut owners = BTreeMap::new();
        for s in batch {
            let Some(pin) = s.proof else { continue };
            let author = hex::encode(s.owner);
            if !owners.contains_key(&author) {
                owners.insert(author.clone(), owner_access(&scope, &author).await?);
            }
            if !owners[&author] {
                continue;
            }
            if let Some(file) = sources
                .draft(pin.document_id, &author)
                .filter(|v| v.id == pin.version_id && v.checksum == hex::encode(pin.sha256))
            {
                proofs.insert(s.key.occurrence_id, file.clone());
            }
        }
    }
    let manage = permission_allowed(access, "formal_occurrence", "admin");
    let write = permission_allowed(access, "formal_occurrence", "write");
    let mut result = Register {
        actor: actor.clone(),
        rows: vec![],
        files: vec![],
        actionable: 0,
        manage,
        write,
        create: permission_allowed(access, "formal_occurrence", "create"),
    };
    for s in items {
        let key = s.key.occurrence_id;
        let Some(duty) = duties.get(&s.key.obligation_id) else {
            continue;
        };
        if !duty["taxDeadlineId"].is_null()
            && !has_resource_field_read_permission(Some(access), "tax-deadlines", "status")
        {
            continue;
        }
        let proof = proofs.remove(&key);
        if s.proof.is_some() && proof.is_none() {
            continue;
        }
        let file = proof.filter(|_| copy_allowed(&s, &actor));
        let next = match s.state {
            DutyState::Open if s.proof.is_some() => "Request review",
            DutyState::Open => "Attach proof",
            DutyState::InReview => "Verify proof",
            _ => "Closed",
        };
        let actionable = write
            && match s.state {
                DutyState::Open => actor == hex::encode(s.owner),
                DutyState::InReview => actor == hex::encode(s.reviewer),
                _ => false,
            };
        result.actionable += usize::from(actionable);
        let mut view = json!({"id":key.to_string(),"revision":s.revision,"title":s.title,"state":s.state,
            "owner":hex::encode(s.owner),"reviewer":hex::encode(s.reviewer),"createdBy":hex::encode(s.created_by),
            "dueMicros":s.due_micros.to_string(),"kind":duty["kind"],"deadlineId":duty["taxDeadlineId"].as_u64().map(|v|v.to_string()),
            "hasProof":s.proof.is_some(),"actionable":actionable,"next":next});
        if id.is_some() {
            view["history"] = json!(history(state, &s).await?);
            if let Some(file) = file {
                view["proof"] = revision_json(&file);
                result.files.push(file);
            }
        }
        result.rows.push(view);
    }
    if publication_read_allowed(access) {
        rules::enrich(state, session, company, org, &mut result).await?;
    } else {
        result.rows.retain(|row| row["kind"] != "Scheduled");
        result.actionable = result
            .rows
            .iter()
            .filter(|r| r["actionable"] == true)
            .count();
    }
    let fresh = load_field_access_context(&state.stdb, &actor, org)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(hidden)?;
    if !allowed(&fresh)
        || result
            .rows
            .iter()
            .any(|row| row["hasProof"] == true || row["kind"] == "Scheduled")
            && !publication_read_allowed(&fresh)
        || result.rows.iter().any(|row| !row["deadlineId"].is_null())
            && !has_resource_field_read_permission(Some(&fresh), "tax-deadlines", "status")
    {
        return Err(hidden());
    }
    resolve_membership_company_id(ctx.client(), org, &actor, Some(company), "Company changed")
        .await?;
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(result)
}

pub(crate) async fn read(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    id: Option<u64>,
    search: Option<&str>,
) -> Result<Value, ApiError> {
    let mut page = register(state, session, company, id, search).await?;
    let data = if id.is_some() {
        page.rows.pop().ok_or_else(hidden)?
    } else {
        Value::Array(page.rows)
    };
    Ok(
        json!({"data":data,"actionableCount":page.actionable,"actor":page.actor,"canManage":page.manage,"canCreate":page.create,"canWrite":page.write}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Download {
    organization_id: u64,
    company_id: u64,
    occurrence_id: u64,
    revision: u64,
    version_id: u64,
}

pub(super) async fn download(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(q): Query<Download>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let scope = Scope::checked(&state, &session, q.organization_id, q.company_id).await?;
    let page = register(&state, &session, q.company_id, Some(q.occurrence_id), None).await?;
    let [file] = page.files.as_slice() else {
        return Err(hidden());
    };
    if file.id != q.version_id || page.rows[0]["revision"] != q.revision {
        return Err(hidden());
    }
    let bytes = verified_bytes(&state, &scope, file).await?;
    let fresh = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let now = register(&state, &fresh, q.company_id, Some(q.occurrence_id), None).await?;
    if now.actor != page.actor
        || now.rows != page.rows
        || !now.files.iter().any(|v| {
            v.organization_id == q.organization_id
                && v.url == file.url
                && v.checksum == file.checksum
        })
    {
        return Err(hidden());
    }
    scope
        .ctx
        .require_current_placement(&state.organization_placements)?;
    Ok(file_response(bytes))
}

// Invalidation carries no business payload. The same reader produces both
// snapshots and long-poll results, including on another replica after timeout.
static CHANGES: std::sync::LazyLock<tokio::sync::broadcast::Sender<(u64, u64)>> =
    std::sync::LazyLock::new(|| tokio::sync::broadcast::channel(128).0);

pub(crate) async fn watch(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    search: Option<&str>,
    cursor: Option<&str>,
) -> Result<Value, ApiError> {
    let mut rx = CHANGES.subscribe();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let scope = (ctx.organization_id(), company);
    let mut expired = false;
    loop {
        let mut page = read(state, session, company, None, search).await?;
        let hash = hex::encode(Sha256::digest(page.to_string()));
        if expired || cursor != Some(hash.as_str()) {
            page["cursor"] = json!(hash);
            return Ok(page);
        }
        loop {
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Ok(Ok(key)) if key != scope => continue,
                Err(_) => expired = true,
                _ => (),
            }
            break;
        }
    }
}

// Read only the original result, never the current revision, on a retry.
pub(crate) async fn result(
    state: &AppState,
    session: &ApiSession,
    company: u64,
    request: &str,
) -> Result<Value, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let org = ctx.organization_id();
    let actor = parse_stdb_identity_hex(ctx.actor_identity()).ok_or_else(hidden)?;
    let _ = CHANGES.send((org, company));
    if request.is_empty()
        || request.len() > 128
        || !request
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
    {
        return Err(hidden());
    }
    let sql = format!("SELECT occurrence_id, receipt_json FROM formal_receipt WHERE organization_id = {org} AND company_id = {company} AND request_key = '{org}:{company}:{actor}:{request}'");
    let rows = state
        .stdb
        .query_sql(&sql)
        .await
        .map_err(ApiError::internal)?;
    let [row] = rows.as_slice() else {
        return Err(hidden());
    };
    let receipt: Receipt = serde_json::from_str(row["receiptJson"].as_str().ok_or_else(hidden)?)
        .map_err(|_| hidden())?;
    let id = receipt.outcome.key.occurrence_id;
    if row["occurrenceId"] != id
        || hex::encode(receipt.actor) != actor
        || receipt.command.request_id != request
        || receipt.outcome.key.scope.organization_id != org
        || receipt.outcome.key.scope.company_id != company
    {
        return Err(hidden());
    }
    let current = register(state, session, company, Some(id), None).await?;
    if current.rows.is_empty() {
        return Err(hidden());
    }
    Ok(
        json!({"id":id.to_string(),"state":receipt.outcome.state,"revision":receipt.outcome.revision}),
    )
}

// A preview is an explicit opt-in to a particular source revision. Only
// Accounting-visible standalone records can be proposed for migration.
pub(crate) async fn candidates(
    state: &AppState,
    session: &ApiSession,
    company: u64,
) -> Result<Value, ApiError> {
    let ctx = TrustedOperationContext::for_resource_read(state, session)?;
    let access = ctx.field_access();
    let org = ctx.organization_id();
    if company == 0
        || !allowed(access)
        || !permission_allowed(access, "formal_occurrence", "create")
        || !permission_allowed(access, "tax_deadline", "write")
        || ![
            "id",
            "company_id",
            "due_date",
            "updated_at",
            "title",
            "status",
            "tax_obligation_id",
            "deleted_at",
            "deadline_type",
            "fiscal_period_start",
            "fiscal_period_end",
        ]
        .iter()
        .all(|f| has_resource_field_read_permission(Some(access), "tax-deadlines", f))
    {
        return Err(hidden());
    }
    resolve_membership_company_id(
        ctx.client(),
        org,
        ctx.actor_identity(),
        Some(company),
        "Select your company",
    )
    .await?;
    // Option<u64> company_id cannot be compared to a scalar in STDB SQL.
    let rows = ctx.client().query_sql(&format!("SELECT id, company_id, title, status, due_date, updated_at, tax_obligation_id, deleted_at, deadline_type, fiscal_period_start, fiscal_period_end FROM tax_deadline WHERE organization_id = {org}")).await.map_err(ApiError::internal)?;
    let mut periods = BTreeMap::new();
    let key = |r: &Value| {
        format!(
            "{}:{}:{}",
            r["deadlineType"], r["fiscalPeriodStart"], r["fiscalPeriodEnd"]
        )
    };
    let rows: Vec<_> = rows
        .iter()
        .filter(|r| r["companyId"] == company && r.get("deletedAt") == Some(&Value::Null))
        .collect();
    for row in &rows {
        *periods.entry(key(row)).or_insert(0) += 1;
    }
    let mut data = vec![];
    for row in rows {
        if row.get("taxObligationId") != Some(&Value::Null) {
            continue;
        }
        let terminal = match row["status"].as_str() {
            Some("Completed" | "Waived") => true,
            Some("DueSoon" | "Upcoming" | "Overdue") => false,
            _ => continue,
        };
        if terminal && !permission_allowed(access, "tax_deadline", "admin") {
            continue;
        }
        let warning = if row["fiscalPeriodStart"].is_null() || row["fiscalPeriodEnd"].is_null() {
            Some("Missing fiscal period")
        } else if periods[&key(row)] > 1 {
            Some("Possible duplicate period")
        } else {
            None
        };
        data.push(json!({
            "id": row["id"].as_u64().ok_or_else(hidden)?.to_string(),
            "title": row["title"],
            "status": row["status"],
            "reopen": terminal,
            "due": micros(&row["dueDate"])?.to_string(),
            "updated": micros(&row["updatedAt"])?.to_string(),
            "periodWarning": warning,
        }));
    }
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(json!({"data":data}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lumiere_policy_core::formalities::{OccurrenceKey, Proof, Scope as DutyScope};

    #[test]
    fn exact_scope_and_live_participation_precede_every_projection() {
        let scope = DutyScope {
            organization_id: 1,
            company_id: 2,
        };
        let mut s = Occurrence {
            key: OccurrenceKey {
                scope,
                obligation_id: 3,
                occurrence_id: 4,
            },
            title: "Restricted".into(),
            owner: [1; 32],
            created_by: [1; 32],
            reviewer: [2; 32],
            revision: 2,
            state: DutyState::Open,
            due_micros: 500,
            proof: Some(Proof {
                scope,
                document_id: 5,
                version_id: 6,
                sha256: [7; 32],
            }),
        };
        let owner = hex::encode(s.owner);
        let reviewer = hex::encode(s.reviewer);
        let mut row = json!({"id":4,"organizationId":1,"companyId":2,"obligationId":3,"owner":owner,
            "createdBy":owner,"reviewer":reviewer,"revision":2,"snapshotJson":serde_json::to_string(&s).unwrap()});
        assert_eq!(decode(&row, 1, 2, &owner), Some(s.clone()));
        assert!(decode(&row, 1, 3, &owner).is_none());
        assert!(decode(&row, 3, 2, &owner).is_none());
        assert!(decode(&row, 1, 2, &"ab".repeat(32)).is_none());
        assert!(!copy_allowed(&s, &reviewer));
        s.state = DutyState::InReview;
        assert!(copy_allowed(&s, &reviewer));
        assert!(!copy_allowed(&s, &"ab".repeat(32)));
        s.proof.as_mut().unwrap().scope.company_id = 88;
        row["snapshotJson"] = json!(serde_json::to_string(&s).unwrap());
        assert!(decode(&row, 1, 2, &reviewer).is_none());
    }

    #[test]
    fn generic_sql_and_ungranted_read_are_closed() {
        assert!(!allowed(&FieldAccessContext::default()));
        let mut access = FieldAccessContext::default();
        access
            .role_permissions
            .push("formal_occurrence:read".into());
        assert!(allowed(&access));
        assert!(stdb_auth::resolve_http_sql_columns("formalities", Some(&access)).is_err());
    }
}
