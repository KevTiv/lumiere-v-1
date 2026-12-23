//! A request routes authorized proposals back to the original publisher.
//! It cannot hand off a task, approve ERP records or modify a source row.
use super::{
    projection::{Masked, Projection},
    *,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Company {
    company_id: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Submit {
    company_id: u64,
    revision: i32,
    request_id: String,
    review_token: String,
    rows: BTreeSet<usize>,
    fields: BTreeSet<String>,
    reason: Reason,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Reason {
    Verify,
    Date,
    Duplicate,
    Identity,
    Amount,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    rows: BTreeSet<usize>,
    fields: BTreeSet<String>,
    reason: Reason,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Answer {
    company_id: u64,
    revision: i32,
    review_token: String,
    decision: Decision,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Acknowledge,
    ReturnForRevision,
}

fn stale() -> ApiError {
    ApiError::Conflict("The assigned source or request changed. Refresh the section.".into())
}

pub(super) async fn installed(tx: &Transaction<'_>) -> Result<bool, ApiError> {
    tx.query_one(
        "SELECT to_regclass('lumiere_platform.import_source_review_request') IS NOT NULL
              AND to_regclass('lumiere_platform.import_source_review_decision') IS NOT NULL",
        &[],
    )
    .await
    .map(|row| row.get(0))
    .map_err(ApiError::internal)
}

// One-based positions refer only to this projection, never to workbook rows.
// No client-provided cell values, source references or identities are accepted.
impl Selection {
    fn project(&self, rows: &[Masked]) -> Result<Vec<Value>, ApiError> {
        if self.rows.is_empty() || self.rows.len() > 250 || self.fields.is_empty() {
            return Err(ApiError::BadRequest(
                "Select fields and up to 250 visible rows".into(),
            ));
        }
        self.rows
            .iter()
            .map(|number| {
                let row = number
                    .checked_sub(1)
                    .and_then(|i| rows.get(i))
                    .ok_or_else(stale)?;
                let proposal = self
                    .fields
                    .iter()
                    .map(|field| Ok((field.clone(), row.get(field).cloned().ok_or_else(stale)?)))
                    .collect::<Result<Masked, ApiError>>()?;
                Ok(json!({"row":number,"proposal":proposal}))
            })
            .collect()
    }
}

pub(super) async fn list(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<Company>,
) -> Result<Json<Value>, ApiError> {
    let ctx = task_company_scope(&state, &session, query.company_id).await?;
    let org = ctx.organization_id();
    let actor = ctx.actor_identity();
    let current = access_for(&state, org, actor).await?;
    let can_publish = full_administrator(ctx.field_access()) && full_administrator(&current);
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let rows=pool.get().await.map_err(ApiError::internal)?.query(
        "SELECT profile_id,revision,publisher_identity=$3 AS reviewer,grant_json
          FROM (SELECT DISTINCT ON (profile_id) profile_id,revision,publisher_identity,
                    recipient_identity,grant_json FROM lumiere_platform.import_source_profile_revision
                WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                ORDER BY profile_id,revision DESC) latest
         WHERE grant_json IS NOT NULL AND (recipient_identity=$3 OR ($4 AND publisher_identity=$3))
         ORDER BY profile_id",
        &[&org.to_string(),&query.company_id.to_string(),&actor,&can_publish]
    ).await.map_err(ApiError::internal)?;
    let mut profiles = Vec::new();
    for row in rows {
        let grant: Grant =
            serde_json::from_value(row.get("grant_json")).map_err(ApiError::internal)?;
        if !active(&grant.expires_at, Utc::now()) {
            continue;
        }
        let role = if row.get::<_, bool>("reviewer") {
            if !can_publish {
                continue;
            }
            "reviewer"
        } else {
            if grant
                .section
                .visible_fields(&current)
                .is_disjoint(&grant.section.visible_fields(ctx.field_access()))
            {
                continue;
            }
            "recipient"
        };
        profiles.push(json!({"profileId":row.get::<_,String>("profile_id"),"revision":row.get::<_,i32>("revision"),"role":role}));
    }
    Ok(Json(
        json!({"organizationId":org.to_string(),"companyId":query.company_id.to_string(),"canPublish":can_publish,"profiles":profiles}),
    ))
}

enum Action {
    Inbox,
    Submit(Submit),
    Review(String, Answer),
}

pub(super) async fn inbox(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(profile): Path<String>,
    Query(q): Query<Read>,
) -> Result<Json<Value>, ApiError> {
    let ctx = task_company_scope(&state, &session, q.company_id).await?;
    route(
        &state,
        &ctx,
        q.company_id,
        profile,
        q.revision,
        Action::Inbox,
    )
    .await
}

pub(super) async fn submit(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(profile): Path<String>,
    Json(body): Json<Submit>,
) -> Result<Json<Value>, ApiError> {
    let ctx = task_company_scope(&state, &session, body.company_id).await?;
    route(
        &state,
        &ctx,
        body.company_id,
        profile,
        body.revision,
        Action::Submit(body),
    )
    .await
}

pub(super) async fn review(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path((profile, request)): Path<(String, String)>,
    Json(body): Json<Answer>,
) -> Result<Json<Value>, ApiError> {
    let ctx = scope(&state, &session, body.company_id).await?;
    route(
        &state,
        &ctx,
        body.company_id,
        profile,
        body.revision,
        Action::Review(request, body),
    )
    .await
}

fn principals(assigned: &Assignment, actor: &str, action: &Action) -> Result<bool, ApiError> {
    let publisher = actor == assigned.publisher;
    let recipient = actor == assigned.recipient;
    if publisher == recipient
        || matches!(action, Action::Submit(_)) && !recipient
        || matches!(action, Action::Review(_, _)) && !publisher
    {
        return Err(unavailable());
    }
    Ok(publisher)
}

async fn route(
    state: &AppState,
    ctx: &TrustedOperationContext,
    company: u64,
    profile: String,
    revision: i32,
    action: Action,
) -> Result<Json<Value>, ApiError> {
    let assigned = resolve_profile(ctx, company, profile, revision, true).await?;
    let publisher = principals(&assigned, ctx.actor_identity(), &action)?;
    let org = assigned.organization;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    if !installed(&tx).await? {
        return Err(unavailable());
    }
    let latest = head(&tx, org, company, &assigned.profile).await?;
    for actor in [&assigned.recipient, &assigned.publisher] {
        resolve_membership_company_id(
            ctx.client(),
            org,
            actor,
            Some(company),
            "source profile unavailable",
        )
        .await?;
    }
    if !full_administrator(&access_for(state, org, &assigned.publisher).await?)
        || publisher && !full_administrator(ctx.field_access())
    {
        return Err(unavailable());
    }
    let current = access_for(state, org, &assigned.recipient).await?;
    // The publisher's broader privileges cannot expand what was delegated.
    let session = if publisher {
        &current
    } else {
        ctx.field_access()
    };
    let visible = assigned.authorize(latest, session, &current, Utc::now())?;
    let projection = project(&tx, &assigned, &visible).await?;
    let response = perform(&tx, &assigned, &projection, publisher, action).await?;
    ctx.require_current_placement(&state.organization_placements)?;
    if !active(&assigned.grant.expires_at, Utc::now()) {
        return Err(unavailable());
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(response))
}

async fn perform(
    tx: &Transaction<'_>,
    assigned: &Assignment,
    source: &Projection,
    publisher: bool,
    action: Action,
) -> Result<Value, ApiError> {
    let org = assigned.organization.to_string();
    let company = assigned.company.to_string();
    let profile = &assigned.profile;
    let revision = assigned.revision;
    let requester = &assigned.recipient;
    let reviewer = &assigned.publisher;
    let token = &source.token;
    let check = |request: &str, review_token: &str| {
        if model::valid_request_id(request) && review_token == token {
            Ok(())
        } else {
            Err(stale())
        }
    };
    match action {
        Action::Inbox => {
            let rows = tx
                .query(
                    "SELECT r.request_id,r.selection,d.decision
                 FROM lumiere_platform.import_source_review_request r
                 LEFT JOIN lumiere_platform.import_source_review_decision d
                    USING (organization_id,company_id,profile_id,revision,request_id)
                 WHERE r.organization_id=$1::text::numeric AND r.company_id=$2::text::numeric
                   AND r.profile_id=$3 AND r.revision=$4 AND r.review_token=$5
                   AND r.requester_identity=$6 AND r.reviewer_identity=$7
                 ORDER BY (d.decision IS NULL) DESC, r.created_at DESC,r.request_id LIMIT 100",
                    &[
                        &org, &company, profile, &revision, token, requester, reviewer,
                    ],
                )
                .await
                .map_err(ApiError::internal)?;
            let mut requests = Vec::new();
            for row in rows {
                let selection: Selection =
                    serde_json::from_value(row.get("selection")).map_err(ApiError::internal)?;
                let status = row
                    .get::<_, Option<String>>("decision")
                    .unwrap_or_else(|| "requested".into());
                requests.push(json!({"requestId":row.get::<_,String>("request_id"),"status":status,
                    "reason":selection.reason,"fields":selection.fields,"rows":selection.project(&source.rows)?}));
            }
            Ok(
                json!({"organizationId":org,"companyId":company,"profileId":profile,"revision":revision,"reviewToken":token,"canReview":publisher,"requests":requests}),
            )
        }
        Action::Submit(body) => {
            check(&body.request_id, &body.review_token)?;
            let selection = Selection {
                rows: body.rows,
                fields: body.fields,
                reason: body.reason,
            };
            selection.project(&source.rows)?;
            let frozen = serde_json::to_value(selection).map_err(ApiError::internal)?;
            let id = body.request_id;
            let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[
                &org, &company, profile, &revision, &id, token, requester, reviewer, &frozen,
            ];
            tx.execute(
                "INSERT INTO lumiere_platform.import_source_review_request
                 (organization_id,company_id,profile_id,revision,request_id,review_token,requester_identity,reviewer_identity,selection)
                 VALUES($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8,$9)
                 ON CONFLICT DO NOTHING", params
            ).await.map_err(ApiError::internal)?;
            let row = tx
                .query_opt(
                    "SELECT d.decision FROM lumiere_platform.import_source_review_request r
                 LEFT JOIN lumiere_platform.import_source_review_decision d
                    USING (organization_id,company_id,profile_id,revision,request_id)
                 WHERE r.organization_id=$1::text::numeric AND r.company_id=$2::text::numeric
                   AND r.profile_id=$3 AND r.revision=$4 AND r.request_id=$5 AND r.review_token=$6
                   AND r.requester_identity=$7 AND r.reviewer_identity=$8 AND r.selection=$9",
                    params,
                )
                .await
                .map_err(ApiError::internal)?
                .ok_or_else(stale)?;
            let status = row
                .get::<_, Option<String>>(0)
                .unwrap_or_else(|| "requested".into());
            Ok(json!({"requestId":id,"status":status}))
        }
        Action::Review(id, decision) => {
            check(&id, &decision.review_token)?;
            let status = match decision.decision {
                Decision::Acknowledge => "acknowledge",
                Decision::ReturnForRevision => "return_for_revision",
            };
            let row = tx
                .query_opt(
                    "SELECT selection FROM lumiere_platform.import_source_review_request
                WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                  AND profile_id=$3 AND revision=$4 AND request_id=$5 AND review_token=$6
                  AND requester_identity=$7 AND reviewer_identity=$8",
                    &[
                        &org, &company, profile, &revision, &id, token, requester, reviewer,
                    ],
                )
                .await
                .map_err(ApiError::internal)?
                .ok_or_else(stale)?;
            let selection: Selection =
                serde_json::from_value(row.get(0)).map_err(ApiError::internal)?;
            selection.project(&source.rows)?;
            let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] =
                &[&org, &company, profile, &revision, &id, reviewer, &status];
            tx.execute("INSERT INTO lumiere_platform.import_source_review_decision
                (organization_id,company_id,profile_id,revision,request_id,reviewer_identity,decision)
                VALUES($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7)
                ON CONFLICT DO NOTHING",params).await.map_err(ApiError::internal)?;
            tx.query_opt("SELECT 1 FROM lumiere_platform.import_source_review_decision
                WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                  AND profile_id=$3 AND revision=$4 AND request_id=$5 AND reviewer_identity=$6 AND decision=$7",
                params).await.map_err(ApiError::internal)?.ok_or_else(stale)?;
            Ok(json!({"requestId":id,"status":status}))
        }
    }
}

#[cfg(test)]
mod tests;
