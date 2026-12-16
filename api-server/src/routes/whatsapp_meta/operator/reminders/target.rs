//! An approval URL identifies an existing request. It carries no authority.
use super::{denied, ApiError};
use crate::{
    auth_password::identity_cell_to_hex,
    routes::whatsapp_meta::{
        operator::{projection::Detail, source},
        protocol::{enum_tag, field, row_u64},
    },
    session::parse_stdb_identity_hex,
    state::AppState,
    trusted_context::TrustedOperationContext,
    workflow_reads::{read_work_board, WorkBoardRequest, WorkTaskReadbackRequest},
};
use serde::Deserialize;
use serde_json::Value;

pub(super) const PREFIX: &str = "Lumière review request. Sign in to review ";
const MARKER: &str = "lumiere:staff-review:v1:";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::routes::whatsapp_meta::operator) enum Kind {
    Warehouse,
    Task,
}

#[derive(Clone, Copy)]
pub(super) struct Target {
    pub kind: Kind,
    pub id: u64,
    pub company: u64,
}

impl Target {
    pub(super) fn key(self) -> String {
        let kind = match self.kind {
            Kind::Warehouse => "warehouse",
            Kind::Task => "task",
        };
        format!("{MARKER}{kind}:{}", self.id)
    }

    pub(super) fn from_key(key: &str, company: u64) -> Result<Self, ApiError> {
        let (kind, id) = key
            .strip_prefix(MARKER)
            .and_then(|value| value.split_once(':'))
            .ok_or_else(denied)?;
        let target = Self {
            kind: match kind {
                "warehouse" => Kind::Warehouse,
                "task" => Kind::Task,
                _ => return Err(denied()),
            },
            id: id.parse().map_err(|_| denied())?,
            company,
        };
        if target.id == 0 || target.key() != key {
            return Err(denied());
        }
        Ok(target)
    }

    pub(super) fn body(self, app_url: &str) -> Result<String, ApiError> {
        let origin = url::Url::parse(app_url).map_err(|_| denied())?;
        if origin.scheme() != "https"
            || origin.origin().ascii_serialization() != app_url.trim_end_matches('/')
        {
            return Err(denied());
        }
        let base = origin.origin().ascii_serialization();
        let Self { kind, id, company } = self;
        Ok(match kind {
            Kind::Warehouse => format!("{PREFIX}the warehouse count at {base}/warehouse?tab=cycle-counts&reviewIntent={id}&reviewCompany={company}"),
            Kind::Task => format!("{PREFIX}the approval request at {base}/approvals?taskId={id}&taskCompany={company}"),
        })
    }

    pub(super) async fn resolve(
        self,
        state: &AppState,
        context: &TrustedOperationContext,
    ) -> Result<String, ApiError> {
        let row = match self.kind {
            Kind::Warehouse => {
                source::read(
                    state,
                    context,
                    self.company,
                    Detail::WarehouseReview,
                    self.id,
                )
                .await?
            }
            Kind::Task => {
                let resource = "workflow-human-tasks";
                let scope = Some("finance");
                let exact = WorkTaskReadbackRequest::parse(
                    resource,
                    scope,
                    Some(self.id),
                    None,
                    None,
                    None,
                    None,
                )?;
                let request = WorkBoardRequest::parse(
                    resource,
                    Some(self.company),
                    scope,
                    Some("eligible"),
                    None,
                    None,
                    Some(1),
                )?
                .ok_or_else(denied)?
                .with_readback(exact)?;
                let page = read_work_board(&state.stdb, context, request).await?;
                page.rows.into_iter().next().ok_or_else(denied)?
            }
        };
        self.reviewer(&row, context.organization_id(), context.actor_identity())
    }

    pub(super) fn reviewer(self, row: &Value, org: u64, actor: &str) -> Result<String, ApiError> {
        if self.id == 0
            || self.company == 0
            || row_u64(row, "organization_id") != Some(org)
            || row_u64(row, "company_id") != Some(self.company)
            || row_u64(row, "id") != Some(self.id)
        {
            return Err(denied());
        }
        let identity = |key| field(row, key).and_then(identity_cell_to_hex);
        let reviewer = match self.kind {
            Kind::Warehouse => {
                if identity("create_uid").as_deref() != Some(actor)
                    || row["status"] != "awaiting_approval"
                    || field(row, "op_type").and_then(Value::as_str) != Some("cycle_count_line")
                {
                    return Err(denied());
                }
                let metadata: Value =
                    serde_json::from_str(row["metadata"].as_str().ok_or_else(denied)?)
                        .map_err(|_| denied())?;
                if metadata["review"] != "manager" {
                    return Err(denied());
                }
                metadata["reviewer"]
                    .as_str()
                    .and_then(parse_stdb_identity_hex)
            }
            Kind::Task => {
                if identity("requested_by").as_deref() != Some(actor)
                    || enum_tag(&row["status"]) != Some("Claimed")
                {
                    return Err(denied());
                }
                identity("claimed_by")
                    .as_deref()
                    .and_then(parse_stdb_identity_hex)
            }
        };
        reviewer.filter(|id| id != actor).ok_or_else(denied)
    }
}
