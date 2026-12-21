//! Private PostgreSQL store for encrypted mobile-money secrets and ephemeral
//! webhook/polling queues (`lumiere_payments`).
//!
//! NOT a source of truth: authoritative ERP state lives in SpacetimeDB.

use anyhow::{bail, Context, Result};
use deadpool_postgres::Pool;
use sha2::{Digest, Sha256};

const ADVISORY_LOCK_KEY: i64 = 736_194_219;
const MIGRATIONS: &[(i32, &str)] = &[(1, include_str!("schema.sql"))];

#[derive(Clone, Debug)]
pub struct StoredSecret {
    pub credentials_reference: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub payment_account_id: u64,
    pub provider: String,
    pub encrypted_credentials: Option<String>,
    pub encrypted_webhook_token: String,
    pub webhook_token_hash: String,
}

#[derive(Clone, Debug)]
pub struct WebhookLease {
    pub id: i64,
    pub organization_id: u64,
    pub company_id: u64,
    pub connection_id: u64,
    pub provider: String,
    pub event_key: String,
    pub payload_json: String,
    pub lease_token: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboxOutcome {
    Processed,
    Retry,
    Quarantined,
}

impl InboxOutcome {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Processed => "processed",
            Self::Retry => "retry",
            Self::Quarantined => "quarantined",
        }
    }
}

#[derive(Clone, Debug)]
pub struct PollLease {
    pub intent_id: u64,
    pub intent_key: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub connection_id: u64,
    pub credentials_reference: String,
    pub provider: String,
    pub environment: String,
    pub target_environment: String,
    pub expected_amount_text: String,
    pub expected_currency_code: String,
    pub attempts: i32,
    pub expired: bool,
    pub lease_token: String,
}

#[must_use]
fn checksum(sql: &str) -> String {
    hex::encode(Sha256::digest(sql.as_bytes()))
}

fn check_lineage(rows: &[tokio_postgres::Row], complete: bool) -> Result<()> {
    if rows.len() > MIGRATIONS.len() || (complete && rows.len() != MIGRATIONS.len()) {
        bail!("mobile-money transport migration lineage mismatch");
    }
    for (row, (version, sql)) in rows.iter().zip(MIGRATIONS) {
        if row.get::<_, i32>(0) != *version || row.get::<_, String>(1) != checksum(sql) {
            bail!("mobile-money transport migration lineage mismatch");
        }
    }
    Ok(())
}

/// Explicit administrative migration only. Existing checksums remain immutable.
pub async fn migrate(pool: &Pool) -> Result<()> {
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    tx.batch_execute(&format!(
        "SELECT pg_advisory_xact_lock({ADVISORY_LOCK_KEY}); \
         CREATE SCHEMA IF NOT EXISTS lumiere_payments; \
         REVOKE ALL ON SCHEMA lumiere_payments FROM PUBLIC; \
         CREATE TABLE IF NOT EXISTS lumiere_payments.schema_version \
         (version integer PRIMARY KEY, checksum text NOT NULL);"
    ))
    .await?;
    let rows = tx
        .query(
            "SELECT version, checksum FROM lumiere_payments.schema_version ORDER BY version",
            &[],
        )
        .await?;
    check_lineage(&rows, false)?;
    for (version, sql) in MIGRATIONS.iter().skip(rows.len()) {
        tx.batch_execute(sql).await?;
        tx.execute(
            "INSERT INTO lumiere_payments.schema_version (version, checksum) VALUES ($1, $2)",
            &[version, &checksum(sql)],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn verify(pool: &Pool) -> Result<()> {
    let client = pool.get().await?;
    let rows = client
        .query(
            "SELECT version, checksum FROM lumiere_payments.schema_version ORDER BY version",
            &[],
        )
        .await
        .context("mobile-money transport schema is not installed; run payment-integration-worker --migrate")?;
    check_lineage(&rows, true)
}

pub async fn upsert_secret(pool: &Pool, secret: &StoredSecret) -> Result<()> {
    let client = pool.get().await?;
    let org_id = i64::try_from(secret.organization_id).context("organization_id overflow")?;
    let company_id = i64::try_from(secret.company_id).context("company_id overflow")?;
    let account_id =
        i64::try_from(secret.payment_account_id).context("payment_account_id overflow")?;
    client
        .execute(
            "INSERT INTO lumiere_payments.provider_secret \
             (credentials_reference, organization_id, company_id, payment_account_id, provider, \
              encrypted_credentials, encrypted_webhook_token, webhook_token_hash) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) \
             ON CONFLICT (credentials_reference) DO UPDATE SET \
               encrypted_credentials = COALESCE(EXCLUDED.encrypted_credentials, lumiere_payments.provider_secret.encrypted_credentials), \
               encrypted_webhook_token = EXCLUDED.encrypted_webhook_token, \
               webhook_token_hash = EXCLUDED.webhook_token_hash, \
               updated_at = now()",
            &[
                &secret.credentials_reference,
                &org_id,
                &company_id,
                &account_id,
                &secret.provider,
                &secret.encrypted_credentials,
                &secret.encrypted_webhook_token,
                &secret.webhook_token_hash,
            ],
        )
        .await
        .context("upsert mobile-money provider secret")?;
    Ok(())
}

pub async fn get_secret(pool: &Pool, credentials_reference: &str) -> Result<Option<StoredSecret>> {
    let client = pool.get().await?;
    let row = client
        .query_opt(
            "SELECT credentials_reference, organization_id, company_id, payment_account_id, \
                    provider, encrypted_credentials, encrypted_webhook_token, webhook_token_hash \
             FROM lumiere_payments.provider_secret \
             WHERE credentials_reference = $1",
            &[&credentials_reference],
        )
        .await
        .context("load mobile-money provider secret")?;
    row.map(row_to_secret).transpose()
}

pub async fn get_secret_by_webhook_hash(
    pool: &Pool,
    webhook_token_hash: &str,
) -> Result<Option<StoredSecret>> {
    let client = pool.get().await?;
    let row = client
        .query_opt(
            "SELECT credentials_reference, organization_id, company_id, payment_account_id, \
                    provider, encrypted_credentials, encrypted_webhook_token, webhook_token_hash \
             FROM lumiere_payments.provider_secret \
             WHERE webhook_token_hash = $1",
            &[&webhook_token_hash],
        )
        .await
        .context("lookup mobile-money webhook secret")?;
    row.map(row_to_secret).transpose()
}

pub async fn rotate_webhook_token(
    pool: &Pool,
    credentials_reference: &str,
    encrypted_webhook_token: &str,
    webhook_token_hash: &str,
) -> Result<bool> {
    let client = pool.get().await?;
    let affected = client
        .execute(
            "UPDATE lumiere_payments.provider_secret \
             SET encrypted_webhook_token = $2, webhook_token_hash = $3, updated_at = now() \
             WHERE credentials_reference = $1",
            &[
                &credentials_reference,
                &encrypted_webhook_token,
                &webhook_token_hash,
            ],
        )
        .await
        .context("rotate mobile-money webhook token")?;
    Ok(affected == 1)
}

fn row_to_secret(row: tokio_postgres::Row) -> Result<StoredSecret> {
    Ok(StoredSecret {
        credentials_reference: row.get(0),
        organization_id: u64::try_from(row.get::<_, i64>(1)).context("invalid organization_id")?,
        company_id: u64::try_from(row.get::<_, i64>(2)).context("invalid company_id")?,
        payment_account_id: u64::try_from(row.get::<_, i64>(3))
            .context("invalid payment_account_id")?,
        provider: row.get(4),
        encrypted_credentials: row.get(5),
        encrypted_webhook_token: row.get(6),
        webhook_token_hash: row.get(7),
    })
}

pub async fn enqueue_webhook(
    pool: &Pool,
    organization_id: u64,
    company_id: u64,
    connection_id: u64,
    provider: &str,
    http_method: &str,
    event_key: &str,
    payload_json: &str,
) -> Result<bool> {
    let client = pool.get().await?;
    let org_id = i64::try_from(organization_id)?;
    let comp_id = i64::try_from(company_id)?;
    let conn_id = i64::try_from(connection_id)?;
    let inserted = client
        .execute(
            "INSERT INTO lumiere_payments.webhook_inbox \
             (organization_id, company_id, connection_id, provider, http_method, event_key, payload_json) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (connection_id, event_key) DO NOTHING",
            &[
                &org_id,
                &comp_id,
                &conn_id,
                &provider,
                &http_method,
                &event_key,
                &payload_json,
            ],
        )
        .await
        .context("enqueue mobile-money webhook")?;
    Ok(inserted == 1)
}

pub async fn claim_webhook(pool: &Pool, lease_token: &str) -> Result<Option<WebhookLease>> {
    let client = pool.get().await?;
    let row = client
        .query_opt(
            "WITH next_row AS ( \
                SELECT id FROM lumiere_payments.webhook_inbox \
                WHERE state IN ('pending', 'retry') AND next_attempt_at <= now() \
                   OR (state = 'processing' AND lease_until < now()) \
                ORDER BY next_attempt_at ASC, id ASC \
                LIMIT 1 \
                FOR UPDATE SKIP LOCKED \
             ) \
             UPDATE lumiere_payments.webhook_inbox AS w \
             SET state = 'processing', \
                 attempts = w.attempts + 1, \
                 lease_token = $1, \
                 lease_until = now() + interval '60 seconds', \
                 updated_at = now() \
             FROM next_row \
             WHERE w.id = next_row.id \
             RETURNING w.id, w.organization_id, w.company_id, w.connection_id, w.provider, w.event_key, w.payload_json",
            &[&lease_token],
        )
        .await
        .context("claim mobile-money webhook")?;
    match row {
        Some(r) => Ok(Some(WebhookLease {
            id: r.get(0),
            organization_id: u64::try_from(r.get::<_, i64>(1))?,
            company_id: u64::try_from(r.get::<_, i64>(2))?,
            connection_id: u64::try_from(r.get::<_, i64>(3))?,
            provider: r.get(4),
            event_key: r.get(5),
            payload_json: r.get(6),
            lease_token: lease_token.to_string(),
        })),
        None => Ok(None),
    }
}

pub async fn finish_webhook(
    pool: &Pool,
    lease: &WebhookLease,
    outcome: InboxOutcome,
    reason_code: &str,
) -> Result<()> {
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    let next_delay_secs: i64 = match outcome {
        InboxOutcome::Retry => 30,
        InboxOutcome::Processed | InboxOutcome::Quarantined => 0,
    };
    tx.execute(
        "UPDATE lumiere_payments.webhook_inbox \
         SET state = $2, reason_code = $3, lease_token = NULL, lease_until = NULL, \
             next_attempt_at = now() + make_interval(secs => $4), updated_at = now() \
         WHERE id = $1 AND lease_token = $5",
        &[
            &lease.id,
            &outcome.as_str(),
            &reason_code,
            &(next_delay_secs as f64),
            &lease.lease_token,
        ],
    )
    .await?;
    tx.execute(
        "INSERT INTO lumiere_payments.webhook_attempt (inbox_id, lease_token, outcome, reason_code) \
         VALUES ($1, $2, $3, $4)",
        &[&lease.id, &lease.lease_token, &outcome.as_str(), &reason_code],
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn enqueue_poll(
    pool: &Pool,
    intent_id: u64,
    intent_key: &str,
    organization_id: u64,
    company_id: u64,
    connection_id: u64,
    credentials_reference: &str,
    provider: &str,
    environment: &str,
    target_environment: &str,
    expected_amount_text: &str,
    expected_currency_code: &str,
    initial_delay_secs: f64,
    ttl_hours: f64,
) -> Result<()> {
    let client = pool.get().await?;
    let i_id = i64::try_from(intent_id)?;
    let o_id = i64::try_from(organization_id)?;
    let c_id = i64::try_from(company_id)?;
    let conn_id = i64::try_from(connection_id)?;
    client
        .execute(
            "INSERT INTO lumiere_payments.poll_schedule \
             (intent_id, intent_key, organization_id, company_id, connection_id, credentials_reference, \
              provider, environment, target_environment, expected_amount_text, expected_currency_code, \
              next_poll_at, expires_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, \
                     now() + make_interval(secs => $12), now() + make_interval(hours => $13)) \
             ON CONFLICT (intent_id) DO NOTHING",
            &[
                &i_id,
                &intent_key,
                &o_id,
                &c_id,
                &conn_id,
                &credentials_reference,
                &provider,
                &environment,
                &target_environment,
                &expected_amount_text,
                &expected_currency_code,
                &initial_delay_secs,
                &ttl_hours,
            ],
        )
        .await
        .context("enqueue mobile-money poll schedule")?;
    Ok(())
}

pub async fn claim_poll(pool: &Pool, lease_token: &str) -> Result<Option<PollLease>> {
    let client = pool.get().await?;
    let row = client
        .query_opt(
            "WITH next_row AS ( \
                SELECT intent_id FROM lumiere_payments.poll_schedule \
                WHERE state = 'active' AND next_poll_at <= now() \
                  AND (lease_until IS NULL OR lease_until < now()) \
                ORDER BY next_poll_at ASC, intent_id ASC \
                LIMIT 1 \
                FOR UPDATE SKIP LOCKED \
             ) \
             UPDATE lumiere_payments.poll_schedule AS p \
             SET attempts = p.attempts + 1, \
                 lease_token = $1, \
                 lease_until = now() + interval '60 seconds', \
                 last_polled_at = now(), \
                 updated_at = now() \
             FROM next_row \
             WHERE p.intent_id = next_row.intent_id \
             RETURNING p.intent_id, p.intent_key, p.organization_id, p.company_id, p.connection_id, \
                       p.credentials_reference, p.provider, p.environment, p.target_environment, \
                       p.expected_amount_text, p.expected_currency_code, p.attempts, (now() > p.expires_at)",
            &[&lease_token],
        )
        .await
        .context("claim mobile-money poll")?;
    match row {
        Some(r) => Ok(Some(PollLease {
            intent_id: u64::try_from(r.get::<_, i64>(0))?,
            intent_key: r.get(1),
            organization_id: u64::try_from(r.get::<_, i64>(2))?,
            company_id: u64::try_from(r.get::<_, i64>(3))?,
            connection_id: u64::try_from(r.get::<_, i64>(4))?,
            credentials_reference: r.get(5),
            provider: r.get(6),
            environment: r.get(7),
            target_environment: r.get(8),
            expected_amount_text: r.get(9),
            expected_currency_code: r.get(10),
            attempts: r.get(11),
            expired: r.get(12),
            lease_token: lease_token.to_string(),
        })),
        None => Ok(None),
    }
}

pub async fn find_poll_by_intent_key(
    pool: &Pool,
    connection_id: u64,
    intent_key: &str,
) -> Result<Option<PollLease>> {
    let client = pool.get().await?;
    let conn_id = i64::try_from(connection_id)?;
    let row = client
        .query_opt(
            "SELECT intent_id, intent_key, organization_id, company_id, connection_id, \
                    credentials_reference, provider, environment, target_environment, \
                    expected_amount_text, expected_currency_code, attempts, (now() > expires_at) \
             FROM lumiere_payments.poll_schedule \
             WHERE connection_id = $1 AND intent_key = $2 AND state = 'active'",
            &[&conn_id, &intent_key],
        )
        .await
        .context("find poll by intent_key")?;
    match row {
        Some(r) => Ok(Some(PollLease {
            intent_id: u64::try_from(r.get::<_, i64>(0))?,
            intent_key: r.get(1),
            organization_id: u64::try_from(r.get::<_, i64>(2))?,
            company_id: u64::try_from(r.get::<_, i64>(3))?,
            connection_id: u64::try_from(r.get::<_, i64>(4))?,
            credentials_reference: r.get(5),
            provider: r.get(6),
            environment: r.get(7),
            target_environment: r.get(8),
            expected_amount_text: r.get(9),
            expected_currency_code: r.get(10),
            attempts: r.get(11),
            expired: r.get(12),
            lease_token: String::new(),
        })),
        None => Ok(None),
    }
}

/// Exponential backoff sequence in seconds: 10, 30, 60, 180, 600, 1800.
#[must_use]
pub fn poll_backoff_secs(attempts: i32) -> f64 {
    match attempts {
        ..=1 => 10.0,
        2 => 30.0,
        3 => 60.0,
        4 => 180.0,
        5 => 600.0,
        _ => 1800.0,
    }
}

pub async fn reschedule_poll(pool: &Pool, intent_id: u64, delay_secs: f64) -> Result<()> {
    let client = pool.get().await?;
    let i_id = i64::try_from(intent_id)?;
    client
        .execute(
            "UPDATE lumiere_payments.poll_schedule \
             SET lease_token = NULL, lease_until = NULL, \
                 next_poll_at = now() + make_interval(secs => $2), updated_at = now() \
             WHERE intent_id = $1 AND state = 'active'",
            &[&i_id, &delay_secs],
        )
        .await?;
    Ok(())
}

pub async fn complete_poll(pool: &Pool, intent_id: u64) -> Result<()> {
    let client = pool.get().await?;
    let i_id = i64::try_from(intent_id)?;
    client
        .execute(
            "UPDATE lumiere_payments.poll_schedule \
             SET state = 'done', lease_token = NULL, lease_until = NULL, updated_at = now() \
             WHERE intent_id = $1",
            &[&i_id],
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_is_monotonic_and_capped() {
        assert_eq!(poll_backoff_secs(0), 10.0);
        assert_eq!(poll_backoff_secs(1), 10.0);
        assert_eq!(poll_backoff_secs(2), 30.0);
        assert_eq!(poll_backoff_secs(3), 60.0);
        assert_eq!(poll_backoff_secs(4), 180.0);
        assert_eq!(poll_backoff_secs(5), 600.0);
        assert_eq!(poll_backoff_secs(99), 1800.0);
    }

    #[test]
    fn migration_checksum_is_stable_and_hex() {
        let sum = checksum(MIGRATIONS[0].1);
        assert_eq!(sum.len(), 64);
        assert_eq!(sum, checksum(MIGRATIONS[0].1));
    }
}
