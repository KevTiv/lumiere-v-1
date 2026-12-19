//! Durable receipt queue. The row lease covers asynchronous scanning and OCR,
//! never a database transaction. Worker results cannot edit an ERP proposal.
use crate::{
    error::ApiError,
    trusted_context::opaque_correlation_id,
    work_store::{connection, db_error},
};
use std::time::Duration;
use tokio_postgres::Client;

mod ocr;
mod scan;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Verdict {
    Clean,
    Infected,
    Invalid,
    Unavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OcrError {
    Unavailable,
    Invalid,
}

struct Job {
    id: i64,
    lease: String,
    bytes: Vec<u8>,
    mime: String,
    digest: Vec<u8>,
    requested: bool,
}

const CLAIM: &str = "
    WITH picked AS (
        SELECT id FROM work.whatsapp_history
        WHERE file_data IS NOT NULL AND inspection_after <= statement_timestamp()
          AND (inspection_until IS NULL OR inspection_until <= statement_timestamp())
        ORDER BY inspection_after, id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE work.whatsapp_history h SET inspection_lease=$1,
        inspection_until=clock_timestamp()+interval '2 minutes'
    FROM picked WHERE h.id=picked.id
    RETURNING h.id,file_data,file_mime,sha256(file_data),
        (status='pending' AND ocr_status IN ('pending','unavailable')
         AND ocr_requested_by IS NOT NULL AND scan_digest=sha256(file_data)) IS TRUE";

async fn claim(db: &Client) -> Result<Option<Job>, ApiError> {
    let lease = opaque_correlation_id();
    Ok(db
        .query_opt(CLAIM, &[&lease])
        .await
        .map_err(db_error)?
        .map(|row| Job {
            id: row.get(0),
            lease,
            bytes: row.get(1),
            mime: row.get(2),
            digest: row.get(3),
            requested: row.get(4),
        }))
}

// Successful inspections stay fresh for seven days. Start renewal a day
// early. Retry transient errors after 1, 5, 15 and then every 60 minutes.
// A repeated scan of identical bytes need not rerun an already completed OCR.
const SAVE: &str = "
    UPDATE work.whatsapp_history SET
        scan_status=$4, scan_digest=$3, scanned_at=clock_timestamp(),
        ocr_status=CASE
          WHEN scan_digest IS DISTINCT FROM $3 OR $4 IN ('infected','invalid') THEN 'off'
          WHEN status<>'pending' AND ocr_status IN ('pending','unavailable') THEN 'off'
          ELSE coalesce($5,ocr_status) END,
        ocr_text=CASE
          WHEN scan_digest IS DISTINCT FROM $3 OR $4 IN ('infected','invalid') THEN NULL
          WHEN status='pending' AND $5 IS NOT NULL THEN $6
          ELSE ocr_text END,
        inspection_attempts=CASE WHEN $7 THEN least(inspection_attempts+1, 4) ELSE 0 END,
        inspection_after=CASE
          WHEN $7 THEN clock_timestamp()+make_interval(mins=>CASE inspection_attempts
            WHEN 0 THEN 1 WHEN 1 THEN 5 WHEN 2 THEN 15 ELSE 60 END)
          WHEN $4='clean' THEN clock_timestamp()+interval '6 days'
          ELSE NULL END,
        inspection_lease=NULL, inspection_until=NULL
    WHERE id=$1 AND inspection_lease=$2 AND inspection_until>clock_timestamp()
      AND sha256(file_data)=$3 AND file_mime=$8";

async fn save(
    db: &Client,
    job: &Job,
    verdict: Verdict,
    recognized: Option<Result<String, OcrError>>,
) -> Result<bool, ApiError> {
    let scan = match verdict {
        Verdict::Clean => "clean",
        Verdict::Infected => "infected",
        Verdict::Invalid => "invalid",
        Verdict::Unavailable => "unavailable",
    };
    let (ocr, text) = match recognized {
        _ if !job.requested || verdict != Verdict::Clean => (None, None),
        Some(Ok(s)) if s.trim().is_empty() => (Some("empty"), None),
        Some(Ok(s)) => (Some("ready"), Some(s)),
        Some(Err(OcrError::Invalid)) => (Some("invalid"), None),
        Some(Err(OcrError::Unavailable)) | None => (Some("unavailable"), None),
    };
    let retry = verdict == Verdict::Unavailable || ocr == Some("unavailable");
    let changed = db
        .execute(
            SAVE,
            &[
                &job.id,
                &job.lease,
                &job.digest,
                &scan,
                &ocr,
                &text,
                &retry,
                &job.mime,
            ],
        )
        .await
        .map_err(db_error)?;
    if changed == 1 {
        tracing::info!(scan, ocr, "receipt inspection completed");
    }
    Ok(changed == 1)
}

async fn inspect() -> Result<bool, ApiError> {
    let Some(job) = claim(&**connection().await?).await? else {
        return Ok(false);
    };
    let verdict = scan::scan(&job.bytes, &job.mime).await;
    let recognized = if job.requested && verdict == Verdict::Clean {
        Some(ocr::recognize(&job.bytes, &job.mime).await)
    } else {
        None
    };
    if !save(&**connection().await?, &job, verdict, recognized).await? {
        tracing::warn!("receipt inspection lease expired or evidence changed");
    }
    Ok(true)
}

pub(super) async fn run(once: bool) -> anyhow::Result<()> {
    anyhow::ensure!(
        std::env::var("LUMIERE_RECEIPT_CLAMD_ADDR").is_ok_and(|s| !s.trim().is_empty()),
        "configure LUMIERE_RECEIPT_CLAMD_ADDR to run receipt-worker"
    );
    loop {
        let processed = inspect().await?;
        if once {
            return Ok(());
        }
        if !processed {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn inspection_lease_guards_the_source_and_reclaims_crashed_jobs() {
        let Some(mut conn) = crate::work_store::test_connection().await else {
            return;
        };
        let tx = conn.transaction().await.unwrap();
        let db = tx.client();
        let id:i64 = db.query_one(
          "INSERT INTO work.whatsapp_history
           (organization_id,company_id,source,source_key,fingerprint,sender,original_time,body,
            occurrence,date_order,imported_by,proposal,file_name,file_mime,file_data,inspection_after)
           VALUES ('999001','8','a','a','f','s','t','body',1,'DMY','actor','{}','sample.png',
                    'image/png','original','-infinity') RETURNING id", &[]).await.unwrap().get(0);
        let first = claim(db).await.unwrap().unwrap();
        assert_eq!(first.id, id);
        assert!(!first.requested);
        assert!(claim(db).await.unwrap().is_none_or(|other| other.id != id));
        db.execute(
            "UPDATE work.whatsapp_history SET inspection_until=now() WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
        let second = claim(db).await.unwrap().unwrap();
        assert_ne!(first.lease, second.lease);
        assert!(!save(db, &first, Verdict::Clean, None).await.unwrap());
        assert!(save(db, &second, Verdict::Unavailable, None).await.unwrap());
        let res = db
            .query_one(
                "SELECT scan_status,inspection_after>now() FROM work.whatsapp_history WHERE id=$1",
                &[&id],
            )
            .await
            .unwrap();
        assert_eq!(res.get::<_, &str>(0), "unavailable");
        assert!(res.get::<_, bool>(1));
        db.execute(
            "UPDATE work.whatsapp_history SET inspection_after='-infinity' WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
        let job = claim(db).await.unwrap().unwrap();
        assert!(save(db, &job, Verdict::Clean, None).await.unwrap());
        db.execute("UPDATE work.whatsapp_history SET inspection_after='-infinity',ocr_status='pending',ocr_requested_by='actor' WHERE id=$1",&[&id]).await.unwrap();
        let ocr_job = claim(db).await.unwrap().unwrap();
        assert!(ocr_job.requested);
        assert!(
            save(db, &ocr_job, Verdict::Clean, Some(Ok("TOTAL 200".into())))
                .await
                .unwrap()
        );
        let row = db
            .query_one(
                "SELECT ocr_text,ocr_status,revision FROM work.whatsapp_history WHERE id=$1",
                &[&id],
            )
            .await
            .unwrap();
        assert_eq!(row.get::<_, &str>(0), "TOTAL 200");
        assert_eq!(row.get::<_, &str>(1), "ready");
        assert_eq!(row.get::<_, i32>(2), 1);
        db.execute(
            "UPDATE work.whatsapp_history SET inspection_after='-infinity' WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
        let rescan = claim(db).await.unwrap().unwrap();
        db.execute(
            "UPDATE work.whatsapp_history SET file_data='changed' WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
        assert!(!save(db, &rescan, Verdict::Clean, None).await.unwrap());
        db.execute(
            "UPDATE work.whatsapp_history SET inspection_until=now() WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
        let last = claim(db).await.unwrap().unwrap();
        assert!(save(db, &last, Verdict::Infected, None).await.unwrap());
        let row=db.query_one("SELECT scan_status,ocr_text IS NULL,inspection_after IS NULL FROM work.whatsapp_history WHERE id=$1",&[&id]).await.unwrap();
        assert_eq!(row.get::<_, &str>(0), "infected");
        assert!(row.get::<_, bool>(1) && row.get::<_, bool>(2));
        tx.rollback().await.unwrap();
    }
}
