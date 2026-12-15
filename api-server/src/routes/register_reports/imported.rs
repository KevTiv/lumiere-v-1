//! Approved import rows are evidence claimed by a user, never a provider receipt.
use super::{forbidden, invalid, settlement, source::Source, stale, ApiError, Register, Scope};
use crate::{routes::whatsapp_history, work_store::db_error};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio_postgres::{Client, Transaction};

#[derive(Deserialize, Serialize)]
pub(super) struct Proposal {
    amount: String,
    currency: String,
    date: String,
    store: String,
    reference: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    revision: i32,
    applied_id: Option<String>,
    source: String,
    timestamp: String,
    sender: String,
    text: String,
    proposal: Proposal,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Approved {
    #[serde(skip)]
    id: i64,
    pub revision: i32,
    source: String,
    timestamp: String,
    proposal: Proposal,
    pub counted_minor: i64,
    pub already_linked: bool,
    pub token: String,
}

pub(super) fn preview(id: i64, data: Value, till: &Register) -> Result<Source, ApiError> {
    // Bind the browser confirmation to this exact approved proposal and original.
    // Neither the preview nor its token is stored in the register tables.
    let token = hex::encode(Sha256::digest(
        serde_json::to_vec(&data).map_err(ApiError::internal)?,
    ));
    let row: Item = serde_json::from_value(data).map_err(|_| forbidden())?;
    if row.revision <= 0 || row.id != id.to_string() || row.text.trim().is_empty() {
        return Err(forbidden());
    }
    if row
        .applied_id
        .as_ref()
        .is_some_and(|session| session != &till.session_id.to_string())
    {
        return Err(stale());
    }
    let amount = &row.proposal.amount;
    if row.proposal.currency != till.code
        || amount.len() > 32
        || amount.ends_with('.')
        || !amount.as_bytes().first().is_some_and(u8::is_ascii_digit)
    {
        return Err(invalid());
    }
    let counted_minor = settlement::minor_text(amount, till.decimals).ok_or_else(invalid)?;
    Ok(Source {
        id: format!("history-{id}"),
        provider_id: None,
        body: row.text,
        contact: row.sender,
        imported: Some(Approved {
            id,
            revision: row.revision,
            source: row.source,
            timestamp: row.timestamp,
            proposal: row.proposal,
            already_linked: row.applied_id.is_some(),
            counted_minor,
            token,
        }),
    })
}

pub(super) async fn attach(
    tx: &Transaction<'_>,
    scope: &Scope,
    till: &Register,
    actor: &str,
    import: &Approved,
    revision: Option<i32>,
) -> Result<(), ApiError> {
    let written = tx
        .execute(
            "INSERT INTO work.register_imports (organization_id,company_id,config_id,session_id,
         history_item_id,report_revision,actor_id,counted_minor,currency_code,decimals)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (organization_id,company_id,history_item_id) DO NOTHING",
            &[
                &scope.organization_id.to_string(),
                &scope.company_id.to_string(),
                &scope.config_id.to_string(),
                &till.session_id.to_string(),
                &import.id,
                &revision,
                &actor,
                &import.counted_minor,
                &till.code,
                &(till.decimals as i32),
            ],
        )
        .await
        .map_err(db_error)?;
    if written != 1 {
        return Err(stale());
    }
    whatsapp_history::record_pos(
        tx,
        scope.organization_id,
        scope.company_id,
        import.id,
        actor,
        till.session_id,
        import.revision,
    )
    .await
}

pub(super) async fn read(
    client: &Client,
    scope: &Scope,
    session: u64,
) -> Result<Vec<Value>, ApiError> {
    let rows = client
        .query(
            "SELECT report_revision,actor_id,counted_minor,currency_code,decimals,
         to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
         FROM work.register_imports
         WHERE organization_id=$1 AND company_id=$2 AND session_id=$3 AND config_id=$4
         ORDER BY recorded_at DESC",
            &[
                &scope.organization_id.to_string(),
                &scope.company_id.to_string(),
                &session.to_string(),
                &scope.config_id.to_string(),
            ],
        )
        .await
        .map_err(db_error)?;
    Ok(rows
        .iter()
        .map(|row| {
            json!({
                "revision":row.get::<_,Option<i32>>(0), "actorId":row.get::<_,String>(1),
                "countedMinor":row.get::<_,i64>(2), "code":row.get::<_,String>(3),
                "decimals":row.get::<_,i32>(4), "recordedAt":row.get::<_,String>(5),
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn register() -> Register {
        Register {
            session_id: 7,
            currency_id: 2,
            code: "RWF".into(),
            decimals: 0,
            opening_minor: 50000,
            order_count: 1,
            order_ids: vec![8],
            method_ids: vec![3],
            open: false,
            closed: true,
            opener: false,
            net_cash: None,
        }
    }

    fn item() -> Value {
        json!({
            "id":"45", "revision":3, "source":"Managers", "sender":"Unverified person", "text":"private history",
            "timestamp":"2026-03-19", "appliedId":null,
            "proposal":{"amount":"485000", "currency":"RWF", "date":"2026-03-19", "store":"Kigali", "reference":"Till 2"}
        })
    }

    #[test]
    fn imports_need_exact_reviewed_counts_and_never_claim_a_provider_id() {
        let till = register();
        let approved = preview(45, item(), &till).unwrap();
        assert_eq!(approved.id, "history-45");
        assert!(approved.provider_id.is_none());
        let approved = approved.imported.unwrap();
        assert_eq!(approved.counted_minor, 485000);
        assert!(!approved.already_linked);
        assert!(preview(48, item(), &till).is_err());
        for amount in [
            "00.5",
            "-1",
            "1e2",
            "-0",
            "485,000",
            "999999999999999999999",
        ] {
            let mut row = item();
            row["proposal"]["amount"] = json!(amount);
            assert!(preview(45, row, &till).is_err(), "{amount}");
        }
        let mut row = item();
        row["revision"] = json!(0);
        assert!(preview(45, row, &till).is_err());
        let mut row = item();
        row["revision"] = json!(4);
        assert_ne!(
            preview(45, row, &till).unwrap().imported.unwrap().token,
            approved.token
        );
        let mut row = item();
        row["proposal"]["currency"] = json!("USD");
        assert!(preview(45, row, &till).is_err());
        let mut row = item();
        row["proposal"]["store"] = json!("Changed");
        assert_ne!(
            preview(45, row, &till).unwrap().imported.unwrap().token,
            approved.token
        );
        let mut row = item();
        row["appliedId"] = json!("6");
        assert!(preview(45, row.clone(), &till).is_err());
        row["appliedId"] = json!("7");
        assert!(
            preview(45, row, &till)
                .unwrap()
                .imported
                .unwrap()
                .already_linked
        );
    }

    #[tokio::test]
    async fn save_and_historical_attachment_share_the_import_transaction() {
        use super::super::{history, source::MessageId};
        let Some(mut client) = crate::work_store::test_connection().await else {
            return;
        };
        let mut tx = client.transaction().await.unwrap();
        let org = rand::random::<u64>();
        for open in [true, false] {
            let mut till = register();
            till.open = open;
            till.closed = !open;
            till.session_id = if open { 7 } else { 8 };
            let mut row = item();
            row["proposal"] = json!({
                "module":"pos","title":"Count at close","date":"2026-03-19","time":"19:00",
                "amount":"485000","currency":"RWF","quantity":"","item":"","store":"Kigali",
                "contactId":"","reference":"Till 2","notes":""
            });
            let id:i64=tx.query_one(
                "INSERT INTO work.whatsapp_history
                 (organization_id, company_id, source, source_key, fingerprint, sender, original_time, body,
                  occurrence, date_order, imported_by, revision, proposal, status, reviewed_by)
                 VALUES ($1,'3','Managers','managers',$2,'Unverified person','2026-03-19','private history',
                         1,'DMY','uploader',3,$3,'approved','reviewer') RETURNING id",
                &[&org.to_string(),&till.session_id.to_string(),&row["proposal"]]
            ).await.unwrap().get(0);
            let scope = Scope {
                organization_id: org,
                company_id: 3,
                config_id: 8,
                message_id: Some(MessageId::History(id)),
            };
            row["id"] = json!(id.to_string());
            let source = preview(id, row, &till).unwrap();
            let import = source.imported.as_ref().unwrap();
            let mut command = json!({
                "action":if open {"submit"} else {"attach"}, "expectedRevision":0,
                "expectedActor":"operator","code":"RWF","decimals":0,"currencyId":"2",
                "openingMinor":50000,"orderCount":1,"importRevision":3,"importToken":import.token
            });
            if open {
                command["entries"] = json!({
                    "countedMinor":485000,"receiptsMinor":435000,"addedMinor":0,
                    "removedMinor":0,"fromPayments":false
                });
            }
            let parse =
                |value: &Value| serde_json::from_value::<history::Command>(value.clone()).unwrap();
            let mut old = command.clone();
            old["importRevision"] = json!(2);
            assert!(matches!(
                history::append(&tx, &scope, &till, "operator", Some(&source), parse(&old)).await,
                Err(ApiError::Conflict(_))
            ));
            if open {
                let mut wrong = command.clone();
                wrong["entries"]["countedMinor"] = json!(10);
                assert!(matches!(
                    history::append(&tx, &scope, &till, "operator", Some(&source), parse(&wrong))
                        .await,
                    Err(ApiError::Conflict(_))
                ));
            }

            // A concurrent edit between the preview lookup and the final link must roll
            // back both inserts, even when a new POS revision was already written.
            let race = tx.transaction().await.unwrap();
            race.execute(
                "UPDATE work.whatsapp_history SET revision=4 WHERE id=$1",
                &[&id],
            )
            .await
            .unwrap();
            assert!(history::append(
                &race,
                &scope,
                &till,
                "operator",
                Some(&source),
                parse(&command)
            )
            .await
            .is_err());
            race.rollback().await.unwrap();
            assert!(read(tx.client(), &scope, till.session_id)
                .await
                .unwrap()
                .is_empty());
            assert!(history::read(tx.client(), &scope, till.session_id)
                .await
                .unwrap()
                .is_empty());
            let revision = history::append(
                &tx,
                &scope,
                &till,
                "operator",
                Some(&source),
                parse(&command),
            )
            .await
            .unwrap();
            assert_eq!(revision, if open { 1 } else { 0 });
            let applied = tx
                .query_one(
                    "SELECT status,applied_id FROM work.whatsapp_history WHERE id=$1",
                    &[&id],
                )
                .await
                .unwrap();
            assert_eq!(applied.get::<_, &str>(0), "applied");
            assert_eq!(applied.get::<_, String>(1), till.session_id.to_string());
            let evidence = read(tx.client(), &scope, till.session_id).await.unwrap();
            assert_eq!(evidence.len(), 1);
            assert_eq!(evidence[0]["countedMinor"], 485000);
            assert!(!evidence[0].to_string().contains(&source.body));
            assert!(!evidence[0].to_string().contains(&source.contact));
            let reports = history::read(tx.client(), &scope, till.session_id)
                .await
                .unwrap();
            assert_eq!(reports.len(), if open { 1 } else { 0 });
            if open {
                assert_eq!(reports[0]["linkedWhatsApp"], false);
            }
            till.open = false;
            till.closed = true;
            till.session_id = 9;
            command["action"] = json!("attach");
            command["entries"] = Value::Null;
            assert!(history::append(
                &tx,
                &scope,
                &till,
                "operator",
                Some(&source),
                parse(&command)
            )
            .await
            .is_err());
        }
        tx.rollback().await.unwrap();
    }
}
