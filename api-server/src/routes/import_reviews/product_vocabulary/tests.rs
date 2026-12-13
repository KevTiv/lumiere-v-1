use super::*;
use anyhow::{ensure, Result};

pub(in crate::routes::import_reviews) fn catalog() -> Catalog {
    Catalog::from_rows(
        8001,
        &[
            json!({"organizationId":8001,"id":41,"name":"Whole chicken","active":true,"defaultCode":"CHICKEN"}),
            json!({"organizationId":8001,"id":42,"name":"Eggs","active":true}),
            json!({"organizationId":8001,"id":43,"name":"Retired","active":false}),
            json!({"organizationId":8001,"id":44,"name":"Feed","active":true}),
            json!({"organizationId":8001,"id":45,"name":"FEED","active":true}),
            json!({"organizationId":8002,"id":46,"name":"Another tenant","active":true}),
            json!({"organizationId":8001,"id":47,"name":"Milk","defaultCode":"DUP","active":true}),
            json!({"organizationId":8001,"id":48,"name":"Water","defaultCode":"dup","active":true}),
            json!({"organizationId":8001,"id":49,"name":"Juice","barcode":"123","active":true}),
        ],
        &[
            json!({"organizationId":8001,"id":50,"productTmplId":42,"name":"Eggs 10","barcode":"123"}),
        ],
    )
}

fn edit() -> Edit {
    Edit {
        company_id: 9001,
        expected_revision: 0,
        request_id: "e".repeat(32),
        product_id: Some("41".into()),
        term: "Poulet entier".into(),
        reason: "Reviewed the French POS export".into(),
    }
}

#[test]
fn rejects_unscoped_malformed_and_implicit_revoke_requests() -> Result<()> {
    edit().validate()?;
    let mut body = serde_json::to_value(edit())?;
    body.as_object_mut().unwrap().remove("productId");
    ensure!(serde_json::from_value::<Edit>(body.clone()).is_err());
    body["productId"] = Value::Null;
    serde_json::from_value::<Edit>(body.clone())?.validate()?;
    body["organizationId"] = json!(8002);
    ensure!(serde_json::from_value::<Edit>(body).is_err());
    for id in ["0", "-1", "01", "18446744073709551616"] {
        ensure!(Edit {
            product_id: Some(id.into()),
            ..edit()
        }
        .validate()
        .is_err());
    }
    for term in ["", "  ", "unknown", "\u{7f}", &"a".repeat(161)] {
        ensure!(Edit {
            term: term.into(),
            ..edit()
        }
        .validate()
        .is_err());
    }
    Ok(())
}

#[test]
fn scoped_catalog_and_exact_normalization_protect_terms() -> Result<()> {
    let catalog = catalog();
    for product in ["43", "44", "45", "46", "47", "48", "49", "50"] {
        ensure!(catalog.vocabulary_entry("Poulet entier", product).is_none());
    }
    for term in [
        "Eggs",
        "  EGGS    10",
        "Retired",
        "Whole chicken",
        "CHICKEN",
        "123",
    ] {
        ensure!(catalog.vocabulary_entry(term, "41").is_none());
    }
    ensure!(term_key("Café") == term_key(" CAFE\u{301} "));
    ensure!(term_key("Café") != term_key("Cafe"));
    ensure!(term_key("Café 1 kg") != term_key("Café 2 kg"));
    let mut snapshot = Snapshot::default();
    snapshot.edit(&edit(), Some(&catalog))?;
    let mut duplicate = edit();
    duplicate.expected_revision = 1;
    duplicate.term = " POULET    entier ".into();
    duplicate.product_id = Some("42".into());
    ensure!(matches!(
        snapshot.edit(&duplicate, Some(&catalog)),
        Err(ApiError::Conflict(_))
    ));
    ensure!(snapshot.revision == 1 && snapshot.entries[0].product_id == "41");
    Ok(())
}

#[test]
fn every_term_used_to_reconcile_a_row_must_still_identify_the_same_product() -> Result<()> {
    let catalog = catalog();
    let mut review = Review {
        pinned: Snapshot::default(),
        current: Snapshot::default(),
    };
    for snapshot in [&mut review.pinned, &mut review.current] {
        snapshot.edit(&edit(), Some(&catalog))?;
        snapshot.edit(
            &Edit {
                term: "Inkoko yose".into(),
                expected_revision: 1,
                ..edit()
            },
            Some(&catalog),
        )?;
    }
    let evidence = Evidence {
        terms: vec!["Poulet entier".into(), "Inkoko yose".into()],
        product_id: "41".into(),
        revision: 2,
    };
    let facts = json!({"productId":"41"});
    ensure!(review.matches(&evidence, &catalog, &facts));
    ensure!(!review.matches(&evidence, &catalog, &json!({"productId":"42"})));
    ensure!(!review.matches(
        &evidence,
        &catalog,
        &json!({"productId":"41","variantId":"1"})
    ));
    ensure!(!review.matches(&evidence, &Catalog::default(), &facts));
    let renamed = Catalog::from_rows(
        8001,
        &[
            json!({"organizationId":8001,"id":41,"name":"Whole bird","active":true,"defaultCode":"CHICKEN"}),
        ],
        &[],
    );
    ensure!(!review.matches(&evidence, &renamed, &facts));
    review.current.edit(
        &Edit {
            term: "Oeufs".into(),
            product_id: Some("42".into()),
            expected_revision: 2,
            ..edit()
        },
        Some(&catalog),
    )?;
    ensure!(review.matches(&evidence, &catalog, &facts));
    review.current.edit(
        &Edit {
            product_id: None,
            expected_revision: 3,
            ..edit()
        },
        None,
    )?;
    ensure!(!review.matches(&evidence, &catalog, &facts));
    Ok(())
}

// Reuse the existing isolated import task database and real task/worker test.
pub(in crate::routes::import_reviews) async fn publish_fixture(
    pool: &deadpool_postgres::Pool,
    scope: StorageScope<'_>,
    revoke: bool,
) -> Result<()> {
    let catalog = catalog();
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    let body = if revoke {
        Edit {
            request_id: "f".repeat(32),
            product_id: None,
            expected_revision: 1,
            ..edit()
        }
    } else {
        edit()
    };
    let saved = save(&tx, scope, &body, Some(&catalog)).await?;
    ensure!(saved.revision == body.expected_revision + 1);
    ensure!(saved.entries.is_empty() == revoke);
    let response = saved.view(scope);
    ensure!(response["companyId"] == "9001" && response["organizationId"] == "8001");
    ensure!(response["entries"][0].get("sku").is_none());
    ensure!(
        latest(
            &*tx,
            StorageScope {
                company: 9002,
                ..scope
            }
        )
        .await?
        .revision
            == 0
    );
    ensure!(
        latest(
            &*tx,
            StorageScope {
                organization: 8002,
                ..scope
            }
        )
        .await?
        .revision
            == 0
    );
    let stale = Edit {
        request_id: "d".repeat(32),
        ..edit()
    };
    ensure!(matches!(
        save(&tx, scope, &stale, Some(&catalog)).await,
        Err(ApiError::Conflict(_))
    ));
    let collision = Edit {
        reason: "different".into(),
        ..edit()
    };
    ensure!(matches!(
        save(&tx, scope, &collision, Some(&catalog)).await,
        Err(ApiError::Conflict(_))
    ));
    // An exact retry returns the original receipt even after revocation.
    let first = save(&tx, scope, &edit(), None).await?;
    ensure!(first.revision == 1 && first.entries[0].label == "Whole chicken");
    tx.commit().await?;
    Ok(())
}
