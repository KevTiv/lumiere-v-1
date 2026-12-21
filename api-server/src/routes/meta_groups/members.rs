//! Server bridge for private invites and explicitly reviewed join requests.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Membership {
    group_id: String,
    request_hash: Option<String>,
}

pub(super) async fn authorize(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<Scope>,
    Json(request): Json<Membership>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    crate::work_store::require_bridge(&headers)?;
    let (ctx, number) = permitted(&state, &headers, &cookies, &scope, true).await?;
    let grant = scope.grant_id.filter(|g| *g > 0).ok_or_else(denied)?;
    if !permission_allowed(ctx.field_access(), "operational_message", "create")
        || !valid_group_id(&request.group_id)
        || scope.before.is_some()
        || !group_source_ready(&state, &ctx, scope.company_id, scope.account_id).await?
    {
        return Err(denied());
    }
    let db = connection().await?;
    ctx.require_current_placement(&state.organization_placements)?;
    let claimed = authorize_group(
        &db,
        &number,
        grant,
        &request.group_id,
        ctx.actor_identity(),
        request.request_hash.as_deref(),
    )
    .await?;
    ctx.require_current_placement(&state.organization_placements)?;
    Ok(private(
        json!({"phoneNumberId":number.phone,"claimed":claimed}),
    ))
}

pub(super) async fn authorize_group(
    db: &Client,
    number: &Number,
    grant: i64,
    group: &str,
    actor: &str,
    digest: Option<&str>,
) -> Result<bool, ApiError> {
    if digest.is_some_and(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(denied());
    }
    let sql = "WITH authorized AS (
        SELECT id FROM work.meta_group_access WHERE organization_id=$1 AND company_id=$2
        AND account_id=$3 AND business_account_id=$4 AND phone_number_id=$5 AND group_id=$6
        AND id=$7 AND disabled_at IS NULL FOR SHARE
    ), claimed AS (
        INSERT INTO work.meta_join_claim
            (organization_id,company_id,account_id,request_hash,grant_id,actor_id)
        SELECT $1,$2,$3,$8,id,$9 FROM authorized WHERE $8::text IS NOT NULL
        ON CONFLICT DO NOTHING RETURNING grant_id
    ) SELECT EXISTS (SELECT 1 FROM claimed) FROM authorized";
    let row = db
        .query_opt(
            sql,
            &[
                &number.org,
                &number.company,
                &number.account,
                &number.waba,
                &number.phone,
                &group,
                &grant,
                &digest,
                &actor,
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(denied)?;
    Ok(row.get(0))
}
