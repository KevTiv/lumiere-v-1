use super::*;
use anyhow::{ensure, Result};

fn evidence() -> Result<Evidence> {
    let bytes = b"name,units\nCoffee,2\n";
    let doc = Document {
        document_id: "12".into(),
        version_id: "24".into(),
        checksum: hex::encode(Sha256::digest(bytes)),
    };
    let submission = Submission {
        company_id: 9001,
        request_id: doc.checksum[..32].to_owned(),
        conversation_key: "reviewed-source-v1:1:fixture".into(),
        files: vec![SourceFile {
            file_name: "test.csv".into(),
            content_base64: STANDARD.encode(bytes),
        }],
        initial_mode: Some(InitialMode::PrepareImport),
        preparation: None,
    };
    Ok(inspect(submission, &[doc])?)
}

fn original(evidence: &Evidence) -> SourceReference {
    SourceReference {
        file: "test.csv".into(),
        sha256: evidence.originals[0].sha256.clone(),
        row: 2,
        sheet: None,
        multi_worksheet: false,
        row_basis: RowBasis::SourceLine,
    }
}

fn revision(id: &str, revision: i32) -> Revision {
    Revision {
        item_id: id.into(),
        revision,
    }
}

#[test]
fn rejects_stale_partial_duplicate_and_unverified_coordinates() -> Result<()> {
    let saved = evidence()?;
    let source = original(&saved);
    let valid =
        |items: &[Revision], source| verify_rows(items, [("14".into(), 4, source)], &saved).is_ok();
    ensure!(valid(&[revision("14", 4)], source.clone()));
    ensure!(!valid(&[], source.clone()));
    ensure!(!valid(&[revision("14", 3)], source.clone()));
    for id in ["14", "15"] {
        ensure!(!valid(
            &[revision("14", 4), revision(id, 4)],
            source.clone()
        ));
    }
    for bad in [
        SourceReference {
            row: 3,
            ..source.clone()
        },
        SourceReference {
            sheet: Some("other".into()),
            ..source.clone()
        },
        SourceReference {
            sha256: "e".repeat(64),
            ..source.clone()
        },
        SourceReference {
            file: "copy.csv".into(),
            ..source.clone()
        },
        SourceReference {
            row_basis: RowBasis::ImportRow,
            ..source.clone()
        },
    ] {
        ensure!(!valid(&[revision("14", 4)], bad));
    }
    Ok(())
}

pub(in crate::routes::import_reviews::tasks) async fn exercise_binding(
    pool: &deadpool_postgres::Pool,
    scope: StorageScope<'_>,
) -> Result<()> {
    let client = pool.get().await?;
    let batch: i64 = client
        .query_one(
            "INSERT INTO lumiere_platform.import_review_batch
             (organization_id,company_id,title,target_entity,source_file,source_sha256,created_by)
             VALUES (8001,9001,'review','source_observation','test.csv',repeat('3',64),'owner') RETURNING id",
            &[],
        )
        .await?
        .get(0);
    let saved = evidence()?;
    let source = json!({"source":original(&saved)});
    let item: String = client
        .query_one(
            "INSERT INTO lumiere_platform.import_review_item
             (organization_id,company_id,batch_id,source_key,source_json,proposed_json,state,revision)
             VALUES(8001,9001,$1,'test',$2,'{}','confirmed',4) RETURNING id::text",
            &[&batch, &source],
        )
        .await?
        .get(0);
    drop(client);
    let request = &saved.submission.request_id;
    ensure!(bind(pool, scope, batch, &[revision(&item, 3)], evidence()?)
        .await
        .is_err());
    ensure!(read_task(pool, scope, request).await.is_err());
    let revisions = [revision(&item, 4)];
    let (a, b) = tokio::join!(
        bind(pool, scope, batch, &revisions, evidence()?),
        bind(pool, scope, batch, &revisions, evidence()?)
    );
    a?;
    b?;
    for wrong in [
        StorageScope {
            actor: "other",
            ..scope
        },
        StorageScope {
            company: 9002,
            ..scope
        },
    ] {
        ensure!(bind(pool, wrong, batch, &revisions, evidence()?)
            .await
            .is_err());
    }
    let task = read_task(pool, scope, request).await?;
    ensure!(task["status"] == "needs_review" && task["reviews"][0]["id"] == batch.to_string());
    ensure!(
        task["reviews"][0]["confirmed"] == 1
            && task["files"][0]["sha256"] == source["source"]["sha256"]
    );
    ensure!(task["decisionHistory"]
        .as_array()
        .is_some_and(|decisions| decisions.len() == 1));
    Ok(())
}
