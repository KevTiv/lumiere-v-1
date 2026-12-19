use super::{invalid, settlement::MAX_MINOR, source::Source, stale, ApiError, Register, Scope};
use crate::work_store::db_error;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_postgres::{Client, Transaction};

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Submit,
    Correct,
    Review,
    Attach,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Command {
    action: Action,
    expected_revision: i32,
    expected_actor: String,
    code: String,
    decimals: u32,
    currency_id: String,
    opening_minor: i64,
    order_count: u32,
    entries: Option<Entries>,
    reason: Option<String>,
    import_token: Option<String>,
    import_revision: Option<i32>,
}

impl Command {
    pub fn is_review(&self) -> bool {
        self.action == Action::Review
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Entries {
    counted_minor: i64,
    receipts_minor: i64,
    added_minor: i64,
    removed_minor: i64,
    from_payments: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    currency_id: String,
    code: String,
    decimals: u32,
    order_count: u32,
    opening_minor: i64,
    entries: Entries,
    expected_minor: i64,
    variance_minor: i64,
}

fn calculate(till: &Register, entries: Entries) -> Result<Snapshot, ApiError> {
    if ![
        entries.counted_minor,
        entries.added_minor,
        entries.removed_minor,
    ]
    .iter()
    .all(|v| (0..=MAX_MINOR).contains(v))
        || entries.receipts_minor.unsigned_abs() > MAX_MINOR as u64
    {
        return Err(invalid());
    }
    if entries.from_payments.then_some(entries.receipts_minor) != till.net_cash {
        return Err(stale());
    }
    // Four bounded JS-safe integers fit in i64, including a signed net refund.
    let expected =
        till.opening_minor + entries.receipts_minor + entries.added_minor - entries.removed_minor;
    if !(0..=MAX_MINOR).contains(&expected) {
        return Err(invalid());
    }
    Ok(Snapshot {
        currency_id: till.currency_id.to_string(),
        code: till.code.clone(),
        decimals: till.decimals,
        opening_minor: till.opening_minor,
        order_count: till.order_count,
        expected_minor: expected,
        variance_minor: entries.counted_minor - expected,
        entries,
    })
}

pub(super) async fn read(client: &Client, scope: &Scope, id: u64) -> Result<Vec<Value>, ApiError> {
    // Preserve actor and receipt presence without exposing inbox details to POS-only readers.
    let events = client
        .query(
            "SELECT revision, action, actor_id, reason, snapshot, source_message_id IS NOT NULL,
           to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
         FROM work.register_reports
         WHERE organization_id = $1 AND company_id = $2 AND session_id = $3 AND config_id = $4
         ORDER BY revision DESC",
            &[
                &scope.organization_id.to_string(),
                &scope.company_id.to_string(),
                &id.to_string(),
                &scope.config_id.to_string(),
            ],
        )
        .await
        .map_err(db_error)?;
    Ok(events
        .iter()
        .map(|row| {
            json!({
                "revision":row.get::<_, i32>(0), "action":row.get::<_, String>(1),
                "actorId":row.get::<_, String>(2), "reason":row.get::<_, Option<String>>(3),
                "snapshot":row.get::<_, Value>(4), "linkedWhatsApp":row.get::<_, bool>(5),
                "recordedAt":row.get::<_, String>(6),
            })
        })
        .collect())
}

pub(super) async fn append(
    tx: &Transaction<'_>,
    scope: &Scope,
    till: &Register,
    actor: &str,
    source: Option<&Source>,
    request: Command,
) -> Result<i32, ApiError> {
    if request.expected_actor != actor
        || request.code != till.code
        || request.decimals != till.decimals
        || request.currency_id != till.currency_id.to_string()
        || request.opening_minor != till.opening_minor
        || request.order_count != till.order_count
        || request.expected_revision < 0
    {
        return Err(stale());
    }
    let org = scope.organization_id.to_string();
    let company = scope.company_id.to_string();
    let session = till.session_id.to_string();
    let config = scope.config_id.to_string();
    let reason = request
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if reason.is_some_and(|s| s.chars().count() > 500 || s.contains('\0'))
        || (request.action == Action::Correct && reason.is_none())
    {
        return Err(ApiError::Unprocessable(
            "Enter a correction reason of up to 500 characters".into(),
        ));
    }
    if scope.message_id.map(|id| id.to_string()).as_deref() != source.map(|s| s.id.as_str()) {
        return Err(super::forbidden());
    }
    let import = source.and_then(|s| s.imported.as_ref());
    if request.import_revision != import.map(|i| i.revision)
        || request.import_token.as_deref() != import.map(|i| i.token.as_str())
        || import.is_some_and(|i| {
            i.already_linked
                || request
                    .entries
                    .as_ref()
                    .is_some_and(|e| e.counted_minor != i.counted_minor)
        })
    {
        return Err(stale());
    }
    let provider_source = source.filter(|s| s.provider_id.is_some());
    // Same signed message cannot seed two different drawers, including concurrent submissions.
    if let Some(source) = provider_source {
        let lock = format!("register-source/{org}/{company}/{}", source.id);
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            &[&lock],
        )
        .await
        .map_err(db_error)?;
        // The user may revoke group access while the POS queries are in flight.
        // Lock the active grant through commit so a revoked source cannot be attached.
        if let Some(super::source::MessageId::Group(message)) = scope.message_id {
            tx.query_opt(
                "SELECT m.id FROM work.meta_group_message m JOIN work.meta_group_access a ON a.id=m.grant_id
                 WHERE a.organization_id=$1 AND a.company_id=$2 AND a.disabled_at IS NULL
                   AND m.id=$3 AND m.provider_message_id=$4 AND m.sent_at>=a.enabled_at FOR SHARE OF a, m",
                &[&org,&company,&message,&source.provider_id],
            ).await.map_err(db_error)?.ok_or_else(super::forbidden)?;
        }
        if tx.query_opt(
            "SELECT 1 FROM work.register_reports WHERE organization_id=$1 AND company_id=$2 AND source_message_id=$3 AND session_id<>$4 LIMIT 1",
            &[&org, &company, &source.id, &session],
        ).await.map_err(db_error)?.is_some() {
            return Err(ApiError::Conflict("Message already linked to a different register session".into()));
        }
    }
    let latest = tx
        .query_opt(
            "SELECT revision, action, config_id, snapshot, source_message_id, source_provider_id
         FROM work.register_reports WHERE organization_id=$1 AND company_id=$2 AND session_id=$3
         ORDER BY revision DESC LIMIT 1",
            &[&org, &company, &session],
        )
        .await
        .map_err(db_error)?;
    if latest.as_ref().map_or(0, |row| row.get::<_, i32>(0)) != request.expected_revision
        || latest
            .as_ref()
            .is_some_and(|row| row.get::<_, &str>(2) != config)
    {
        return Err(stale());
    }
    if request.action == Action::Attach {
        if !till.closed || request.entries.is_some() || request.reason.is_some() {
            return Err(stale());
        }
        let import = import.ok_or_else(super::forbidden)?;
        super::imported::attach(tx, scope, till, actor, import, None).await?;
        // Historical evidence does not supersede the closed session's report.
        return Ok(request.expected_revision);
    }
    if (request.action == Action::Submit) != latest.is_none() {
        return Err(stale());
    }
    let (action, snapshot, source_id, provider_id) = if request.is_review() {
        let latest = latest.as_ref().ok_or_else(stale)?;
        if latest.get::<_, &str>(1) == "review" || request.entries.is_some() || source.is_some() {
            return Err(stale());
        }
        let value: Value = latest.get(3);
        let saved: Snapshot = serde_json::from_value(value.clone()).map_err(ApiError::internal)?;
        if saved.order_count != till.order_count
            || saved.currency_id != request.currency_id
            || saved.opening_minor != till.opening_minor
            || saved.decimals != till.decimals
            || saved.code != till.code
            || till
                .net_cash
                .is_some_and(|n| n != saved.entries.receipts_minor)
        {
            return Err(stale());
        }
        (
            "review",
            value,
            latest.get::<_, Option<&str>>(4),
            latest.get::<_, Option<&str>>(5),
        )
    } else {
        if !till.open {
            return Err(stale());
        }
        let snapshot = calculate(till, request.entries.ok_or_else(invalid)?)?;
        let action = if request.action == Action::Submit {
            "submit"
        } else {
            "correct"
        };
        (
            action,
            serde_json::to_value(snapshot).map_err(ApiError::internal)?,
            provider_source.map(|s| s.id.as_str()),
            provider_source.and_then(|s| s.provider_id.as_deref()),
        )
    };
    let revision = request.expected_revision.checked_add(1).ok_or_else(stale)?;
    let written = tx.execute(
        "INSERT INTO work.register_reports
         (organization_id, company_id, session_id, config_id, revision, action, actor_id, reason, source_message_id, source_provider_id, snapshot)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (organization_id, company_id, session_id, revision) DO NOTHING",
        &[&org, &company, &session, &config, &revision, &action, &actor, &reason, &source_id, &provider_id, &snapshot]
    ).await.map_err(db_error)?;
    if written != 1 {
        return Err(stale());
    }
    if let Some(import) = import {
        super::imported::attach(tx, scope, till, actor, import, Some(revision)).await?;
    }
    Ok(revision)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn till() -> Register {
        Register {
            session_id: 1,
            currency_id: 2,
            code: "RWF".into(),
            decimals: 0,
            opening_minor: 50000,
            order_count: 1,
            order_ids: vec![8],
            method_ids: vec![3],
            open: true,
            closed: false,
            opener: true,
            net_cash: Some(460000),
        }
    }

    fn command(action: Action, revision: i32) -> Command {
        let entries = (action != Action::Review).then_some(Entries {
            counted_minor: 485000,
            receipts_minor: 460000,
            added_minor: 10000,
            removed_minor: 30000,
            from_payments: true,
        });
        Command {
            expected_actor: if action == Action::Review {
                "reviewer"
            } else {
                "manager"
            }
            .into(),
            code: "RWF".into(),
            decimals: 0,
            action,
            expected_revision: revision,
            currency_id: "2".into(),
            opening_minor: 50000,
            order_count: 1,
            entries,
            reason: None,
            import_token: None,
            import_revision: None,
        }
    }

    #[test]
    fn cannot_claim_a_different_settlement_or_overflow_the_drawer() {
        let mut entries = command(Action::Submit, 0).entries.unwrap();
        entries.receipts_minor = 1;
        assert!(matches!(
            calculate(&till(), entries),
            Err(ApiError::Conflict(_))
        ));
        let mut entries = command(Action::Submit, 0).entries.unwrap();
        entries.added_minor = i64::MAX;
        assert!(matches!(
            calculate(&till(), entries),
            Err(ApiError::Unprocessable(_))
        ));
    }

    #[tokio::test]
    async fn database_revisions_are_attributed_append_only_scoped_and_reviewed() {
        let Some(mut client) = crate::work_store::test_connection().await else {
            return;
        };
        let tx = client.transaction().await.unwrap();
        let mut scope = Scope {
            organization_id: rand::random::<u64>(),
            company_id: 6,
            config_id: 8,
            message_id: None,
        };
        let till = till();
        assert!(matches!(
            append(
                &tx,
                &scope,
                &till,
                "someone else",
                None,
                command(Action::Submit, 0)
            )
            .await,
            Err(ApiError::Conflict(_))
        ));
        let mut stale_currency = command(Action::Submit, 0);
        stale_currency.decimals = 2;
        assert!(matches!(
            append(&tx, &scope, &till, "manager", None, stale_currency).await,
            Err(ApiError::Conflict(_))
        ));
        assert_eq!(
            append(
                &tx,
                &scope,
                &till,
                "manager",
                None,
                command(Action::Submit, 0)
            )
            .await
            .unwrap(),
            1
        );
        assert!(matches!(
            append(
                &tx,
                &scope,
                &till,
                "manager",
                None,
                command(Action::Submit, 0)
            )
            .await,
            Err(ApiError::Conflict(_))
        ));
        assert!(matches!(
            append(
                &tx,
                &scope,
                &till,
                "manager",
                None,
                command(Action::Correct, 1)
            )
            .await,
            Err(ApiError::Unprocessable(_))
        ));
        let mut corrected = command(Action::Correct, 1);
        corrected.reason = Some("Recount".into());
        corrected.entries.as_mut().unwrap().counted_minor = 490000;
        assert_eq!(
            append(&tx, &scope, &till, "manager", None, corrected)
                .await
                .unwrap(),
            2
        );
        assert!(matches!(
            append(
                &tx,
                &scope,
                &till,
                "reviewer",
                None,
                command(Action::Review, 1)
            )
            .await,
            Err(ApiError::Conflict(_))
        ));
        assert_eq!(
            append(
                &tx,
                &scope,
                &till,
                "reviewer",
                None,
                command(Action::Review, 2)
            )
            .await
            .unwrap(),
            3
        );
        assert!(matches!(
            append(
                &tx,
                &scope,
                &till,
                "reviewer",
                None,
                command(Action::Review, 3)
            )
            .await,
            Err(ApiError::Conflict(_))
        ));
        let events = read(tx.client(), &scope, 1).await.unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0]["actorId"], "reviewer");
        assert_eq!(events[0]["snapshot"], events[1]["snapshot"]);
        assert_eq!(events[1]["reason"], "Recount");
        assert_eq!(events[1]["snapshot"]["varianceMinor"], 0);
        assert_eq!(events[2]["snapshot"]["varianceMinor"], -5000);
        scope.company_id = 7;
        assert!(read(tx.client(), &scope, 1).await.unwrap().is_empty());
        tx.rollback().await.unwrap();
    }
}
