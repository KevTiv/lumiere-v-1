//! An authorized task's saved approvals and receipts only. Release pins,
//! role tests and native snapshots must come from independent evidence.
#[cfg(test)]
mod tests;

use super::{coverage_digest, digest, stale, ApiError, CoverageRow, Task, Transaction};
use crate::wire_format::{lower_hex, positive_decimal_id};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn actor_digest(task: &Task<'_>, actor: &str) -> Result<String, ApiError> {
    // Deliberately unlinkable across organizations, companies and requests.
    digest(&(
        "changeset-evidence-actor-v1",
        &task.org,
        &task.company,
        task.request,
        actor,
    ))
}

fn groups(ids: Value) -> Result<Vec<String>, ApiError> {
    let ids: Vec<String> = serde_json::from_value(ids).map_err(|_| stale())?;
    if ids.is_empty()
        || ids.iter().any(|id| !lower_hex(id, 64))
        || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
    {
        return Err(stale());
    }
    Ok(ids)
}

struct Detail {
    source_row: u32,
    checksum: String,
    row: CoverageRow,
}

#[derive(Default)]
struct Coverage {
    journal: String,
    group: String,
    details: Vec<Detail>,
}

impl Coverage {
    fn append(&mut self, group: String, journal: String, detail: Detail) -> Result<(), ApiError> {
        if self.details.is_empty() {
            self.journal = journal.clone();
            self.group = group.clone();
        }
        let row = &detail.row;
        if self.journal != journal
            || self.group != group
            || !lower_hex(&group, 64)
            || positive_decimal_id(&journal).is_none()
            || detail.source_row == 0
            || !lower_hex(&detail.checksum, 64)
            || row.record <= 0
            || row.item <= 0
            || row.batch <= 0
            || row.revision <= 0
            || positive_decimal_id(&row.product).is_none()
            || row.facts["productId"] != row.product
            || self
                .details
                .last()
                .is_some_and(|last| last.row.record >= row.record)
        {
            return Err(stale());
        }
        self.details.push(detail);
        Ok(())
    }

    fn attach(self, receipt: &mut Value, approved: &[String]) -> Result<(), ApiError> {
        if receipt["targetId"] != self.journal
            || !approved.contains(&self.group)
            || self.details.is_empty()
        {
            return Err(stale());
        }
        let mut references = Vec::new();
        let mut rows = Vec::new();
        for detail in self.details {
            let row = detail.row;
            references.push(json!({"recordId":row.record.to_string(),"batchId":row.batch.to_string(),
                "itemId":row.item.to_string(),"revision":row.revision,"productId":row.product,
                "row":detail.source_row,"sourceSha256":detail.checksum,"factsDigest":digest(&row.facts)?}));
            rows.push(row);
        }
        if coverage_digest(&self.journal, &rows)? != receipt["readback"] {
            return Err(stale());
        }
        receipt["groupId"] = json!(self.group);
        receipt["journalId"] = json!(self.journal);
        receipt["recordIds"] = json!(rows
            .iter()
            .map(|r| r.record.to_string())
            .collect::<Vec<_>>());
        receipt["coverageReferences"] = json!(references);
        Ok(())
    }
}

// A period observation produces one receipt per source row. Read one extra
// receipt to detect overflow without returning a partial audit trail.
const MAX_RECEIPTS: usize = 1_024;

fn check_size(approvals: usize, receipts: usize, lines: usize) -> Result<(), ApiError> {
    if approvals > 128 || receipts > MAX_RECEIPTS || lines > 1_024 {
        return Err(ApiError::Unprocessable(
            "Saved evidence exceeds the export limit".into(),
        ));
    }
    Ok(())
}

pub(super) async fn evidence(tx: &Transaction<'_>, task: &Task<'_>) -> Result<Value, ApiError> {
    let params = &task.params();
    let approvals = tx
        .query(include_str!("export/approvals.sql"), params)
        .await
        .map_err(ApiError::internal)?;
    let [org, company, creator, request] = *params;
    let receipts = tx
        .query(
            include_str!("export/receipts.sql"),
            &[org, company, creator, request, &(MAX_RECEIPTS as i64 + 1)],
        )
        .await
        .map_err(ApiError::internal)?;
    let lines = tx
        .query(include_str!("export/coverage.sql"), params)
        .await
        .map_err(ApiError::internal)?;
    check_size(approvals.len(), receipts.len(), lines.len())?;
    let mut coverage = BTreeMap::<String, Coverage>::new();
    for line in lines {
        let text = |field: &str| line.get::<_, Option<String>>(field).ok_or_else(stale);
        coverage.entry(text("operation_id")?).or_default().append(
            text("group_id")?,
            text("journal_id")?,
            Detail {
                source_row: text("source_row")?.parse().map_err(|_| stale())?,
                checksum: text("source_checksum")?,
                row: CoverageRow {
                    record: line.get("record_id"),
                    batch: line.get("batch_id"),
                    item: line.get("item_id"),
                    revision: line.get("source_revision"),
                    product: text("product_id")?,
                    day: text("day")?,
                    facts: line.get::<_, Option<Value>>("facts").ok_or_else(stale)?,
                },
            },
        )?;
    }

    let mut approved = BTreeMap::new();
    let mut decisions = Vec::new();
    for row in approvals {
        let actor = actor_digest(task, row.get("approver"))?;
        let grant: i32 = row.get("grant_revision");
        let selection: String = row.get("selection");
        let revision = row
            .get::<_, Option<String>>("comparison")
            .filter(|s| lower_hex(s, 64))
            .ok_or_else(stale)?;
        let ids = groups(row.get::<_, Option<Value>>("groups").ok_or_else(stale)?)?;
        decisions.push(
            json!({"actorDigest":actor,"grant":grant,"selection":selection,"revision":revision,
            "groupIds":ids,"approvedAt":row.get::<_,String>("approved_at")}),
        );
        if approved.insert((selection, actor, grant), ids).is_some() {
            return Err(stale());
        }
    }
    let mut results = Vec::new();
    for row in receipts {
        let executor = actor_digest(task, row.get("executor"))?;
        let grant: i32 = row.get("grant_revision");
        let selection: String = row.get("selection");
        let ids = approved
            .get(&(selection.clone(), executor.clone(), grant))
            .ok_or_else(stale)?;
        let target: &str = row.get("target_id");
        let operation: &str = row.get("operation_id");
        let kind: &str = row.get("operation_type");
        if row.get::<_, &str>("executor") != row.get::<_, &str>("approver")
            || positive_decimal_id(target).is_none()
        {
            return Err(stale());
        }
        let mut receipt = json!({"executorDigest":executor,"grant":grant,"selection":selection,
            "status":"verified","operationId":operation,"operationType":kind,"targetId":target,
            "readback":row.get::<_,String>("readback"),"verifiedAt":row.get::<_,String>("verified_at")});
        if kind == "journal" {
            if operation != digest(&("posted-shop-sale", &task.org, &task.company, target))? {
                return Err(stale());
            }
            coverage
                .remove(operation)
                .ok_or_else(stale)?
                .attach(&mut receipt, ids)?;
        }
        results.push(receipt);
    }
    if !coverage.is_empty() {
        return Err(stale());
    }
    Ok(
        json!({"version":1,"scope":{"organizationId":task.org,"companyId":task.company,"taskId":task.request},
        "approvals":decisions,"receipts":results}),
    )
}
