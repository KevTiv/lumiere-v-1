//! Company-scoped, user-supplied historical evidence. This route issues no
//! WhatsApp operations and cannot post a financial movement or close a till.
use crate::{
    error::ApiError,
    state::AppState,
    trusted_context::TrustedOperationContext,
    work_store::{self, connection, db_error},
};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use stdb_auth::permission_allowed;
use tower_cookies::Cookies;
mod destination;
mod drafts;
mod model;
mod store;
pub(super) use drafts::{approved_pos, record_pos};
use model::{positive_id, row_id, Module, Upload};

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/messaging/whatsapp/history", post(handle))
        .layer(DefaultBodyLimit::max(20 * 1024 * 1024))
}

fn denied() -> ApiError {
    ApiError::Forbidden("WhatsApp history access unavailable".into())
}
fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid WhatsApp history request".into())
}
fn conflict() -> ApiError {
    ApiError::Conflict(
        "A report changed or is reserved. Refresh and review the current report.".into(),
    )
}

struct Scope {
    organization_id: String,
    company_id: String,
    actor_id: String,
    can_import: bool,
    can_approve: bool,
}
impl Scope {
    fn from_context(ctx: &TrustedOperationContext, company: u64) -> Result<Self, ApiError> {
        let access = ctx.field_access();
        if !permission_allowed(access, "operational_message", "read")
            || !permission_allowed(access, "integrations", "read")
        {
            return Err(denied());
        }
        Ok(Self {
            organization_id: ctx.organization_id().to_string(),
            company_id: company.to_string(),
            actor_id: ctx.actor_identity().into(),
            can_import: permission_allowed(access, "operational_message", "create"),
            can_approve: permission_allowed(access, "integrations", "write"),
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    organization_id: String,
    company_id: String,
    actor_id: String,
    #[serde(flatten)]
    command: Command,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Command {
    Import {
        input: Upload,
    },
    List {
        filters: store::Filters,
    },
    Review {
        actions: Vec<store::Review>,
    },
    Download {
        id: String,
    },
    Ocr {
        id: String,
    },
    Retry {
        id: String,
        extract: bool,
    },
    Audit {
        id: String,
    },
    Handoff {
        id: String,
        modules: Vec<Module>,
        revision: Option<i32>,
    },
    Verify {
        id: String,
        revision: i32,
        module: Module,
    },
    Apply {
        id: String,
        revision: i32,
        module: Module,
        #[serde(rename = "recordId")]
        record_id: String,
    },
}

// Uploaded names and numbers are never contact credentials. An approver may
// link only an active contact in this exact company using current CRM access.
async fn check_contact(
    ctx: &TrustedOperationContext,
    company: u64,
    id: u64,
) -> Result<(), ApiError> {
    let access = ctx.field_access();
    if !permission_allowed(access, "contact", "read")
        || !stdb_auth::has_resource_field_projection_permission(Some(access), "contacts", "name")
    {
        return Err(denied());
    }
    let sql = format!(
        "SELECT company_id,deleted_at,merge_target_id FROM contact
        WHERE organization_id = {} AND id = {id}",
        ctx.organization_id()
    );
    let rows = ctx.client().query_sql(&sql).await.map_err(|_| denied())?;
    if rows.len() != 1
        || rows[0]["companyId"] != company
        || rows[0].get("deletedAt") != Some(&Value::Null)
        || rows[0].get("mergeTargetId") != Some(&Value::Null)
    {
        return Err(denied());
    }
    Ok(())
}

async fn handle(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<Request>,
) -> Result<Response, ApiError> {
    let org = positive_id(&req.organization_id)?;
    let company = positive_id(&req.company_id)?;
    let ctx = work_store::authorize(&state, &headers, &cookies, org, company)
        .await?
        .with_company_scope(vec![company])?;
    let scope = Scope::from_context(&ctx, company)?;
    if req.actor_id != scope.actor_id {
        return Err(denied());
    }
    let mut db = connection().await?;
    let result = match req.command {
        Command::List { filters } => Json(store::list(&db, &scope, filters).await?).into_response(),
        Command::Import { input } => {
            if !scope.can_import {
                return Err(denied());
            }
            let tx = db.transaction().await.map_err(db_error)?;
            let res = store::ingest(&tx, &scope, input).await?;
            ctx.require_current_placement(&state.organization_placements)?;
            tx.commit().await.map_err(db_error)?;
            Json(res).into_response()
        }
        Command::Review { actions } => {
            let tx = db.transaction().await.map_err(db_error)?;
            let contacts = store::review(&tx, &scope, actions).await?;
            for contact in contacts {
                check_contact(&ctx, company, contact).await?;
            }
            ctx.require_current_placement(&state.organization_placements)?;
            tx.commit().await.map_err(db_error)?;
            ok()
        }
        Command::Download { id } => {
            let id = row_id(&id)?;
            let (extension, bytes) = store::file(&db, &scope, id).await?;
            let disposition = format!("attachment; filename=\"whatsapp-{id}.{extension}\"");
            (
                [
                    (header::CONTENT_TYPE, "application/octet-stream"),
                    (header::CONTENT_DISPOSITION, disposition.as_str()),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                    (
                        header::CONTENT_SECURITY_POLICY,
                        "default-src 'none'; sandbox",
                    ),
                ],
                bytes,
            )
                .into_response()
        }
        Command::Ocr { id } => Json(store::ocr(&db, &scope, row_id(&id)?).await?).into_response(),
        Command::Retry { id, extract } => {
            let tx = db.transaction().await.map_err(db_error)?;
            store::request_inspection(&tx, &scope, row_id(&id)?, extract).await?;
            ctx.require_current_placement(&state.organization_placements)?;
            tx.commit().await.map_err(db_error)?;
            ok()
        }
        Command::Audit { id } => {
            Json(store::audit(&db, &scope, row_id(&id)?).await?).into_response()
        }
        Command::Handoff {
            id,
            modules,
            revision,
        } => {
            let id = row_id(&id)?;
            let item = store::item(&db, &scope, id).await?;
            let module: Module = serde_json::from_value(item["proposal"]["module"].clone())
                .map_err(|_| invalid())?;
            if !store::cleared(&item)
                || !modules.contains(&module)
                || !destination::allowed(&ctx, module)
                || item["status"] != "approved"
            {
                return Err(denied());
            }
            if let Some(revision) = revision {
                drafts::reserve(&db, &scope, id, revision, module, false).await?;
            }
            Json(item).into_response()
        }
        Command::Verify {
            id,
            revision,
            module,
        } => {
            if !destination::allowed(&ctx, module) {
                return Err(denied());
            }
            drafts::reserve(&db, &scope, row_id(&id)?, revision, module, true).await?;
            ok()
        }
        Command::Apply {
            id,
            revision,
            module,
            record_id,
        } => {
            let id = row_id(&id)?;
            if !destination::allowed(&ctx, module) {
                return Err(denied());
            }
            destination::verify(
                &ctx,
                company,
                module,
                id,
                positive_id(&record_id)?,
                &state.stdb,
            )
            .await?;
            let tx = db.transaction().await.map_err(db_error)?;
            drafts::finish(&tx, &scope, id, revision, module, &record_id).await?;
            ctx.require_current_placement(&state.organization_placements)?;
            tx.commit().await.map_err(db_error)?;
            ok()
        }
    };
    ctx.require_current_placement(&state.organization_placements)?;
    let mut response = result;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}
fn ok() -> Response {
    Json(json!({"ok":true})).into_response()
}

#[cfg(test)]
mod tests;
