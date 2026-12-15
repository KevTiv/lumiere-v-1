//! Evidence selected in the source module. Only the typed reference is retained.
//! The source owns its lifecycle, field access and financial effects.
use super::super::{authorize, FarmAccess, FarmScope};
use super::{enum_is, field, NativeReader, NativeResource};
use crate::{cold_tier::pg_pool, error::ApiError, state::AppState, web_session::OrgSession};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use serde_json::Value;
use std::sync::Arc;
use stdb_auth::permission_allowed;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::routes::farm_batches) enum Source {
    Purchase,
    Transfer,
    Manufacturing,
    Project,
    Task,
    Timesheet,
    Sale,
    Invoice,
    Payslip,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::routes::farm_batches) struct Record {
    pub source: Source,
    id: String,
}

impl Source {
    fn resource(self) -> (&'static str, NativeResource) {
        let (module, key, fields): (_, _, &'static [&'static str]) = match self {
            Self::Payslip => ("module:hr", "payslips", &["state"]),
            Self::Purchase => ("module:purchasing", "purchase-orders", &["state"]),
            Self::Transfer => ("module:inventory", "stock-pickings", &["state"]),
            Self::Manufacturing => ("module:manufacturing", "mrp-productions", &["state"]),
            Self::Project => ("module:projects", "projects", &["active"]),
            Self::Task => ("module:projects", "tasks", &["state"]),
            Self::Timesheet => ("module:projects", "timesheets", &["validation_status"]),
            Self::Sale => ("module:sales", "sale-orders", &["state"]),
            Self::Invoice => (
                "module:accounting",
                "account-moves",
                &["state", "move_type"],
            ),
        };
        (
            module,
            NativeResource {
                key,
                fields,
                company_scoped: true,
            },
        )
    }

    fn eligible(self, row: &Value) -> Result<bool, ApiError> {
        let state = |name| enum_is(row, "state", "state", name);
        match self {
            Self::Payslip => Ok(state("Verify")? || state("Done")?),
            Self::Project => Ok(field(row, "active", "active")?.as_bool() == Some(true)),
            Self::Purchase => Ok(state("purchase")? || state("done")?),
            Self::Sale => Ok(state("sale")? || state("done")?),
            Self::Timesheet => enum_is(row, "validationStatus", "validation_status", "validated"),
            Self::Invoice => {
                Ok(state("posted")? && enum_is(row, "moveType", "move_type", "OutInvoice")?)
            }
            Self::Task | Self::Transfer | Self::Manufacturing => state("done"),
        }
    }
}

impl Record {
    pub(in crate::routes::farm_batches) fn target(&self) -> Result<u64, ApiError> {
        self.id
            .parse::<u64>()
            .ok()
            .filter(|n| *n > 0 && n.to_string() == self.id)
            .ok_or_else(|| ApiError::BadRequest("invalid source record ID".into()))
    }
    pub(in crate::routes::farm_batches) async fn verify(
        &self,
        reader: &NativeReader<'_>,
    ) -> Result<(), ApiError> {
        self.verify_history(reader, false).await
    }

    async fn read(&self, reader: &NativeReader<'_>) -> Result<Value, ApiError> {
        let (module, resource) = self.source.resource();
        if !permission_allowed(reader.context.field_access(), module, "read") {
            return Err(ApiError::Forbidden(
                "Access to the source module is required".into(),
            ));
        }
        reader.read(resource, self.target()?).await
    }

    pub(in crate::routes::farm_batches) async fn verify_history(
        &self,
        reader: &NativeReader<'_>,
        consumption: bool,
    ) -> Result<(), ApiError> {
        let row = self.read(reader).await?;
        let consuming = consumption
            && self.source == Source::Manufacturing
            && (enum_is(&row, "state", "state", "Progress")?
                || enum_is(&row, "state", "state", "ToClose")?);
        if !consuming && !self.source.eligible(&row)? {
            return Err(ApiError::Conflict(
                "The source record does not meet the step requirements".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::routes::farm_batches) struct RelatedQuery {
    company_id: u64,
    source: Source,
    id: String,
}

pub(in crate::routes::farm_batches) async fn related(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<RelatedQuery>,
) -> Result<Json<Value>, ApiError> {
    let scope = authorize(&state, &session, query.company_id, FarmAccess::Read).await?;
    let context = super::context(&state, &session, query.company_id)?;
    let source = Record {
        source: query.source,
        id: query.id,
    };
    let reader = NativeReader {
        context: &context,
        scope: &scope,
    };
    // A generated draft or an active material order can link back to its
    // automation, but cannot be used as manually completed evidence.
    let row = source.read(&reader).await?;
    let evidence = source.source.eligible(&row)?;
    let automatic = match source.source {
        Source::Invoice => {
            enum_is(&row, "moveType", "move_type", "OutInvoice")?
                && enum_is(&row, "state", "state", "Draft")?
        }
        Source::Manufacturing => {
            enum_is(&row, "state", "state", "Progress")?
                || enum_is(&row, "state", "state", "ToClose")?
        }
        _ => false,
    };
    if !evidence && !automatic {
        return Ok(Json(json!({"data":[]})));
    }
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let db = pool.get().await.map_err(ApiError::internal)?;
    let data = related_jobs(&db, &scope, &source, evidence).await?;
    context.require_current_placement(&state.organization_placements)?;
    Ok(Json(json!({"data":data})))
}

pub(in crate::routes::farm_batches) async fn related_jobs(
    db: &impl deadpool_postgres::GenericClient,
    scope: &FarmScope,
    record: &Record,
    include_evidence: bool,
) -> Result<Vec<Value>, ApiError> {
    let action = match record.source {
        Source::Invoice => Some("invoice"),
        Source::Manufacturing => Some("consume"),
        _ => None,
    };
    let rows=db.query(
        "SELECT b.id, b.reference FROM lumiere_platform.farm_batch b JOIN (
            SELECT batch_id FROM lumiere_platform.batch_step_completion
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
              AND $4 AND details ? 'record' AND details->'record'=$3
            UNION
            SELECT batch_id FROM lumiere_platform.job_automation
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
              AND action=$5 AND ((action='invoice' AND outcome='verified' AND result_id=$6::text::numeric)
                OR (action='consume' AND target_id=$6::text::numeric))
        ) jobs ON jobs.batch_id=b.id
        WHERE b.organization_id=$1::text::numeric AND b.company_id=$2::text::numeric
        ORDER BY b.id DESC LIMIT 10",
        &[&scope.organization.to_string(),&scope.company.to_string(),&json!(record),&include_evidence,&action,&record.id]
    ).await.map_err(ApiError::internal)?;
    Ok(rows.iter().map(|row| json!({"id":row.get::<_,i64>("id").to_string(),"reference":row.get::<_,&str>("reference")})).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sources_require_a_registered_company_resource_and_eligible_state() {
        let cases = [
            (Source::Project, json!({"active":true})),
            (Source::Task, json!({"state":{"tag":"Done"}})),
            (Source::Timesheet, json!({"validation_status":"validated"})),
            (Source::Transfer, json!({"state":"done"})),
            (Source::Manufacturing, json!({"state":{"Done":[]}})),
            (Source::Purchase, json!({"state":"Purchase"})),
            (Source::Sale, json!({"state":"Sale"})),
            (
                Source::Invoice,
                json!({"state":"Posted","moveType":"OutInvoice"}),
            ),
        ];
        for (source, row) in cases {
            let (_, resource) = source.resource();
            assert!(resource.company_scoped);
            assert!(
                stdb_auth::registry_get(resource.key).is_some(),
                "{}",
                resource.key
            );
            assert!(source.eligible(&row).unwrap());
            assert!(!source
                .eligible(&json!({"state":"Draft","active":false,"validationStatus":"submitted"}))
                .unwrap());
        }
        assert!(!Source::Invoice
            .eligible(&json!({"state":"Posted","move_type":"InInvoice"}))
            .unwrap());
    }
}
