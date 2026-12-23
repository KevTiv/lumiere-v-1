//! Existing catalog identities only. New products stay held until category,
//! price, unit and other owner-required facts have been reviewed.
use super::{digest, receipt, stale, ApiError, Apply, Extra, Extras, Task, Transaction};
use crate::{
    commands::{changeset_mutation_available, dispatch_changeset_mutation},
    routes::import_reviews::{
        model::ReviewItem, module_backfill::Catalog, product_vocabulary::Review,
    },
    trusted_context::TrustedOperationContext,
};
use lumiere_policy_core::catalog_sku::{candidate, unit_key, usable, Assignment};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const ACTION: &str = "assign_import_sku";

fn field<'a>(g: &'a Value, name: &str) -> Option<&'a str> {
    g["changes"]
        .as_array()?
        .iter()
        .find(|field| field["field"] == name)?["after"]
        .as_str()
        .map(str::trim)
        .filter(|s| usable(s))
}

fn source(row: &Value) -> Option<(&str, &str)> {
    Some((row["batchId"].as_str()?, row["itemId"].as_str()?))
}

fn original(row: &Value) -> Option<ReviewItem> {
    let mut data = row.clone();
    for key in ["companyId", "batchId", "itemId", "revision", "state"] {
        data.as_object_mut()?.remove(key);
    }
    serde_json::from_value(data).ok()
}

struct Proposal {
    product: String,
    unit: String,
    sku: Option<String>,
    blocker: Option<&'static str>,
    review: Option<Assignment>,
    sources: Vec<Value>,
}

fn publish(
    plans: BTreeMap<String, Proposal>,
    groups: &mut Vec<Value>,
    extras: &mut Extras,
) -> Result<(), ApiError> {
    // Two identities in this selection can propose the same unreserved code.
    // Present one for review. The next comparison supplies the disambiguator.
    let mut planned = BTreeSet::new();
    for (id, mut plan) in plans {
        if let Some(review) = &plan.review {
            if !planned.insert(review.sku.to_uppercase()) {
                plan.blocker = Some("possible_duplicate");
            }
        }
        let target = plan
            .review
            .as_ref()
            .map(|r| r.variant_id.as_ref().unwrap_or(&r.product_id).clone());
        let eligible = plan.blocker.is_none();
        if eligible {
            let review = plan.review.as_ref().ok_or_else(stale)?;
            extras.insert(
                id.clone(),
                Extra {
                    adapter: "sku",
                    amount: None,
                    currency: None,
                    lines: 1,
                    target: target.clone(),
                    payload: json!(review),
                },
            );
        }
        let holds: Vec<_> = plan.blocker.into_iter().collect();
        groups.push(json!({
            "adapter":"sku","id":id,"record":plan.product,"sources":plan.sources,"targetId":target,
            "eligible":eligible,"dependencies":[],"holds":holds,"blocker":plan.blocker,
            "kind":if eligible {"update"}else{"held"},
            "reason":if eligible {"new_fact"}else{"needs_evidence"},
            "changes":[
                {"field":"product","before":null,"base":null,"after":plan.product},
                {"field":"unit","before":null,"base":null,"after":plan.unit},
                {"field":"sku","before":null,"base":null,"after":plan.sku}
            ]
        }));
    }
    Ok(())
}

pub(super) async fn extend(
    tx: &Transaction<'_>,
    ctx: &TrustedOperationContext,
    task: &Task<'_>,
    items: &[Value],
    groups: &mut Vec<Value>,
    extras: &mut Extras,
) -> Result<(), ApiError> {
    let sales: Vec<_> = groups
        .iter()
        .filter(|g| {
            g["adapter"] == "shop_sale"
                && g["reason"] != "local_edit"
                && matches!(g["kind"].as_str(), Some("add" | "link" | "unchanged"))
                && g["sources"].as_array().is_some_and(|s| s.len() == 1)
                && g["holds"].as_array().is_some_and(Vec::is_empty)
                && field(g, "product").is_some()
        })
        .collect();
    if sales.is_empty() {
        return Ok(());
    }
    let scope = task.viewer;
    let catalog = Catalog::load(ctx, scope.company).await?;
    let categories = Catalog::valid_categories(ctx, scope.company).await?;
    let rows = items
        .iter()
        .filter_map(|row| Some((source(row)?, row)))
        .collect::<BTreeMap<_, _>>();
    let mut reviews = BTreeMap::new();
    let mut proposals = BTreeMap::<String, Proposal>::new();
    for sale in sales {
        let product = field(sale, "product").ok_or_else(stale)?;
        let unit = field(sale, "unit").unwrap_or_default();
        let reference = &sale["sources"][0];
        let key = source(reference).ok_or_else(stale)?;
        let row = rows.get(&key).copied().ok_or_else(stale)?;
        let Some(item) = original(row) else { continue };
        if item.product_vocabulary.is_some() && !reviews.contains_key(key.0) {
            let batch = key.0.parse().map_err(|_| stale())?;
            reviews.insert(key.0, Review::load(tx, scope, batch).await?);
        }
        let result = catalog.proposal(
            (scope.organization, scope.company),
            &categories,
            &item,
            reviews.get(key.0),
            product,
            unit,
        );
        let (review, blocker) = match result {
            Ok(None) => continue,
            Ok(Some(review)) => (
                Some(review),
                (!changeset_mutation_available(ACTION)).then_some("unsupported_effect"),
            ),
            Err(blocker) => (None, Some(blocker)),
        };
        let sku = review.as_ref().map(|r| r.sku.clone()).or_else(|| {
            (blocker == Some("missing_product"))
                .then(|| candidate(product, None, unit))
                .flatten()
        });
        let id = match &review {
            Some(r) => digest(&(
                "sku",
                &task.org,
                &task.company,
                &r.product_id,
                &r.variant_id,
            ))?,
            None => {
                let identifiers = item
                    .proposed
                    .iter()
                    .filter(|(k, _)| {
                        matches!(
                            k.as_str(),
                            "internal_reference"
                                | "default_code"
                                | "code"
                                | "sku"
                                | "barcode"
                                | "product_id"
                                | "variant_id"
                        )
                    })
                    .collect::<Vec<_>>();
                digest(&(
                    "sku-hold",
                    &task.org,
                    &task.company,
                    product.to_lowercase(),
                    unit_key(unit),
                    identifiers,
                    blocker,
                ))?
            }
        };
        proposals
            .entry(id)
            .or_insert_with(|| Proposal {
                product: product.into(),
                unit: unit.into(),
                sku,
                blocker,
                review,
                sources: Vec::new(),
            })
            .sources
            .push(reference.clone());
    }
    publish(proposals, groups, extras)
}

// A recovery command has its own HTTP request key. The native operation
// belongs to this frozen approval, independently of transport attempts.
fn operation_id(task: &Task<'_>, selection: &str, group: &str) -> Result<String, ApiError> {
    digest(&(
        ACTION,
        &task.org,
        &task.company,
        task.creator,
        task.request,
        task.viewer.actor,
        task.grant,
        selection,
        group,
    ))
}

async fn execute(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
    replay_only: bool,
) -> Result<Option<Vec<String>>, ApiError> {
    let task = op.task;
    let review: Assignment = serde_json::from_value(extra.payload.clone()).map_err(|_| stale())?;
    let target = review.variant_id.as_ref().unwrap_or(&review.product_id);
    if extra.adapter != "sku" || extra.target.as_ref() != Some(target) {
        return Err(stale());
    }
    let key = operation_id(task, op.selection, op.group)?;
    let request = serde_json::to_string(&(&review, replay_only)).map_err(ApiError::internal)?;
    match dispatch_changeset_mutation(
        op.state,
        op.session,
        ACTION,
        json!([task.viewer.organization, task.viewer.company, key, request]),
    )
    .await
    {
        Ok(()) => {}
        Err(ApiError::Unprocessable(msg)) if replay_only && msg.contains("sku_receipt_missing") => {
            return Ok(None)
        }
        Err(ApiError::Unprocessable(_)) => return Err(stale()),
        Err(error) => return Err(error),
    }
    // A native replay proves the exact request. Also require this code to
    // remain on the intended active record at the time of acknowledgement.
    let current = Catalog::load(op.ctx, task.viewer.company).await?;
    if !current.assigned(&review) {
        return Err(stale());
    }
    let readback = digest(&(&key, &review))?;
    receipt(tx, op, &key, target, &readback).await?;
    Ok(Some(vec![target.clone()]))
}

pub(super) async fn recover(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Option<Vec<String>>, ApiError> {
    execute(tx, op, extra, true).await
}

pub(super) async fn apply(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Vec<String>, ApiError> {
    execute(tx, op, extra, false).await?.ok_or_else(stale)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_uses_the_approval_identity_across_transport_attempts() {
        let task = Task {
            org: "497".into(),
            company: "4097".into(),
            creator: "owner",
            request: "task",
            grant: 3,
            viewer: crate::routes::import_reviews::StorageScope {
                organization: 497,
                company: 4097,
                actor: "reviewer",
            },
        };
        let approved = operation_id(&task, "approved", "wings").unwrap();
        assert_eq!(operation_id(&task, "approved", "wings").unwrap(), approved);
        assert_ne!(operation_id(&task, "approved", "breast").unwrap(), approved);
        assert_ne!(operation_id(&task, "new", "wings").unwrap(), approved);
        let other_grant = Task { grant: 4, ..task };
        assert_ne!(
            operation_id(&other_grant, "approved", "wings").unwrap(),
            approved
        );
        let renewed = operation_id(&other_grant, "approved", "wings").unwrap();
        let other_actor = Task {
            viewer: crate::routes::import_reviews::StorageScope {
                actor: "another",
                ..other_grant.viewer
            },
            ..other_grant
        };
        assert_ne!(
            operation_id(&other_actor, "approved", "wings").unwrap(),
            renewed
        );
    }

    #[test]
    fn only_one_reviewed_target_per_collision_and_never_create_from_label() {
        let mut plans = BTreeMap::new();
        for id in ["1", "2", "3"] {
            let review = (id != "3").then(|| Assignment {
                product_id: id.into(),
                variant_id: None,
                sku: "WINGS-KG".into(),
                revision: "a".repeat(64),
            });
            plans.insert(
                id.into(),
                Proposal {
                    product: "Wings".into(),
                    unit: "kg".into(),
                    sku: Some("WINGS-KG".into()),
                    blocker: review.is_none().then_some("missing_product"),
                    review,
                    sources: vec![json!({"row":1}), json!({"row":2})],
                },
            );
        }
        let mut groups = Vec::new();
        let mut extras = Extras::new();
        publish(plans, &mut groups, &mut extras).unwrap();
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0]["sources"].as_array().unwrap().len(), 2);
        assert_eq!(groups[1]["blocker"], "possible_duplicate");
        assert_eq!(groups[2]["blocker"], "missing_product");
        assert_eq!(extras.len(), 1);
        assert_eq!(extras["1"].target.as_deref(), Some("1"));
    }
}
