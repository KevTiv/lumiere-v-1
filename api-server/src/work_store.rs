//! Durable collaboration data. Authority always comes from a current ERP session,
//! never from the presence of a row in this separate, optional PostgreSQL store.
use crate::{
    cold_tier::pg_pool::{build_pool, PgConfig, PgTlsMode},
    error::ApiError,
    query_exec::resolve_membership_company_id,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::resolve_session,
};
use axum::http::HeaderMap;
use deadpool_postgres::{Client, Pool};
use sha2::{Digest, Sha256};
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio_postgres::config::{Host, SslMode};
use tower_cookies::Cookies;

pub(crate) async fn authorize(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    cookies: &Cookies,
    org: u64,
    company: u64,
) -> Result<TrustedOperationContext, ApiError> {
    let session = resolve_session(state, headers, cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    if org == 0 || company == 0 || context.organization_id() != org {
        return Err(ApiError::Forbidden(
            "Organization or company unavailable".into(),
        ));
    }
    let resolved = resolve_membership_company_id(
        context.client(),
        org,
        context.actor_identity(),
        Some(company),
        "Company access denied",
    )
    .await?;
    if resolved != company {
        return Err(ApiError::Forbidden("Company access denied".into()));
    }
    Ok(context)
}

/// Only server-to-server callers may see a delivery address or update provider
/// mappings. The web proxy does not forward the bridge header from browsers.
pub(crate) fn require_bridge(headers: &HeaderMap) -> Result<(), ApiError> {
    let expected = std::env::var("LUMIERE_WORK_BRIDGE_SECRET")
        .ok()
        .filter(|v| v.len() >= 32 && v.trim() == v)
        .ok_or_else(|| ApiError::Unavailable("Server bridge not configured".into()))?;
    let mut values = headers.get_all("x-lumiere-work-bridge").iter();
    let presented = values.next().ok_or(ApiError::Unauthorized)?;
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    if values.next().is_some() || a.iter().zip(b).fold(0u8, |n, (x, y)| n | (x ^ y)) != 0 {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

pub(crate) fn configured() -> bool {
    std::env::var("LUMIERE_WORK_DATABASE_URL").is_ok_and(|s| !s.trim().is_empty())
}

fn unavailable() -> ApiError {
    ApiError::Unavailable("Collaboration storage unavailable".into())
}
pub(crate) fn db_error(e: tokio_postgres::Error) -> ApiError {
    // PostgreSQL diagnostics can include private message text and bound values.
    let code = e.code().map_or("transport", |c| c.code());
    tracing::warn!(code, "collaboration storage operation failed");
    if matches!(code, "23505" | "40001" | "40P01") {
        ApiError::Conflict("Another update occurred. Refresh to check the latest state.".into())
    } else {
        unavailable()
    }
}

fn config(source: &str) -> Option<PgConfig> {
    let cfg = source.parse::<tokio_postgres::Config>().ok()?;
    let [Host::Tcp(host)] = cfg.get_hosts() else {
        return None;
    };
    if host.trim().is_empty() || cfg.get_ports().len() > 1 {
        return None;
    }
    let tls_mode = match cfg.get_ssl_mode() {
        SslMode::Require => PgTlsMode::Require,
        SslMode::Disable if matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1") => {
            PgTlsMode::Disable
        }
        _ => return None,
    };
    Some(PgConfig {
        host: host.clone(),
        port: cfg.get_ports().first().copied().unwrap_or(5432),
        database: cfg.get_dbname()?.to_owned(),
        user: cfg.get_user()?.to_owned(),
        password: String::from_utf8(cfg.get_password().unwrap_or_default().to_vec()).ok()?,
        tls_mode,
        pool_max: 12,
        connect_timeout: Duration::from_secs(8),
    })
}

fn pool(variable: &str) -> Result<Pool, ApiError> {
    let pg = std::env::var(variable)
        .ok()
        .and_then(|s| config(&s))
        .ok_or_else(unavailable)?;
    build_pool(&pg).map_err(|_| unavailable())
}

pub(crate) async fn connection() -> Result<Client, ApiError> {
    static POOL: OnceLock<Pool> = OnceLock::new();
    if POOL.get().is_none() {
        let _ = POOL.set(pool("LUMIERE_WORK_DATABASE_URL")?);
    }
    POOL.get()
        .ok_or_else(unavailable)?
        .get()
        .await
        .map_err(|_| unavailable())
}

const MIGRATION: &str = concat!(
    "CREATE SCHEMA IF NOT EXISTS work;\n",
    include_str!("routes/calendar_bridge.sql"),
    "\n",
    include_str!("routes/team_chat.sql"),
    "\n",
    include_str!("routes/register_reports.sql"),
    "\n",
    include_str!("routes/whatsapp_history.sql"),
    "\n",
    include_str!("receipt_inspection.sql"),
    "\n",
    include_str!("routes/meta_groups.sql"),
    "\n",
    include_str!("routes/meta_outbound.sql"),
);

async fn migrate(client: &mut Client) -> Result<(), ApiError> {
    let tx = client.transaction().await.map_err(db_error)?;
    tx.execute("SELECT pg_advisory_xact_lock(54738116290011)", &[])
        .await
        .map_err(db_error)?;
    tx.batch_execute(MIGRATION).await.map_err(db_error)?;
    tx.commit().await.map_err(db_error)
}

pub(crate) async fn install() -> Result<(), ApiError> {
    let mut client = connection().await?;
    migrate(&mut client).await
}

#[cfg(test)]
pub(crate) async fn test_connection() -> Option<Client> {
    std::env::var_os("LUMIERE_WORK_TEST_DATABASE_URL")?;
    let mut client = pool("LUMIERE_WORK_TEST_DATABASE_URL")
        .expect("test database configuration")
        .get()
        .await
        .expect("test database connection");
    static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
    READY
        .get_or_init(|| async {
            migrate(&mut client)
                .await
                .expect("test schema installation");
        })
        .await;
    Some(client)
}

#[test]
fn rejects_unencrypted_remote_database_and_prefer_fallback() {
    assert!(config("postgres://user@database/demo?sslmode=disable").is_none());
    assert!(config("postgres://user@database/demo").is_none());
    assert!(config("postgres://user@database/demo?sslmode=require").is_some());
    assert!(config("postgres://user@localhost/demo?sslmode=disable").is_some());
}
