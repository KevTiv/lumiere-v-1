//! Draft purchase orders created through the actor-owned idempotent operation.

use std::{collections::HashSet, time::Duration};

use chrono::NaiveDate;
use lumiere_policy_core::{Grant, allows_in_module};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::expenses::ExpensePricelist;
use crate::wire::{Data, aliased, identity_value, row_id};
use crate::{ClientError, DesktopClient, Scope, Scoped, SessionSnapshot};

const CREATIONS: &str = "/api/query/purchase-order-creations";
const CREATE: &str = "/api/operations/erp.create_purchase_order_once";
const READBACK_ATTEMPTS: usize = 6;
const MAX_FIELD_BYTES: usize = 4096;

#[derive(Clone, Debug)]
pub struct PurchaseChoice {
    pub id: u64,
    pub name: String,
}

#[derive(Clone, Debug)]
pub struct PurchaseOrderChoices {
    pub vendors: Vec<PurchaseChoice>,
    pub pricelists: Vec<ExpensePricelist>,
    pub terms: Vec<PurchaseChoice>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PurchaseOrderInput {
    pub vendor_id: u64,
    pub pricelist_id: u64,
    pub payment_term_id: Option<u64>,
    pub vendor_reference: Option<String>,
    pub origin: Option<String>,
    pub notes: Option<String>,
    pub expected_delivery: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PurchaseOrderCheckpoint {
    version: u8,
    actor: String,
    organization_id: u64,
    company_id: u64,
    operation_key: String,
    currency_id: u64,
    input: PurchaseOrderInput,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PurchaseOrderError {
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("check the vendor, price list, payment term, and expected delivery date")]
    InvalidInput,
    #[error("the saved purchase order belongs to a different account or company")]
    WrongScope,
    #[error("the vendor, price list, or payment terms changed before the order could be submitted")]
    ChoicesChanged,
    #[error("the purchase order was rejected (HTTP {0})")]
    Rejected(u16),
    #[error("the purchase order is unconfirmed. Check the saved request before trying again")]
    Unconfirmed,
}

pub fn can_create_purchase_order(session: &SessionSnapshot) -> bool {
    let grants: Vec<_> = session
        .org_permissions
        .iter()
        .map(|grant| Grant {
            resource: &grant.resource,
            action: &grant.action,
            allow: grant.allow,
        })
        .collect();
    allows_in_module(
        session.is_superuser,
        &session.role_permissions,
        &grants,
        "purchase_order",
        "create",
        Some("purchasing"),
    )
}

impl DesktopClient {
    pub async fn load_purchase_order_choices(
        &self,
    ) -> Result<Scoped<PurchaseOrderChoices>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let company = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self
            .purchase_order_choices(&bearer, &session, company)
            .await;
        self.finish_read(session.scope, result)
    }

    pub fn prepare_purchase_order(
        &self,
        choices: &Scoped<PurchaseOrderChoices>,
        operation_key: String,
        input: PurchaseOrderInput,
    ) -> Result<PurchaseOrderCheckpoint, PurchaseOrderError> {
        let (_, session) = self.request_session()?;
        if session.scope != choices.scope {
            return Err(ClientError::Stale.into());
        }
        if !can_create_purchase_order(&session) {
            return Err(ClientError::Denied.into());
        }
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let currency_id =
            selected_currency(&choices.data, &input).ok_or(PurchaseOrderError::ChoicesChanged)?;
        let checkpoint = PurchaseOrderCheckpoint {
            version: 1,
            actor: session.identity_hex,
            organization_id: session.organization_id,
            company_id,
            operation_key,
            currency_id,
            input,
        };
        checkpoint.validate()?;
        Ok(checkpoint)
    }

    pub async fn check_purchase_order(
        &self,
        scope: Scope,
        checkpoint: &PurchaseOrderCheckpoint,
    ) -> Result<Scoped<Option<u64>>, PurchaseOrderError> {
        let (bearer, session) = self.request_session()?;
        checkpoint.verify_scope(&session, scope)?;
        let result = self.purchase_order_receipt(&bearer, checkpoint).await;
        Ok(self.finish_read(scope, result)?)
    }

    pub async fn create_purchase_order(
        &self,
        scope: Scope,
        checkpoint: &PurchaseOrderCheckpoint,
    ) -> Result<Scoped<u64>, PurchaseOrderError> {
        let (bearer, session) = self.request_session()?;
        checkpoint.verify_scope(&session, scope)?;
        if let Some(id) = self.check_purchase_order(scope, checkpoint).await?.data {
            return Ok(Scoped { data: id, scope });
        }
        if !can_create_purchase_order(&session) {
            return Err(ClientError::Denied.into());
        }
        let choices = self
            .purchase_order_choices(&bearer, &session, checkpoint.company_id)
            .await;
        let choices = self.finish_read(scope, choices)?.data;
        if selected_currency(&choices, &checkpoint.input) != Some(checkpoint.currency_id) {
            return Err(PurchaseOrderError::ChoicesChanged);
        }
        let command = checkpoint.command()?;
        if !self.is_current(scope) {
            return Err(ClientError::Stale.into());
        }

        let dispatch = self.post_operation(&bearer, CREATE, &command).await;
        let rejection = match dispatch {
            Err(ClientError::Unauthenticated) => {
                let _ = self.finish_read(scope, Err::<(), _>(ClientError::Unauthenticated));
                return Err(PurchaseOrderError::Rejected(401));
            }
            Err(ClientError::Denied) => Some(403),
            Err(ClientError::Http(status @ (400 | 422))) => Some(status),
            _ => None,
        };
        let attempts = if rejection.is_some() {
            1
        } else {
            READBACK_ATTEMPTS
        };
        for index in 0..attempts {
            if index != 0 {
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            match self.check_purchase_order(scope, checkpoint).await {
                Ok(Scoped {
                    data: Some(id),
                    scope,
                }) => return Ok(Scoped { data: id, scope }),
                Ok(_)
                | Err(PurchaseOrderError::Client(
                    ClientError::Transport | ClientError::Http(500..=599),
                )) => {}
                Err(_) => break,
            }
        }
        Err(rejection.map_or(
            PurchaseOrderError::Unconfirmed,
            PurchaseOrderError::Rejected,
        ))
    }

    async fn purchase_order_choices(
        &self,
        bearer: &str,
        session: &SessionSnapshot,
        company: u64,
    ) -> Result<PurchaseOrderChoices, ClientError> {
        let params = [
            ("organizationId", session.organization_id.to_string()),
            ("companyId", company.to_string()),
        ];
        let optional_terms = async {
            match self
                .get::<Data<Vec<Value>>>(bearer, "/api/query/account-payment-terms", &params)
                .await
            {
                Ok(terms) => Ok(terms.data),
                Err(ClientError::Denied | ClientError::Http(404)) => Ok(Vec::new()),
                Err(error) => Err(error),
            }
        };
        let (vendors, pricelists, terms) = tokio::try_join!(
            self.get::<Data<Vec<Value>>>(bearer, "/api/query/contacts", &params),
            self.pricelist_choices(bearer, session, company),
            optional_terms,
        )?;
        let mut vendor_ids = HashSet::new();
        let mut choices = Vec::new();
        for row in vendors.data {
            if row_id(&row, "organizationId", "organization_id")? != Some(session.organization_id)
                || aliased(&row, "companyId", "company_id")?.is_none()
                || row_id(&row, "companyId", "company_id")?.is_some_and(|id| id != company)
                || aliased(&row, "isVendor", "is_vendor")?.and_then(Value::as_bool) != Some(true)
            {
                continue;
            }
            if let Some(choice) = named_choice(&row, &mut vendor_ids)? {
                choices.push(choice);
            }
        }
        let mut term_ids = HashSet::new();
        let mut available_terms = Vec::new();
        for row in terms {
            if row_id(&row, "organizationId", "organization_id")? == Some(session.organization_id)
                && aliased(&row, "isActive", "is_active")?.and_then(Value::as_bool) == Some(true)
                && let Some(choice) = named_choice(&row, &mut term_ids)?
            {
                available_terms.push(choice);
            }
        }
        Ok(PurchaseOrderChoices {
            vendors: choices,
            pricelists,
            terms: available_terms,
        })
    }

    async fn purchase_order_receipt(
        &self,
        bearer: &str,
        checkpoint: &PurchaseOrderCheckpoint,
    ) -> Result<Option<u64>, ClientError> {
        let params = [
            ("companyId", checkpoint.company_id.to_string()),
            ("operationKey", checkpoint.operation_key.clone()),
        ];
        let response = self
            .get::<Data<Vec<Value>>>(bearer, CREATIONS, &params)
            .await?;
        let row = match response.data.as_slice() {
            [] => return Ok(None),
            [row] => row,
            _ => return Err(ClientError::InvalidResponse),
        };
        let expected_id = format!(
            "{}:{}:{}",
            checkpoint.organization_id, checkpoint.company_id, checkpoint.operation_key
        );
        let expected_hash = checkpoint
            .payload_hash()
            .map_err(|_| ClientError::InvalidResponse)?;
        if row.get("id").and_then(Value::as_str) != Some(expected_id.as_str())
            || row_id(row, "organizationId", "organization_id")? != Some(checkpoint.organization_id)
            || row_id(row, "companyId", "company_id")? != Some(checkpoint.company_id)
            || aliased(row, "operationKey", "operation_key")?.and_then(Value::as_str)
                != Some(checkpoint.operation_key.as_str())
            || aliased(row, "payloadHash", "payload_hash")?.and_then(Value::as_str)
                != Some(expected_hash.as_str())
            || aliased(row, "createdBy", "created_by")?
                .and_then(identity_value)
                .as_deref()
                != Some(checkpoint.actor.as_str())
        {
            return Err(ClientError::InvalidResponse);
        }
        row_id(row, "purchaseOrderId", "purchase_order_id")?
            .map(Some)
            .ok_or(ClientError::InvalidResponse)
    }
}

impl PurchaseOrderCheckpoint {
    fn validate(&self) -> Result<(), PurchaseOrderError> {
        if self.version != 1
            || self.operation_key.is_empty()
            || self.operation_key.len() > 128
            || !self
                .operation_key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            || self.input.vendor_id == 0
            || self.input.pricelist_id == 0
            || self.currency_id == 0
            || self.input.payment_term_id == Some(0)
            || [
                &self.input.origin,
                &self.input.vendor_reference,
                &self.input.notes,
            ]
            .into_iter()
            .flatten()
            .any(|text| text.len() > MAX_FIELD_BYTES)
        {
            return Err(PurchaseOrderError::InvalidInput);
        }
        self.delivery_date()?;
        Ok(())
    }

    fn verify_scope(
        &self,
        session: &SessionSnapshot,
        scope: Scope,
    ) -> Result<(), PurchaseOrderError> {
        if scope != session.scope {
            return Err(ClientError::Stale.into());
        }
        if session.identity_hex != self.actor
            || session.organization_id != self.organization_id
            || session.active_company_id != Some(self.company_id)
        {
            return Err(PurchaseOrderError::WrongScope);
        }
        self.validate()
    }

    fn delivery_date(&self) -> Result<Option<i64>, PurchaseOrderError> {
        self.input
            .expected_delivery
            .as_ref()
            .map(|date| {
                let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d")
                    .map_err(|_| PurchaseOrderError::InvalidInput)?;
                if parsed.format("%Y-%m-%d").to_string() != *date {
                    return Err(PurchaseOrderError::InvalidInput);
                }
                Ok(parsed
                    .and_hms_opt(0, 0, 0)
                    .ok_or(PurchaseOrderError::InvalidInput)?
                    .and_utc()
                    .timestamp_micros())
            })
            .transpose()
    }

    fn payload_hash(&self) -> Result<String, PurchaseOrderError> {
        // Match the reducer's creation_payload_hash using canonical, sorted keys.
        let payload = std::collections::BTreeMap::from([
            ("organization_id", json!(self.organization_id)),
            ("company_id", json!(self.company_id)),
            ("partner_id", json!(self.input.vendor_id)),
            ("currency_id", json!(self.currency_id)),
            ("origin", json!(self.input.origin)),
            ("partner_ref", json!(self.input.vendor_reference)),
            ("notes", json!(self.input.notes)),
            ("date_planned_micros", json!(self.delivery_date()?)),
            ("payment_term_id", json!(self.input.payment_term_id)),
            ("fiscal_position_id", Value::Null),
            ("incoterm_id", Value::Null),
            ("incoterm_location", Value::Null),
            ("is_quantity_copy", json!("none")),
            ("metadata", Value::Null),
        ]);
        let data = serde_json::to_vec(&payload).map_err(|_| PurchaseOrderError::InvalidInput)?;
        Ok(format!("sha256:{:x}", Sha256::digest(data)))
    }

    fn command(&self) -> Result<Value, PurchaseOrderError> {
        Ok(json!({
            "companyId": self.company_id,
            "params": {
                "operation_key": self.operation_key,
                "partner_id": self.input.vendor_id,
                "currency_id": self.currency_id,
                "origin": command_option(self.input.origin.as_deref()),
                "partner_ref": command_option(self.input.vendor_reference.as_deref()),
                "notes": command_option(self.input.notes.as_deref()),
                "date_planned": command_option(self.delivery_date()?.map(|date| json!({"__timestamp_micros_since_unix_epoch__": date}))),
                "payment_term_id": command_option(self.input.payment_term_id),
                "fiscal_position_id": {"none": []},
                "incoterm_id": {"none": []},
                "incoterm_location": {"none": []},
                "is_quantity_copy": {"none": []},
                "metadata": {"none": []}
            }
        }))
    }
}

fn command_option(value: Option<impl Serialize>) -> Value {
    value.map_or_else(|| json!({"none": []}), |value| json!({"some": value}))
}

fn selected_currency(choices: &PurchaseOrderChoices, input: &PurchaseOrderInput) -> Option<u64> {
    if !choices
        .vendors
        .iter()
        .any(|vendor| vendor.id == input.vendor_id)
        || input
            .payment_term_id
            .is_some_and(|id| !choices.terms.iter().any(|term| term.id == id))
    {
        return None;
    }
    choices
        .pricelists
        .iter()
        .find(|list| list.id == input.pricelist_id)
        .map(|list| list.currency_id)
}

fn named_choice(
    row: &Value,
    ids: &mut HashSet<u64>,
) -> Result<Option<PurchaseChoice>, ClientError> {
    let (Some(id), Some(name)) = (
        row_id(row, "id", "id")?,
        row.get("name").and_then(Value::as_str),
    ) else {
        return Ok(None);
    };
    if !ids.insert(id) {
        return Err(ClientError::InvalidResponse);
    }
    Ok(Some(PurchaseChoice {
        id,
        name: name.into(),
    }))
}
