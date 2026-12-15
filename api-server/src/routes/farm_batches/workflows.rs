//! Company workflows are versioned by replacement. Batches reference an immutable
//! definition and record progress separately from stock and poultry observations.
use super::{
    authorize, company_id,
    model::{date, text_field, validate_request_key},
    native_links::{
        self,
        automation::{self, Automation},
        job_records::{Record, Source},
        NativeReader,
    },
    storage::{self, SCOPE},
    FarmAccess, FarmScope,
};
use crate::{cold_tier::pg_pool, error::ApiError, state::AppState, web_session::OrgSession};
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::NaiveDate;
use deadpool_postgres::{GenericClient, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Step {
    name: String,
    unit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    team: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    automation: Option<Automation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    fields: Vec<JobField>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    review: bool,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct JobField {
    label: String,
    kind: FieldKind,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum FieldKind {
    Text,
    Number,
    Check,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Details {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    values: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    record: Option<Record>,
}

impl Step {
    fn normalize(&mut self) -> Result<(), ApiError> {
        if let Some(team) = &mut self.team {
            *team = text_field("responsible team", team, 100)?;
        }
        if self.source == Some(Source::Payslip)
            || (self.source.is_some() && self.automation.is_some())
        {
            return Err(ApiError::BadRequest(
                "An automated step already defines its source".into(),
            ));
        }
        if self.fields.len() > 8 {
            return Err(ApiError::BadRequest(
                "each step allows up to eight custom fields".into(),
            ));
        }
        let mut labels = std::collections::HashSet::new();
        for field in &mut self.fields {
            field.label = text_field("field label", &field.label, 80)?;
            if !labels.insert(field.label.to_lowercase()) {
                return Err(ApiError::BadRequest(
                    "use distinct field labels per step".into(),
                ));
            }
        }
        Ok(())
    }

    fn validate(&self, details: &Details) -> Result<(), ApiError> {
        if details
            .minutes
            .is_some_and(|m| !(1..=1_000_000).contains(&m))
            || details.values.len() != self.fields.len()
        {
            return Err(ApiError::BadRequest(
                "check the work duration and required fields".into(),
            ));
        }
        let required = self
            .automation
            .as_ref()
            .map(Automation::source)
            .or(self.source);
        let supplied = details.record.as_ref().map(|r| r.source);
        if required.is_some() && required != supplied
            || supplied == Some(Source::Payslip) && required != supplied
        {
            return Err(ApiError::BadRequest("link the required ERP record".into()));
        }
        for (field, value) in self.fields.iter().zip(&details.values) {
            let valid = match field.kind {
                FieldKind::Text => text_field("custom field", value, 240)? == *value,
                FieldKind::Number => valid_decimal(value.strip_prefix('-').unwrap_or(value)),
                FieldKind::Check => value == "true",
            };
            if !valid {
                return Err(ApiError::BadRequest(format!(
                    "invalid value for {}",
                    field.label
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Workflow {
    pub id: String,
    name: String,
    kind: Kind,
    steps: Vec<Step>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Poultry,
    Production,
    Farming,
    Manufacturing,
    Service,
}

impl Workflow {
    pub(super) fn includes_step(&self, n: u8) -> bool {
        (1..=self.steps.len()).contains(&usize::from(n))
    }

    pub(super) fn is_production(&self) -> bool {
        self.kind != Kind::Poultry
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Setup {
    #[serde(deserialize_with = "company_id")]
    company_id: u64,
    request_key: String,
    replaces: Option<String>,
    name: String,
    kind: Kind,
    steps: Vec<Step>,
}

pub(super) fn parse_id(id: &str) -> Result<i64, ApiError> {
    id.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == id)
        .ok_or_else(|| ApiError::BadRequest("invalid workflow ID".into()))
}

impl Setup {
    fn normalize(&mut self) -> Result<(), ApiError> {
        validate_request_key(&self.request_key)?;
        self.name = text_field("workflow name", &self.name, 120)?;
        if !(2..=32).contains(&self.steps.len()) {
            return Err(ApiError::BadRequest(
                "a workflow needs 2 to 32 steps".into(),
            ));
        }
        let mut names = std::collections::HashSet::new();
        for step in &mut self.steps {
            step.normalize()?;
            step.name = text_field("step name", &step.name, 120)?;
            if !names.insert(step.name.to_lowercase()) {
                return Err(ApiError::BadRequest("use distinct step names".into()));
            }
            step.unit = step.unit.trim().to_owned();
            if !step.unit.is_empty() {
                text_field("step unit", &step.unit, 32)?;
            }
        }
        if self.kind != Kind::Service && self.steps.last().is_some_and(|step| step.unit.is_empty())
        {
            return Err(ApiError::BadRequest(
                "the last step requires an output unit".into(),
            ));
        }
        Ok(())
    }
}

pub(super) fn hide_setup(workflow: &mut Value) {
    if let Some(steps) = workflow["steps"].as_array_mut() {
        for step in steps {
            if let Some(config) = step.get_mut("automation") {
                *config = json!({"kind":config["kind"]});
            }
        }
    }
}

pub(super) async fn active(
    db: &impl GenericClient,
    scope: &FarmScope,
) -> Result<Vec<Value>, ApiError> {
    let rows = db
        .query(
            &format!(
                "SELECT id,name,kind,steps FROM lumiere_platform.batch_workflow
         WHERE {SCOPE} AND retired_at IS NULL ORDER BY lower(name),id"
            ),
            &[&scope.organization.to_string(), &scope.company.to_string()],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(rows
        .iter()
        .map(|row| {
            json!({
                "id": row.get::<_, i64>("id").to_string(), "name": row.get::<_, &str>("name"),
                "kind": row.get::<_, &str>("kind"), "steps": row.get::<_, Value>("steps"),
            })
        })
        .collect())
}

pub(super) async fn save(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(mut body): Json<Setup>,
) -> Result<Json<Value>, ApiError> {
    let scope = authorize(&state, &session, body.company_id, FarmAccess::Configure).await?;
    body.normalize()?;
    let context = native_links::context(&state, &session, scope.company)?;
    let reader = NativeReader {
        context: &context,
        scope: &scope,
    };
    for config in body.steps.iter().filter_map(|s| s.automation.as_ref()) {
        config.validate_setup(&reader).await?;
    }
    context.require_current_placement(&state.organization_placements)?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut db = pool.get().await.map_err(ApiError::internal)?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    let id = save_definition(&tx, &scope, body).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(json!({"data":{"id":id.to_string()}})))
}

pub(super) async fn save_definition(
    tx: &Transaction<'_>,
    scope: &FarmScope,
    mut body: Setup,
) -> Result<i64, ApiError> {
    body.normalize()?;
    let org = scope.organization.to_string();
    let company = scope.company.to_string();
    let replaces = body.replaces.as_deref().map(parse_id).transpose()?;
    let kind = match body.kind {
        Kind::Production => "production",
        Kind::Farming => "farming",
        Kind::Manufacturing => "manufacturing",
        Kind::Service => "service",
        Kind::Poultry => "poultry",
    };
    let steps = serde_json::to_value(body.steps).map_err(ApiError::internal)?;
    if let Some(row) = tx
        .query_opt(
            &format!(
        "SELECT id, name=$4 AND kind=$5 AND steps=$6 AND replaces IS NOT DISTINCT FROM $7 AS matches
         FROM lumiere_platform.batch_workflow WHERE {SCOPE} AND request_key=$3"
    ),
            &[
                &org,
                &company,
                &body.request_key,
                &body.name,
                &kind,
                &steps,
                &replaces,
            ],
        )
        .await
        .map_err(ApiError::internal)?
    {
        return row
            .get::<_, bool>("matches")
            .then(|| row.get("id"))
            .ok_or_else(storage::key_conflict);
    }
    if let Some(previous) = replaces {
        let changed = tx
            .execute(
                &format!(
                    "UPDATE lumiere_platform.batch_workflow SET retired_at=now()
             WHERE {SCOPE} AND id=$3 AND retired_at IS NULL"
                ),
                &[&org, &company, &previous],
            )
            .await
            .map_err(ApiError::internal)?;
        if changed != 1 {
            return Err(ApiError::Conflict(
                "workflow changed or is unavailable, reload before editing".into(),
            ));
        }
    }
    let row = tx
        .query_opt(
            "INSERT INTO lumiere_platform.batch_workflow
         (organization_id, company_id, request_key, name, kind, steps, replaces, created_by)
         VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8)
         ON CONFLICT DO NOTHING RETURNING id",
            &[
                &org,
                &company,
                &body.request_key,
                &body.name,
                &kind,
                &steps,
                &replaces,
                &scope.actor,
            ],
        )
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| ApiError::Conflict("workflow name or request already used".into()))?;
    Ok(row.get("id"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Completion {
    #[serde(deserialize_with = "company_id")]
    company_id: u64,
    request_key: String,
    expected_revision: i32,
    step_number: i32,
    #[serde(with = "date")]
    business_date: NaiveDate,
    quantity: Option<String>,
    note: Option<String>,
    #[serde(default)]
    details: Details,
}

// Keep quantities decimal through JSON and Postgres, rejecting implicit rounding.
fn valid_decimal(value: &str) -> bool {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    (1..=15).contains(&whole.len())
        && fraction.len() <= 6
        && !value.ends_with('.')
        && whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
}

fn valid_quantity(value: &str) -> bool {
    valid_decimal(value) && value.bytes().any(|b| matches!(b, b'1'..=b'9'))
}

pub(super) async fn complete(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Path(batch_id): Path<i64>,
    Json(body): Json<Completion>,
) -> Result<Json<Value>, ApiError> {
    let scope = authorize(&state, &session, body.company_id, FarmAccess::Write).await?;
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut db = pool.get().await.map_err(ApiError::internal)?;
    let tx = db.transaction().await.map_err(ApiError::internal)?;
    let context = native_links::context(&state, &session, scope.company)?;
    let reader = NativeReader {
        context: &context,
        scope: &scope,
    };
    let automated = record_verified_step(&tx, &scope, batch_id, &body, Some(&reader)).await?;
    context.require_current_placement(&state.organization_placements)?;
    tx.commit().await.map_err(ApiError::internal)?;
    drop(db);
    if automated {
        automation::run(&state, &session, &reader, batch_id, body.step_number).await?;
    }
    Ok(Json(json!({"data":{"stepNumber":body.step_number}})))
}

#[cfg(test)]
pub(super) async fn record_step(
    tx: &Transaction<'_>,
    scope: &FarmScope,
    batch_id: i64,
    body: &Completion,
) -> Result<(), ApiError> {
    record_verified_step(tx, scope, batch_id, body, None)
        .await
        .map(|_| ())
}

fn authorize_review(allowed: bool, actor: &str, previous: Option<&str>) -> Result<(), ApiError> {
    if !allowed {
        return Err(ApiError::Forbidden(
            "step sign-off requires approval permission".into(),
        ));
    }
    if previous == Some(actor) {
        return Err(ApiError::Forbidden(
            "a different person must sign off the preceding step".into(),
        ));
    }
    Ok(())
}

pub(super) async fn record_verified_step(
    tx: &Transaction<'_>,
    scope: &FarmScope,
    batch_id: i64,
    body: &Completion,
    reader: Option<&NativeReader<'_>>,
) -> Result<bool, ApiError> {
    validate_request_key(&body.request_key)?;
    let batch = storage::lock_batch(tx, scope, batch_id).await?;
    let step = usize::try_from(body.step_number)
        .ok()
        .and_then(|n| n.checked_sub(1))
        .and_then(|i| batch.workflow.as_ref()?.steps.get(i))
        .ok_or_else(|| ApiError::BadRequest("unknown workflow step".into()))?;
    step.validate(&body.details)?;
    let details = serde_json::to_value(&body.details).map_err(ApiError::internal)?;
    let measured = !step.unit.is_empty();
    if body.quantity.is_some() != measured
        || body.quantity.as_deref().is_some_and(|s| !valid_quantity(s))
    {
        return Err(ApiError::BadRequest(
            "enter a positive quantity with up to six decimal places only for measured steps"
                .into(),
        ));
    }
    let note = body
        .note
        .as_deref()
        .map(|s| text_field("step note", s, 500))
        .transpose()?;
    let org = scope.organization.to_string();
    let company = scope.company.to_string();
    let date = body.business_date.to_string();
    let row = tx.query_one(&format!(
        "SELECT count(*)::int AS completed, max(business_date)::text AS latest,
            (array_agg(recorded_by ORDER BY step_number DESC))[1] AS previous_actor,
            bool_or(step_number=$5 AND business_date=$6::text::date AND quantity IS NOT DISTINCT FROM $7::text::numeric
                AND note IS NOT DISTINCT FROM $8 AND details=$9) FILTER (WHERE request_key=$4) AS replay
         FROM lumiere_platform.batch_step_completion WHERE {SCOPE} AND batch_id=$3"
    ), &[&org,&company,&batch_id,&body.request_key,&body.step_number,&date,&body.quantity,&note,&details]).await.map_err(ApiError::internal)?;
    if let Some(matches) = row.get::<_, Option<bool>>("replay") {
        return if matches {
            Ok(step.automation.is_some())
        } else {
            Err(storage::key_conflict())
        };
    }
    if tx.query_opt(&format!("SELECT 1 FROM lumiere_platform.job_automation WHERE {SCOPE} AND batch_id=$3 AND outcome<>'verified' LIMIT 1"),&[&org,&company,&batch_id]).await.map_err(ApiError::internal)?.is_some(){
        return Err(ApiError::Conflict("Verify the preceding ERP action first".into()));
    }
    storage::require_revision(&batch, Some(body.expected_revision))?;
    if body.step_number != row.get::<_, i32>("completed") + 1 {
        return Err(ApiError::Conflict("complete the next step in order".into()));
    }
    if body.business_date < batch.input.start_date
        || body.business_date > scope.local_date
        || row
            .get::<_, Option<&str>>("latest")
            .is_some_and(|last| last > date.as_str())
    {
        return Err(ApiError::BadRequest(
            "step date must fall between the start or previous step and today".into(),
        ));
    }
    if step.review {
        let allowed = reader.is_some_and(|r| {
            let access = r.context.field_access();
            stdb_auth::permission_allowed(access, "company", "write")
                || stdb_auth::permission_allowed(access, "farm_batch", "approve")
        });
        authorize_review(allowed, &scope.actor, row.get("previous_actor"))?;
    }
    let mut intent = None;
    if let Some(record) = &body.details.record {
        let verifier =
            reader.ok_or_else(|| ApiError::Forbidden("source access required".into()))?;
        if let Some(action) = &step.automation {
            let target = record.target()?;
            intent = Some((action, target, action.prepare(verifier, target).await?));
        } else {
            record.verify(verifier).await?;
        }
    }
    tx.execute(
        "INSERT INTO lumiere_platform.batch_step_completion
         (organization_id,company_id,batch_id,request_key,step_number,business_date,quantity,note,recorded_by,details)
         VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6::text::date,$7::text::numeric,$8,$9,$10)",
        &[&org,&company,&batch_id,&body.request_key,&body.step_number,&date,&body.quantity,&note,&scope.actor,&details]
    ).await.map_err(ApiError::internal)?;
    if let Some((action, target, baseline)) = intent {
        action
            .enqueue(tx, scope, batch_id, body.step_number, target, &baseline)
            .await?;
    }
    tx.execute(
        &format!(
            "UPDATE lumiere_platform.farm_batch SET revision=revision+1 WHERE {SCOPE} AND id=$3"
        ),
        &[&org, &company, &batch_id],
    )
    .await
    .map_err(ApiError::internal)?;
    Ok(step.automation.is_some())
}

pub(super) async fn history(
    tx: &Transaction<'_>,
    scope: &FarmScope,
    batch_id: i64,
    as_of: NaiveDate,
) -> Result<Vec<Value>, ApiError> {
    let rows = tx
        .query(
            &format!(
                "SELECT step_number,business_date::text,trim_scale(quantity)::text AS quantity,note,details,recorded_by=$5 AS mine,
              (SELECT jsonb_build_object('kind',a.action,'status',a.outcome,'resultId',a.result_id::text)
               FROM lumiere_platform.job_automation a WHERE
               (a.organization_id,a.company_id,a.batch_id,a.step_number)=(c.organization_id,c.company_id,c.batch_id,c.step_number)) AS automation
         FROM lumiere_platform.batch_step_completion c WHERE {SCOPE} AND batch_id=$3
           AND business_date <= $4::text::date ORDER BY step_number"
            ),
            &[
                &scope.organization.to_string(),
                &scope.company.to_string(),
                &batch_id,
                &as_of.to_string(), &scope.actor,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(rows.iter().map(|row| json!({
        "automation":row.get::<_,Option<Value>>("automation"),
        "details":row.get::<_, Value>("details"),"mine":row.get::<_,bool>("mine"),
        "stepNumber": row.get::<_,i32>("step_number"), "businessDate": row.get::<_,&str>("business_date"),
        "quantity": row.get::<_,Option<&str>>("quantity"), "note": row.get::<_,Option<&str>>("note"),
    })).collect())
}

// Do not return an ID after access is revoked or a record becomes ineligible.
// Historical progress stays visible even when the current source cannot be checked.
pub(super) async fn check_records(rows: &mut [Value], reader: &NativeReader<'_>) {
    use futures_util::{stream, StreamExt};
    stream::iter(rows.iter_mut())
        .for_each_concurrent(4, |row| async move {
            if let Some(raw) = row["details"].get("record") {
                let Ok(reference) = serde_json::from_value::<Record>(raw.clone()) else {
                    row["details"]["record"] = Value::Null;
                    row["recordUnavailable"] = json!(true);
                    if row["automation"].is_object() {
                        row["automation"]["resultId"] = Value::Null;
                    }
                    return;
                };
                if reference
                    .verify_history(reader, row["automation"]["kind"] == "consume")
                    .await
                    .is_err()
                {
                    if row["automation"].is_object() {
                        row["automation"]["resultId"] = Value::Null;
                    }
                    row["details"]["record"] = Value::Null;
                    row["recordUnavailable"] = json!(true);
                } else if !automation::can_view_receipt(reader, &row["automation"]).await {
                    row["automation"]["resultId"] = Value::Null;
                }
            }
        })
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_off_requires_an_authorized_person_distinct_from_the_previous_operator() {
        assert!(authorize_review(true, "lead", Some("operator")).is_ok());
        assert!(authorize_review(true, "lead", None).is_ok());
        assert!(authorize_review(true, "operator", Some("operator")).is_err());
        assert!(authorize_review(false, "lead", Some("operator")).is_err());
    }

    #[test]
    fn manufacturing_requires_the_specified_source_and_every_quality_check() {
        let step: Step = serde_json::from_value(json!({
            "name":"Inspect","source":"manufacturing","unit":"pieces",
            "fields":[{"kind":"check","label":"Quality check"}]
        }))
        .unwrap();
        let data = |source: &str, value: &str| {
            serde_json::from_value::<Details>(json!({
                "values":[value], "record":{"source":source,"id":"2"}
            }))
            .unwrap()
        };
        assert!(step.validate(&data("manufacturing", "true")).is_ok());
        assert!(step.validate(&data("transfer", "true")).is_err());
        assert!(step.validate(&data("manufacturing", "false")).is_err());
        assert!(step
            .validate(&Details {
                values: vec!["true".into()],
                ..Details::default()
            })
            .is_err());
    }

    #[test]
    fn step_quantities_are_positive_exact_decimals() {
        for value in ["1", "25.6", "0.000001", "999999999999999.999999"] {
            assert!(valid_quantity(value));
        }
        for value in [
            "",
            "0.00",
            "-1",
            "NaN",
            "1e10",
            ".3",
            "1.",
            "1.2.3",
            "1.2345678",
            "1000000000000000",
        ] {
            assert!(!valid_quantity(value));
        }
    }

    #[test]
    fn definitions_require_distinct_steps_and_an_output_unit() {
        let setup = |steps: Value| {
            serde_json::from_value::<Setup>(json!({
            "requestKey":"create", "companyId":"10", "name":"Dairy", "kind":"production", "steps":steps
        })).unwrap().normalize()
        };
        let mix = json!({"name":"Mix","unit":""});
        let pack = json!({"name":"Pack","unit":"kg"});
        assert!(setup(json!([mix, pack])).is_ok());
        assert!(setup(json!([pack])).is_err());
        assert!(setup(json!([pack, mix])).is_err());
        assert!(setup(json!([{"name":" pack ","unit":""},pack])).is_err());
        assert!(setup(json!([{"name":" ","unit":""},pack])).is_err());
    }
}
