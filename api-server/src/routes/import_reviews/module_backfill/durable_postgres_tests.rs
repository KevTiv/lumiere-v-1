//! Persistence proof using the same scoped transaction as the original route and worker.
use anyhow::{ensure, Context};
use serde_json::json;

use super::{
    apply_reviewed_rows, workflow_results, BackfillLookups, Catalog, DuplicateApproval, Module,
    PreparedTask, Selection, WriteBody,
};
use crate::{error::ApiError, routes::import_reviews::StorageScope};

pub(in crate::routes::import_reviews) async fn exercise_shop_sales_volume(
    pool: &deadpool_postgres::Pool,
) -> anyhow::Result<()> {
    let mut client = pool.get().await?;
    client
        .batch_execute(concat!(
            include_str!("../../../cold_tier/import_task_inspection_expand.sql"),
            include_str!("../../../cold_tier/module_backfill_provenance_expand.sql"),
        ))
        .await?;
    let scope = StorageScope {
        organization: 8003,
        company: 9003,
        actor: "volume-shop-reviewer",
    };
    let task_id = "e".repeat(32);
    let hash = "e".repeat(64);
    let batch = client.query_one(
        "INSERT INTO lumiere_platform.import_review_batch
            (organization_id, company_id, title, target_entity, source_file, source_sha256, created_by)
         VALUES (8003, 9003, '907 Shop Sales', 'source_observation', 'shop-sales.csv', $1, $2)
         RETURNING id",
        &[&hash, &scope.actor],
    ).await?.get::<_, i64>(0);
    client.execute(
        "INSERT INTO lumiere_platform.import_task
            (organization_id, company_id, actor_identity, request_id, conversation_key, request_sha256,
             state, approved_mode, decision_request)
         VALUES (8003, 9003, $1, $2, 'shop-sales-volume', $3, 'needs_review', 'prepare_import', '{}')",
        &[&scope.actor, &task_id, &hash],
    ).await?;
    client
        .execute(
            "INSERT INTO lumiere_platform.import_task_review
            (organization_id, company_id, actor_identity, request_id, batch_id)
         VALUES (8003, 9003, $1, $2, $3)",
            &[&scope.actor, &task_id, &batch],
        )
        .await?;

    let values = [
        ("shop", "Volume shop"),
        ("sale_date", "2024-04-12"),
        ("product_label", "Whole chicken"),
        ("internal_reference", "004907"),
        ("sale_line_issuer", "Volume test POS"),
        ("sold_quantity", "2.5"),
        ("sale_unit_price", "2500"),
        ("sale_amount", "6250"),
        ("currency_code", "RWF"),
    ];
    let proposed = values
        .iter()
        .copied()
        .collect::<std::collections::BTreeMap<_, _>>();
    let fields = values
        .iter()
        .map(|(key, value)| {
            let value = if *key == "product_label" {
                "Whole chiken"
            } else {
                value
            };
            json!({"key":key, "label":key, "kind":"text", "sourceValue":value, "required":true})
        })
        .collect::<Vec<_>>();
    let source = json!({
        "key":"shop-volume","label":"Shop sale","issue":"Reviewed",
        "source":{"file":"shop-sales.csv","row":1,"sha256":hash},
        "fields":fields,"proposed":proposed,
    });
    let item_ids = client.query(
        "WITH source_rows AS (
            SELECT number, jsonb_set($2::jsonb, '{source,row}', to_jsonb(number)) || jsonb_build_object(
                'fields', ($2::jsonb->'fields') || jsonb_build_array(jsonb_build_object(
                    'key', 'sale_line_reference', 'label', 'Line reference', 'kind', 'text',
                    'required', true, 'sourceValue', 'line-' || number)),
                'proposed', ($2::jsonb->'proposed') || jsonb_build_object('sale_line_reference', 'line-' || number)
            ) AS row_json
            FROM generate_series(1,907) AS rows(number)
         )
         INSERT INTO lumiere_platform.import_review_item
            (organization_id, company_id, batch_id, source_key, source_json, proposed_json, state, revision)
         SELECT 8003, 9003, $1, 'sale-' || number, row_json, row_json->'proposed', 'confirmed', 2
         FROM source_rows
         RETURNING id",
        &[&batch,&source],
    ).await?.into_iter().map(|row| row.get::<_, i64>(0)).collect::<Vec<_>>();
    ensure!(item_ids.len() == 907);

    let lookups = BackfillLookups {
        catalog: Catalog::from_rows(
            scope.organization,
            &[
                json!({"organizationId":scope.organization,"id":11,"active":true,"name":"Whole chicken"}),
            ],
            &[
                json!({"organizationId":scope.organization,"id":12,"isActive":true,"productTmplId":11,"name":"Whole chicken / Kg","defaultCode":"004907"}),
            ],
        ),
        ..Default::default()
    };

    let binding = || {
        Some(PreparedTask {
            actor: scope.actor,
            request: &task_id,
        })
    };
    let body = |rows, preview| WriteBody {
        company_id: scope.company,
        module: Module::ShopSales,
        rows,
        preview,
    };
    let mut first_chunk = None;
    let mut receipts = Vec::with_capacity(item_ids.len());
    for ids in item_ids.chunks(200) {
        let rows = ids
            .iter()
            .map(|id| Selection {
                item_id: id.to_string(),
                revision: 2,
                customer_id: None,
                product_id: None,
                variant_id: None,
                duplicate_approval: None,
                expected_digest: None,
            })
            .collect();
        let tx = client.transaction().await?;
        let preview =
            apply_reviewed_rows(&tx, scope, batch, body(rows, true), binding(), &lookups).await?;
        let approved = preview["results"]
            .as_array()
            .context("missing preview outcomes")?
            .iter()
            .map(|row| {
                ensure!(row["status"] == "ready");
                ensure!(row["facts"]["productId"] == "11");
                ensure!(row["facts"]["variantId"] == "12");
                ensure!(row["facts"]["sku"] == "004907");
                ensure!(row["facts"]["sourceProduct"] == "Whole chiken");
                Ok(Selection {
                    item_id: row["itemId"]
                        .as_str()
                        .context("missing item ID")?
                        .to_owned(),
                    revision: 2,
                    customer_id: None,
                    product_id: Some("11".into()),
                    variant_id: Some("12".into()),
                    duplicate_approval: None,
                    expected_digest: Some(
                        row["digest"]
                            .as_str()
                            .context("missing preview digest")?
                            .to_owned(),
                    ),
                })
            })
            .collect::<anyhow::Result<Vec<_>>>()?;

        if first_chunk.is_none() {
            let mut stale = approved[0].clone();
            stale.expected_digest = Some("0".repeat(64));
            let stale = apply_reviewed_rows(
                &tx,
                scope,
                batch,
                body(vec![stale], false),
                binding(),
                &lookups,
            )
            .await?;
            ensure!(stale["results"][0]["status"] == "held");
            let mut stale = approved[1].clone();
            stale.revision = 1;
            let stale = apply_reviewed_rows(
                &tx,
                scope,
                batch,
                body(vec![stale], false),
                binding(),
                &lookups,
            )
            .await?;
            ensure!(stale["results"][0]["status"] == "held");
            let unlinked = Some(PreparedTask {
                actor: "wrong-reviewer",
                request: &task_id,
            });
            ensure!(matches!(
                apply_reviewed_rows(
                    &tx,
                    scope,
                    batch,
                    body(vec![approved[0].clone()], false),
                    unlinked,
                    &lookups
                )
                .await,
                Err(ApiError::Conflict(_))
            ));
            let count = workflow_results(&tx, scope, &task_id).await?;
            ensure!(count["counts"] == json!({"verified":0,"alreadyPresent":0}));
        }
        let saved = apply_reviewed_rows(
            &tx,
            scope,
            batch,
            body(approved.clone(), false),
            binding(),
            &lookups,
        )
        .await?;
        tx.commit().await?;
        let results = saved["results"]
            .as_array()
            .context("missing chunk outcomes")?;
        ensure!(results.len() == ids.len() && results.iter().all(|row| row["status"] == "saved"));
        receipts.extend(results.iter().map(|row| row["recordId"].clone()));
        if first_chunk.is_none() {
            first_chunk = Some((approved, saved));
        }
    }
    drop(client);

    // A different worker recovers the first completed chunk after its receipt was lost.
    let (rows, first_receipt) = first_chunk.context("no chunk persisted")?;
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    ensure!(
        apply_reviewed_rows(&tx, scope, batch, body(rows, false), binding(), &BackfillLookups::default()).await?
            == first_receipt,
        "a lost chunk receipt must replay to its original exact records even when the catalog is unavailable",
    );
    let mut distinct_ids = receipts
        .iter()
        .filter_map(|id| id.as_str())
        .collect::<Vec<_>>();
    distinct_ids.sort_unstable();
    distinct_ids.dedup();
    ensure!(distinct_ids.len() == 907);
    let persisted: i64 = tx
        .query_one(
            "SELECT count(*)::bigint FROM lumiere_platform.module_backfill_record
         WHERE organization_id=8003 AND company_id=9003 AND period_start='2024-04-12'
         AND facts->>'product'='Whole chicken' AND facts->>'productId'='11'
         AND facts->>'variantId'='12' AND facts->>'sku'='004907'
         AND facts->>'unitPrice'='2500' AND facts->>'amount'='6250'",
            &[],
        )
        .await?
        .get(0);
    ensure!(persisted == 907);
    let summary = workflow_results(&tx, scope, &task_id).await?;
    ensure!(summary["counts"] == json!({"verified":907,"alreadyPresent":0}));
    ensure!(summary["salesTotals"] == json!([{"currency":"RWF","amount":"5668750","count":907}]));

    let mut duplicate = source.clone();
    duplicate["proposed"]
        .as_object_mut()
        .context("proposed fields")?
        .remove("sale_line_issuer");
    duplicate["proposed"]["shop"] = json!("Duplicate check");
    let fields = duplicate["fields"]
        .as_array_mut()
        .context("source fields")?;
    fields.retain(|field| field["key"] != "sale_line_issuer");
    fields
        .iter_mut()
        .find(|field| field["key"] == "shop")
        .context("shop field")?["sourceValue"] = json!("Duplicate check");
    let mut selections = Vec::new();
    for number in [1_001, 1_002] {
        duplicate["source"]["row"] = json!(number);
        let item = tx.query_one(
            "INSERT INTO lumiere_platform.import_review_item
             (organization_id, company_id, batch_id, source_key, source_json, proposed_json, state, revision)
             VALUES (8003, 9003, $1, $2, $3::jsonb, $3::jsonb->'proposed', 'confirmed', 2) RETURNING id",
            &[&batch, &format!("duplicate-{number}"), &duplicate],
        ).await?.get::<_, i64>(0);
        selections.push(Selection {
            item_id: item.to_string(),
            revision: 2,
            customer_id: None,
            product_id: Some("11".into()),
            variant_id: Some("12".into()),
            duplicate_approval: None,
            expected_digest: None,
        });
    }
    let preview = |rows| body(rows, true);
    let write = |rows| body(rows, false);
    let initial = apply_reviewed_rows(
        &tx,
        scope,
        batch,
        preview(selections.clone()),
        binding(),
        &lookups,
    )
    .await?;
    for (selection, result) in selections.iter_mut().zip(
        initial["results"]
            .as_array()
            .context("missing duplicate preview")?,
    ) {
        selection.expected_digest = result["digest"].as_str().map(str::to_owned);
        ensure!(selection.expected_digest.is_some());
    }
    let attempt = apply_reviewed_rows(
        &tx,
        scope,
        batch,
        write(selections.clone()),
        binding(),
        &lookups,
    )
    .await?;
    let first_id = attempt["results"][0]["recordId"]
        .as_str()
        .context("first sale record")?;
    ensure!(attempt["results"][1]["status"] == "held");
    ensure!(attempt["results"][1]["duplicateReview"]["recordIds"] == json!([first_id]));
    let mut second = selections[1].clone();
    second.duplicate_approval = Some(DuplicateApproval {
        record_ids: vec!["1".into()],
        note: "Original ticket confirms another sale".into(),
    });
    let stale = apply_reviewed_rows(
        &tx,
        scope,
        batch,
        preview(vec![second.clone()]),
        binding(),
        &lookups,
    )
    .await?;
    ensure!(stale["results"][0]["status"] == "held");
    second
        .duplicate_approval
        .as_mut()
        .context("missing approval")?
        .record_ids = vec![first_id.to_owned()];
    let approved = apply_reviewed_rows(
        &tx,
        scope,
        batch,
        preview(vec![second.clone()]),
        binding(),
        &lookups,
    )
    .await?;
    ensure!(approved["results"][0]["status"] == "ready");
    second.expected_digest = approved["results"][0]["digest"].as_str().map(str::to_owned);
    let saved = apply_reviewed_rows(
        &tx,
        scope,
        batch,
        write(vec![second.clone()]),
        binding(),
        &lookups,
    )
    .await?;
    ensure!(saved["results"][0]["status"] == "saved");
    ensure!(
        apply_reviewed_rows(&tx, scope, batch, write(vec![second]), binding(), &lookups).await?
            == saved
    );
    let prior = apply_reviewed_rows(
        &tx,
        scope,
        batch,
        preview(vec![selections[0].clone()]),
        binding(),
        &lookups,
    )
    .await?;
    ensure!(
        prior["results"][0]["status"] == "ready" && prior["results"][0]["recordId"] == first_id
    );
    ensure!(
        prior["results"][0]["duplicateReview"]["recordIds"]
            == json!([saved["results"][0]["recordId"]])
    );
    ensure!(
        prior["results"][0]["duplicateReview"]["approvalNote"]
            == "Original ticket confirms another sale"
    );
    let audit: (i64, serde_json::Value) = tx.query_one(
        "SELECT count(*)::bigint, jsonb_agg(facts->'duplicateApprovals') FILTER (WHERE facts ? 'duplicateApprovals')
         FROM lumiere_platform.module_backfill_record
         WHERE organization_id=8003 AND company_id=9003 AND facts->>'shop'='Duplicate check'",
        &[],
    ).await.map(|row| (row.get(0), row.get(1)))?;
    ensure!(
        audit.0 == 2
            && audit.1[0]
                .as_array()
                .is_some_and(|values| values.len() == 1)
    );
    ensure!(audit.1[0][0]["note"] == "Original ticket confirms another sale");
    ensure!(audit.1[0][0]["approvedBy"] == scope.actor);
    tx.commit().await?;
    drop(client);
    super::super::durable_runs::exercise_shop_sales_trace_readback(
        pool,
        scope,
        &task_id,
        batch,
        &first_receipt,
    )
    .await?;
    Ok(())
}

pub(in crate::routes::import_reviews) async fn exercise_revoked_product_term(
    tx: &tokio_postgres::Transaction<'_>,
    scope: StorageScope<'_>,
    batch: i64,
    catalog: Catalog,
) -> anyhow::Result<()> {
    let item = tx
        .query_one(
            "UPDATE lumiere_platform.import_review_item SET state='confirmed'
         WHERE batch_id=$1 RETURNING id,revision",
            &[&batch],
        )
        .await?;
    let body = serde_json::from_value(json!({
        "companyId": scope.company,
        "module": "shop_sales",
        "preview": false,
        "rows": [{
            "itemId": item.get::<_,i64>("id").to_string(),
            "revision": item.get::<_,i32>("revision"),
        }],
    }))?;
    let result = apply_reviewed_rows(
        tx,
        scope,
        batch,
        body,
        None,
        &BackfillLookups {
            contacts: vec![],
            catalog,
        },
    )
    .await?;
    let row = &result["results"][0];
    ensure!(
        row["status"] == "held"
            && row["reason"]
                .as_str()
                .is_some_and(|reason| reason.contains("company wording")),
        "{result}"
    );
    Ok(())
}
