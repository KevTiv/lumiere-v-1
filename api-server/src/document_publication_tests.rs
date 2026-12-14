use super::*;
fn pending() -> Grant {
    Grant {
        doc: 3,
        version: 5,
        author: "ab".repeat(32),
        checksum: "aa".repeat(32),
        reason: "New agreement".into(),
        submitted_at: "today".into(),
        decision: None,
        decided_at: None,
        reviewer: None,
        assigned_reviewer: None,
        comments: json!([]),
        review_note: None,
        withdrawn: false,
        archived: false,
    }
}

#[test]
fn assigned_reviews_remain_private_and_never_fall_back_to_the_queue() {
    let mut grant = pending();
    let assigned = "cd".repeat(32);
    let another_admin = "de".repeat(32);
    grant.assigned_reviewer = Some(assigned.clone());
    assert!(grant.may_review(&assigned, true));
    assert!(grant.may_comment(&assigned, true, false));
    assert!(grant.may_comment(&grant.author, false, true));
    assert!(!grant.may_comment(&grant.author, true, false));
    assert!(!grant.may_comment(&assigned, false, true));
    assert!(!grant.accessible(&assigned, false));
    assert!(!grant.may_review(&assigned, false));
    assert!(!grant.accessible(&another_admin, true));
    assert!(!grant.may_withdraw(&another_admin, true));
    assert!(!grant.may_review(&another_admin, true));
    assert!(!grant.may_comment(&another_admin, true, true));
    grant.comments = Value::Array(vec![Value::Null; 50]);
    assert!(!grant.may_comment(&assigned, true, false));
    assert!(grant.may_review(&assigned, true));
    grant.decision = Some("published".into());
    assert!(grant.accessible(&another_admin, false));
    assert!(grant.may_withdraw(&another_admin, true));
    assert!(!grant.may_review(&assigned, true));
}

#[test]
fn only_a_different_admin_can_publish_and_withdrawal_blocks_all_downloads() {
    let mut grant = pending();
    let other = "cd".repeat(32);
    assert!(grant.accessible(&grant.author, false));
    assert!(!grant.accessible(&other, false));
    assert!(!grant.may_review(&grant.author, true));
    assert!(!grant.may_review(&other, false));
    assert!(grant.may_review(&other, true));
    grant.decision = Some("published".into());
    assert!(grant.accessible(&other, false));
    assert!(!grant.may_review(&other, true));
    assert!(grant.may_withdraw(&grant.author, false));
    assert!(!grant.may_withdraw(&other, false));
    grant.archived = true;
    assert_eq!(grant.status(), "archived");
    assert!(grant.accessible(&other, false));
    grant.withdrawn = true;
    assert_eq!(grant.status(), "withdrawn");
    assert!(!grant.accessible(&grant.author, true));
    assert!(!grant.accessible(&other, false));
    assert!(!grant.may_withdraw(&other, true));
}

#[test]
fn only_standalone_active_documents_in_public_folder_chains_are_eligible() {
    let row = json!({"organizationId":42,"companyId":2,"isDeleted":false,"folderId":7,
            "ownerId":"ab".repeat(32),"currentVersionId":5,"isLocked":false,
            "resModel":null,"resId":null,"classificationId":null,"fiscalKind":null,"partnerId":null});
    let folders = BTreeSet::from([7]);
    assert!(eligible_parent(&row, 42, 2, &folders).is_some());
    assert!(eligible_parent(&row, 41, 2, &folders).is_none());
    assert!(eligible_parent(&row, 42, 3, &folders).is_none());
    assert!(eligible_parent(&row, 42, 2, &BTreeSet::new()).is_none());
    for key in [
        "isDeleted",
        "resModel",
        "resId",
        "classificationId",
        "fiscalKind",
        "partnerId",
    ] {
        let mut changed = row.clone();
        changed[key] = json!(true);
        assert!(eligible_parent(&changed, 42, 2, &folders).is_none());
        changed.as_object_mut().unwrap().remove(key);
        assert!(eligible_parent(&changed, 42, 2, &folders).is_none());
    }
}

#[test]
fn published_revision_stays_pinned_when_author_saves_new_private_head() {
    let mut g = pending();
    let revision = Revision {
        id: 5,
        document_id: 3,
        organization_id: 42,
        created_by: g.author.clone(),
        version_number: 1,
        file_name: "terms.txt".into(),
        url: "fixture".into(),
        checksum: g.checksum.clone(),
        is_current: false,
        created_at: json!({"microsSinceUnixEpoch":123}),
    };
    assert!(created_after_discard(&revision, &BTreeMap::from([(3, 122)])).unwrap());
    assert!(!created_after_discard(&revision, &BTreeMap::from([(3, 123)])).unwrap());
    assert!(!created_after_discard(&revision, &BTreeMap::from([(3, 124)])).unwrap());
    let sources = Sources {
        parents: BTreeMap::from([(
            3,
            Parent {
                author: g.author.clone(),
                current: 6,
                locked: false,
            },
        )]),
        versions: BTreeMap::from([(5, revision)]),
    };
    assert!(sources.draft(3, &g.author).is_none());
    assert_eq!(sources.pinned(&g).unwrap().id, 5);
    g.author = "cd".repeat(32);
    assert!(sources.pinned(&g).is_none());
    g.author = "ab".repeat(32);
    g.checksum = "bb".repeat(32);
    assert!(sources.pinned(&g).is_none());
    g.checksum = "aa".repeat(32);
    g.doc = 4;
    assert!(sources.pinned(&g).is_none());
    assert_eq!(positive_id("18446744073709551615").unwrap(), u64::MAX);
    assert!(positive_id("0").is_err());
}

/// Exercise the production SQL against transaction-local, disposable relations.
#[tokio::test]
async fn postgres_publication_scope_and_decision_pins() -> anyhow::Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        eprintln!("skipping publication storage proof (set C4_TEST_PG=1 to run)");
        return Ok(());
    }
    let pool = pg_pool::build_pool(&pg_pool::PgConfig::from_env()?)?;
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    let table = |sql: &str| sql.replace("lumiere_platform.", "pg_temp.");
    let ddl = table(include_str!("cold_tier/document_publications_expand.sql"));
    tx.batch_execute(&ddl).await?;
    tx.batch_execute(&table(include_str!(
        "cold_tier/document_reviewers_expand.sql"
    )))
    .await?;
    let org = "7";
    let company = "4";
    let author = "ab".repeat(32);
    let digest = "bc".repeat(32);
    let admin = "cd".repeat(32);
    let reader = "de".repeat(32);
    let doc = "18446744073709551615";
    let list = tx.prepare(&table(LIST_SQL)).await?;
    let submit = tx.prepare(&table(SUBMIT_SQL)).await?;
    let decide = tx.prepare(&table(DECIDE_SQL)).await?;
    let comment = tx.prepare(&table(COMMENT_SQL)).await?;
    let withdraw = tx.prepare(&table(WITHDRAW_SQL)).await?;
    for version in ["1", "2"] {
        let assignee = (version == "2").then_some(admin.as_str());
        for expected in [1, 0] {
            assert_eq!(
                tx.execute(
                    &submit,
                    &[
                        &org,
                        &company,
                        &doc,
                        &version,
                        &digest,
                        &author,
                        &"Updated terms",
                        &assignee
                    ]
                )
                .await?,
                expected
            );
        }
        let visible = tx
            .query(
                &list,
                &[
                    &org,
                    &company,
                    &reader,
                    &false,
                    &doc,
                    &version,
                    &0_i64,
                    &None::<String>,
                ],
            )
            .await?;
        assert!(visible.is_empty());
        if assignee.is_some() {
            assert!(tx
                .query(
                    &list,
                    &[
                        &org,
                        &company,
                        &reader,
                        &true,
                        &doc,
                        &version,
                        &0_i64,
                        &None::<String>
                    ]
                )
                .await?
                .is_empty());
            assert_eq!(
                tx.execute(
                    &decide,
                    &[
                        &org,
                        &company,
                        &doc,
                        &version,
                        &digest,
                        &reader,
                        &"published",
                        &None::<String>,
                        &0_i32
                    ]
                )
                .await?,
                0
            );
            assert_eq!(
                tx.execute(
                    &withdraw,
                    &[&org, &company, &doc, &version, &digest, &reader, &"admin"]
                )
                .await?,
                0
            );
            assert_eq!(
                tx.execute(
                    &comment,
                    &[
                        &org,
                        &company,
                        &doc,
                        &version,
                        &digest,
                        &reader,
                        &"private reply",
                        &true,
                        &0_i32
                    ]
                )
                .await?,
                0
            );
        }
        assert_eq!(
            tx.execute(
                &comment,
                &[
                    &org,
                    &company,
                    &doc,
                    &version,
                    &digest,
                    &admin,
                    &"private reply",
                    &true,
                    &0_i32
                ]
            )
            .await?,
            1
        );
        assert_eq!(
            tx.execute(
                &decide,
                &[
                    &org,
                    &company,
                    &doc,
                    &version,
                    &digest,
                    &admin,
                    &"published",
                    &None::<String>,
                    &0_i32
                ]
            )
            .await?,
            0
        );
        for (actor, expected) in [(&author, 0), (&admin, 1), (&admin, 0)] {
            assert_eq!(
                tx.execute(
                    &decide,
                    &[
                        &org,
                        &company,
                        &doc,
                        &version,
                        &digest,
                        actor,
                        &"published",
                        &"review feedback",
                        &1_i32
                    ]
                )
                .await?,
                expected
            );
        }
    }
    let all: Option<String> = None;
    for (actor, is_admin, private) in [
        (&reader, false, false),
        (&reader, true, false),
        (&admin, false, false),
        (&author, false, true),
        (&admin, true, true),
    ] {
        let rows = tx
            .query(
                &list,
                &[
                    &org,
                    &company,
                    actor,
                    &is_admin,
                    &doc,
                    &all,
                    &0_i64,
                    &None::<String>,
                ],
            )
            .await?;
        assert_eq!(rows.len(), 2);
        for row in rows {
            let assignment = row.get::<_, Option<String>>(11);
            let note = row.get::<_, Option<String>>(12);
            let comments = row.get::<_, Value>(13);
            if private {
                assert_eq!(assignment.is_some(), row.get::<_, String>(1) == "2");
                assert_eq!(note.as_deref(), Some("review feedback"));
                assert_eq!(comments[0]["message"], "private reply");
            } else {
                assert!(assignment.is_none() && note.is_none());
                assert_eq!(comments, json!([]));
            }
        }
    }
    let visible = tx
        .query(
            &list,
            &[
                &org,
                &company,
                &reader,
                &false,
                &doc,
                &all,
                &0_i64,
                &None::<String>,
            ],
        )
        .await?;
    assert_eq!(visible.len(), 2);
    let latest = tx
        .query_one(
            &list,
            &[
                &org,
                &company,
                &reader,
                &false,
                &doc,
                &all,
                &0_i64,
                &"published",
            ],
        )
        .await?;
    assert_eq!(latest.get::<_, String>(1), "2");
    assert!(!visible[0].get::<_, bool>(10));
    assert!(visible[1].get::<_, bool>(10));
    assert!(tx
        .query(
            &list,
            &[
                &org,
                &"99",
                &reader,
                &true,
                &all,
                &all,
                &0_i64,
                &None::<String>
            ]
        )
        .await?
        .is_empty());
    assert!(tx
        .query(
            &list,
            &[
                &"99",
                &company,
                &admin,
                &true,
                &all,
                &all,
                &0_i64,
                &None::<String>
            ]
        )
        .await?
        .is_empty());
    assert_eq!(
        tx.execute(
            &withdraw,
            &[&org, &company, &doc, &"2", &digest, &reader, &"owner"]
        )
        .await?,
        0
    );
    assert_eq!(
        tx.execute(
            &withdraw,
            &[&org, &company, &doc, &"2", &digest, &author, &"owner"]
        )
        .await?,
        1
    );
    let archived = tx
        .query_one(
            &list,
            &[
                &org,
                &company,
                &reader,
                &false,
                &doc,
                &all,
                &0_i64,
                &None::<String>,
            ],
        )
        .await?;
    assert!(archived.get::<_, bool>(10));
    tx.rollback().await?;
    Ok(())
}
