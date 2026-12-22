//! Optional evidence on an already authorized saved import. A chat answer can
//! explain a review, but only the interactive ERP card can change it.
use std::collections::BTreeSet;

use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};

use super::{
    array, choice, count, date, decimal, fetch_bounded, id, lower_hex, string,
    AuthorizedImportTask, LiveImportTaskAccess,
};

const MAX_GROUPS: usize = 48_256;
const MAX_EXAMPLES: usize = 5;
// A comparison may involve native journal lookups. Degrade to task-only evidence
// under load instead of queuing unbounded work on every answer recheck.
static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

fn unavailable() -> Value {
    json!({"status":"unavailable"})
}

pub(super) async fn read(
    access: &LiveImportTaskAccess<'_>,
    base: &str,
    task: &Value,
    saved: &AuthorizedImportTask,
) -> Option<Value> {
    if saved.summary["preparationStatus"] != "needs_review"
        || saved.summary["purpose"] != "prepare_import"
        || saved.summary["sourceReviews"].as_array()?.is_empty()
    {
        return None;
    }
    let handoff = &task["handoff"];
    if handoff["canReview"] != true {
        return Some(unavailable());
    }
    let Ok(grant) = count(handoff, "revision") else {
        return Some(unavailable());
    };
    let Ok(_permit) = SLOTS.try_acquire() else {
        return Some(unavailable());
    };
    let task_id = &saved.reference.task_id;
    let compare = format!("{base}/v1/import-tasks/{task_id}/changeset");
    let insights = format!("{base}/v1/changeset-insights?taskId={task_id}");
    let (review, sales) = futures::join!(
        fetch_bounded(
            &access.state.http,
            access.actor,
            &compare,
            access.company_id,
            32 * 1024 * 1024
        ),
        fetch_bounded(
            &access.state.http,
            access.actor,
            &insights,
            access.company_id,
            16 * 1024 * 1024
        ),
    );
    let Ok(mut summary) = review.and_then(|data| summarize_review(&data, &saved.summary)) else {
        return Some(unavailable());
    };
    summary["grantRevision"] = json!(grant);
    summary["verifiedCoverage"] = sales
        .and_then(|data| coverage(&data, &saved.summary))
        .unwrap_or_else(|_| unavailable());
    Some(summary)
}

fn check_scope(data: &Value, task: &Value) -> Result<()> {
    ensure!(
        data["version"] == 1
            && data["taskId"] == task["taskId"]
            && data["organizationId"] == task["organizationId"]
            && data["companyId"] == task["companyId"],
        "changeset scope or version mismatch"
    );
    Ok(())
}

fn hash(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|s| lower_hex(s, 64))
        .context("invalid review reference")
}

fn selection_set<'a>(review: &'a Value, key: &str) -> Result<BTreeSet<&'a str>> {
    let ids = array(review, key, MAX_GROUPS)?;
    let unique = ids.iter().map(hash).collect::<Result<BTreeSet<_>>>()?;
    ensure!(ids.len() == unique.len(), "duplicate selection");
    Ok(unique)
}

fn source_batches(task: &Value) -> Result<BTreeSet<&str>> {
    array(task, "sourceReviews", 200)?
        .iter()
        .map(|r| id(r, "id"))
        .collect()
}

fn summarize_review(data: &Value, task: &Value) -> Result<Value> {
    check_scope(data, task)?;
    let review = &data["review"];
    let status = choice(
        review,
        "status",
        &[
            "draft",
            "approved",
            "partial",
            "verified",
            "cancelled",
            "stale",
        ],
    )?;
    let staged = selection_set(review, "staged")?;
    let excluded = selection_set(review, "excluded")?;
    let selection = review
        .get("selection")
        .filter(|v| !v.is_null())
        .map(hash)
        .transpose()?;
    let focus = review
        .get("focus")
        .filter(|v| !v.is_null())
        .map(hash)
        .transpose()?;
    let current = matches!(status, "draft" | "approved");
    ensure!(staged.is_disjoint(&excluded), "overlapping selection");
    if current && !staged.is_empty() {
        ensure!(
            selection.is_some()
                && (!array(review, "impact", 32)?.is_empty()
                    || (review.get("effects").is_some()
                        && !array(review, "effects", 256)?.is_empty())),
            "incomplete selection"
        );
    }
    ensure!(status != "approved" || !staged.is_empty(), "empty approval");
    let batches = source_batches(task)?;
    let groups = array(data, "groups", MAX_GROUPS)?;
    let mut ids = BTreeSet::new();
    let mut examples = Vec::new();
    let mut conflicts = 0;
    let mut held = 0;
    let mut eligible = 0;
    let mut operations = std::collections::BTreeMap::<&str, usize>::new();
    for group in groups {
        let group_id = hash(&group["id"])?;
        ensure!(ids.insert(group_id), "duplicate changeset group");
        for source in array(group, "sources", 16_000)? {
            ensure!(batches.contains(id(source, "batchId")?), "unscoped source");
        }
        let adapter = choice(
            group,
            "adapter",
            &[
                "journal",
                "shop_sale",
                "draft_amendment",
                "expense_link",
                "sku",
                "period_sale",
                "customer_summary",
                "physical_count",
            ],
        )?;
        let kind = choice(
            group,
            "kind",
            &["add", "update", "link", "conflict", "unchanged", "held"],
        )?;
        let reason = choice(
            group,
            "reason",
            &[
                "new_fact",
                "prior_match",
                "source_changed",
                "local_edit",
                "concurrent_edit",
                "possible_duplicate",
                "missing_baseline",
                "needs_evidence",
                "period_overlap",
                "journal_match",
                "journal_mismatch",
                "unverified_expense",
            ],
        )?;
        let blocker = if group["blocker"].is_null() {
            None
        } else {
            Some(choice(
                group,
                "blocker",
                &[
                    "missing_product",
                    "possible_duplicate",
                    "unverified_journal",
                    "missing_evidence",
                    "ambiguous_sale",
                    "already_verified",
                    "preview_limit",
                    "unsupported_effect",
                    "rounding_policy_required",
                    "period_overlap",
                    "finance_review",
                    "posted_correction",
                    "duplicate_expense",
                    "unverified_expense",
                ],
            )?)
        };
        let can_stage = group["eligible"] == true
            && blocker.is_none()
            && array(group, "holds", 256)?.is_empty()
            && match adapter {
                "journal" => {
                    kind == "link" && reason == "journal_match" && id(group, "targetId").is_ok()
                }
                "draft_amendment" => {
                    kind == "update"
                        && reason == "journal_mismatch"
                        && id(group, "targetId").is_ok()
                }
                "expense_link" => kind == "link" && id(group, "targetId").is_ok(),
                "sku" => kind == "update" && id(group, "targetId").is_ok(),
                "period_sale" | "customer_summary" | "physical_count" => {
                    kind == "add" || (kind == "link" && id(group, "targetId").is_ok())
                }
                _ => false,
            };
        ensure!(
            !current || !staged.contains(group_id) || can_stage,
            "ineligible selection"
        );
        conflicts += usize::from(kind == "conflict");
        held += usize::from(kind == "held");
        eligible += usize::from(can_stage && adapter == "journal");
        if can_stage {
            *operations.entry(adapter).or_default() += 1;
        }
        // Keep the saved checkpoint even if it is beyond the example limit.
        let focused = Some(group_id) == focus;
        if !focused
            && (examples.len() == MAX_EXAMPLES
                || (!can_stage && adapter != "journal" && !matches!(kind, "held" | "conflict")))
        {
            continue;
        }
        let suggestion = match (status, can_stage, blocker, reason) {
            ("draft", true, _, _) if !staged.contains(group_id) && !excluded.contains(group_id) => {
                match adapter {
                    "journal" | "expense_link" => "review_link",
                    "sku" => "confirm_product",
                    "draft_amendment" => "ask_accountant",
                    _ => "review_observation",
                }
            }
            (_, _, Some("already_verified"), _) => "keep_existing",
            (_, _, Some("missing_product"), _) => "confirm_product",
            (_, _, Some("unverified_journal"), _) | (_, _, _, "journal_mismatch") => {
                "ask_accountant"
            }
            (_, _, _, "possible_duplicate" | "period_overlap") => "compare_source_dates",
            (_, _, _, "local_edit" | "concurrent_edit") => "check_erp_edits",
            _ => "inspect_evidence",
        };
        let example = json!({"groupId":group_id,"adapter":adapter,"kind":kind,"reason":reason,
            "blocker":blocker,"suggestion":suggestion,"staged":staged.contains(group_id),"excluded":excluded.contains(group_id)});
        if focused {
            examples.insert(0, example);
            examples.truncate(MAX_EXAMPLES);
        } else {
            examples.push(example);
        }
    }
    if current {
        ensure!(
            staged.is_subset(&ids) && excluded.is_subset(&ids),
            "unknown selection"
        );
    }
    Ok(json!({
        "revision":hash(&data["revision"])?,"status":status,"version":count(review,"version")?,
        "canApply":status=="approved" && review["canApply"] == true,
        "selection":selection,"focus":focus.filter(|key|ids.contains(key)),
        "staged":staged.len(),"excluded":excluded.len(),"operations":groups.len(),
        "conflicts":conflicts,"held":held,"eligibleJournalLinks":eligible,"eligibleByOperation":operations,"examples":examples,
        "meaning":"Examples are suggestions only. Use the review card to decide. Only verifiedCoverage with status verified establishes historical sales for this import. Do not add these to other totals or infer new postings, payments or stock movements."
    }))
}

fn coverage(data: &Value, task: &Value) -> Result<Value> {
    check_scope(data, task)?;
    let status = choice(data, "status", &["verified", "empty", "incomplete"])?;
    if status != "verified" {
        return Ok(json!({"status":status}));
    }
    let as_of = chrono::DateTime::parse_from_rfc3339(string(data, "asOf", 40)?)?;
    let totals = array(data, "totals", 32)?;
    ensure!(!totals.is_empty(), "missing verified totals");
    let mut currencies = BTreeSet::new();
    let mut verified = Vec::with_capacity(totals.len());
    let mut expected = 0;
    for total in totals {
        let currency = string(total, "currency", 3)?;
        let lines = count(total, "lines")?;
        let journals = count(total, "journals")?;
        let from = date(total, "from")?;
        let through = date(total, "through")?;
        let amount = decimal(total, "amount", 16)?;
        expected += lines;
        ensure!(
            currency.len() == 3
                && currency.bytes().all(|b| b.is_ascii_uppercase())
                && currencies.insert(currency)
                && journals > 0
                && journals <= lines
                && !from.is_null()
                && !through.is_null()
                && from.as_str() <= through.as_str()
                && (!amount.starts_with('0') || amount == "0" || amount.starts_with("0.")),
            "invalid verified coverage"
        );
        verified.push(
            json!({"currency":currency,"amount":amount,"lines":lines,"journals":journals,
            "from":from,"through":through}),
        );
    }
    // Task-level evidence must be complete, scoped to this task and unique.
    // Keep individual record contents out of the model context.
    let batches = source_batches(task)?;
    let mut seen = BTreeSet::new();
    for detail in array(data, "details", 16_000)? {
        ensure!(
            batches.contains(id(detail, "batchId")?) && seen.insert(id(detail, "recordId")?),
            "unscoped or duplicate history"
        );
    }
    ensure!(seen.len() as u64 == expected, "incomplete history");
    Ok(json!({"status":"verified","asOf":as_of.to_rfc3339(),"totals":verified}))
}

#[cfg(test)]
mod tests {
    use super::super::{summary_digest, ImportTaskReference, MAX_SUMMARY_BYTES};
    use super::*;

    fn task() -> Value {
        json!({"taskId":"a".repeat(32),"organizationId":"1","companyId":"4097","sourceReviews":[{"id":"7"}]})
    }

    #[test]
    fn optional_review_respects_the_original_receipt_budget() {
        let summary = task();
        let digest = summary_digest(&summary).expect("digest");
        let mut saved = AuthorizedImportTask {
            reference: ImportTaskReference {
                task_id: "a".repeat(32),
                company_id: "4097".into(),
            },
            read_at: "2026-01-15T12:00:00Z".into(),
            summary: summary.clone(),
            digest: digest.clone(),
        };
        saved.attach_review(json!({"extra":"x".repeat(MAX_SUMMARY_BYTES)}));
        assert_eq!(saved.summary, summary);
        assert_eq!(saved.digest, digest);
        saved.attach_review(unavailable());
        assert_ne!(saved.digest, digest);
        assert_eq!(saved.summary["changeset"]["status"], "unavailable");
    }

    fn review() -> Value {
        let mut data = task();
        data["version"] = json!(1);
        data["revision"] = json!("d".repeat(64));
        data["review"] = json!({
            "version":3,"status":"draft","selection":null,"focus":"9".repeat(64),
            "staged":[],"excluded":[],"note":"untrusted note",
        });
        data["groups"] = json!((1..=9).map(|i|json!({
            "id":i.to_string().repeat(64),"adapter":"journal","kind":"link","reason":"journal_match",
            "eligible":true,"holds":[],"targetId":"8","sources":[{"batchId":"7","label":"untrusted source"}],
            "record":"untrusted record","changes":[{"after":"untrusted value"}],
        })).collect::<Vec<_>>());
        data
    }

    #[test]
    fn native_and_historical_proposals_are_never_counted_as_posted_links() {
        let mut data = review();
        data["groups"][8]["adapter"] = json!("sku");
        data["groups"][8]["reason"] = json!("new_fact");
        data["groups"][8]["kind"] = json!("update");
        data["groups"][7]["adapter"] = json!("period_sale");
        data["groups"][7]["kind"] = json!("add");
        data["groups"][7]["reason"] = json!("new_fact");
        data["review"]["impact"] = json!([]);
        data["review"]["staged"] = json!(["9".repeat(64)]);
        data["review"]["selection"] = json!("c".repeat(64));
        data["review"]["effects"] =
            json!([{"adapter":"sku","groups":1,"lines":1,"currency":null,"amount":null}]);
        let summary = summarize_review(&data, &task()).unwrap();
        assert_eq!(summary["eligibleJournalLinks"], 7);
        assert_eq!(summary["eligibleByOperation"]["period_sale"], 1);
        assert_eq!(summary["eligibleByOperation"]["sku"], 1);
        assert!(!summary.to_string().contains("untrusted"));
        data["groups"][8]["blocker"] = json!("missing_product");
        assert!(summarize_review(&data, &task()).is_err());
    }

    #[test]
    fn examples_are_bounded_and_prioritize_the_saved_checkpoint_without_copying_text() {
        let mut data = review();
        data["groups"][1]["blocker"] = json!("missing_product");
        data["groups"][2]["blocker"] = json!("preview_limit");
        let summary = summarize_review(&data, &task()).expect("authorized comparison");
        assert_eq!(
            summary["examples"].as_array().expect("examples").len(),
            MAX_EXAMPLES
        );
        assert_eq!(summary["examples"][0]["groupId"], "9".repeat(64));
        assert_eq!(summary["examples"][0]["suggestion"], "review_link");
        assert_eq!(summary["examples"][2]["suggestion"], "confirm_product");
        assert_eq!(summary["eligibleJournalLinks"], 7);
        assert!(!summary.to_string().contains("untrusted"));
        data["groups"][0]["reason"] = json!("untrusted command");
        assert!(summarize_review(&data, &task()).is_err());
    }

    #[test]
    fn only_a_scoped_current_selection_can_be_explained_as_approved() {
        let mut data = review();
        data["review"]["status"] = json!("approved");
        data["review"]["staged"] = json!(["1".repeat(64)]);
        data["review"]["impact"] = json!([{"amount":"25","currency":"RWF","lines":1,"journals":1}]);
        assert!(summarize_review(&data, &task()).is_err());
        data["review"]["selection"] = json!("b".repeat(64));
        let initial = summarize_review(&data, &task()).expect("approved");
        assert_eq!(initial["selection"], "b".repeat(64));
        assert_eq!(initial["canApply"], false);
        data["review"]["canApply"] = json!(true);
        let authorized = summarize_review(&data, &task()).expect("authorized");
        assert_eq!(authorized["canApply"], true);
        assert_ne!(
            summary_digest(&initial).expect("digest"),
            summary_digest(&authorized).expect("grant digest")
        );
        data["review"]["selection"] = json!("c".repeat(64));
        let changed = summarize_review(&data, &task()).expect("new selection");
        assert_ne!(
            summary_digest(&authorized).expect("digest"),
            summary_digest(&changed).expect("changed digest")
        );
        data["groups"][0]["eligible"] = json!(false);
        assert!(summarize_review(&data, &task()).is_err());
        data["groups"][0]["eligible"] = json!(true);
        data["groups"][0]["sources"][0]["batchId"] = json!("8");
        assert!(summarize_review(&data, &task()).is_err());
    }

    #[test]
    fn review_and_coverage_reject_wrong_scope_and_unrecognized_versions() {
        let mut data = review();
        data["status"] = json!("empty");
        for key in ["organizationId", "companyId", "taskId", "version"] {
            let mut other = data.clone();
            other[key] = json!("other");
            assert!(summarize_review(&other, &task()).is_err());
            assert!(coverage(&other, &task()).is_err());
        }
    }

    #[test]
    fn only_verified_totals_enter_context_and_incomplete_never_means_zero() {
        let mut data = task();
        data["version"] = json!(1);
        data["details"] = json!([
            {"batchId":"7","recordId":"1","name":"untrusted"},
            {"batchId":"7","recordId":"2","name":"untrusted"},
        ]);
        data["totals"] = json!([{"currency":"RWF","amount":"200.5","lines":2,"journals":1,
            "from":"2024-06-03","through":"2024-06-03","description":"untrusted"}]);
        data["asOf"] = json!("2026-01-15T12:00:00.123456Z");
        data["status"] = json!("incomplete");
        assert_eq!(
            coverage(&data, &task()).expect("incomplete"),
            json!({"status":"incomplete"})
        );
        data["status"] = json!("verified");
        let summary = coverage(&data, &task()).expect("verified");
        assert_eq!(summary["totals"][0]["amount"], "200.5");
        assert!(!summary.to_string().contains("untrusted"));
        let mut duplicate = data.clone();
        duplicate["details"][1]["recordId"] = json!("1");
        assert!(coverage(&duplicate, &task()).is_err());
        let mut wrong_batch = data.clone();
        wrong_batch["details"][0]["batchId"] = json!("12");
        assert!(coverage(&wrong_batch, &task()).is_err());
        for (field, invalid) in [
            ("currency", json!("rwf")),
            ("amount", json!("1e4")),
            ("through", json!("2023-02-29")),
            ("journals", json!(0)),
        ] {
            let mut bad = data.clone();
            bad["totals"][0][field] = invalid;
            assert!(coverage(&bad, &task()).is_err(), "{field}");
        }
    }
}
