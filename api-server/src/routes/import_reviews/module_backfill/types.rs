use std::collections::BTreeMap;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::{
    history_period::calendar_date,
    model::{decimal, ReviewItem},
    tasks,
};
use super::{catalog, Catalog, DuplicateApproval};
use crate::error::ApiError;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::routes::import_reviews) enum Module {
    Sales,
    ShopSales,
    Warehouse,
}

impl Module {
    pub(super) fn storage_name(self) -> &'static str {
        match self {
            Self::Sales | Self::ShopSales => "sales",
            Self::Warehouse => "warehouse",
        }
    }

    pub(super) fn record_kind(self) -> &'static str {
        match self {
            Self::Sales => "sales",
            Self::ShopSales => "shop_sale",
            Self::Warehouse => "warehouse",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::routes::import_reviews) struct WriteBody {
    pub(super) company_id: u64,
    pub(super) module: Module,
    pub(super) rows: Vec<Selection>,
    pub(super) preview: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub(super) item_id: String,
    pub(super) revision: i32,
    pub(super) customer_id: Option<String>,
    pub(super) product_id: Option<String>,
    pub(super) variant_id: Option<String>,
    pub(super) duplicate_approval: Option<DuplicateApproval>,
    pub(super) expected_digest: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::routes::import_reviews) struct ReadQuery {
    pub(super) company_id: u64,
    pub(super) before_id: Option<i64>,
    pub(super) record_id: Option<i64>,
    pub(super) task_id: Option<String>,
    pub(super) from: Option<String>,
    pub(super) through: Option<String>,
}

impl ReadQuery {
    pub(super) fn validate(&self) -> Result<(), ApiError> {
        if let Some(record_id) = self.record_id {
            if record_id <= 0 {
                return Err(ApiError::BadRequest("Invalid saved record ID".into()));
            }
            if self.before_id.is_some() || self.from.is_some() || self.through.is_some() {
                return Err(ApiError::BadRequest(
                    "Saved record lookup cannot use date or pagination filters".into(),
                ));
            }
        }
        if self
            .task_id
            .as_deref()
            .is_some_and(|task| !tasks::valid_request_id(task))
        {
            return Err(ApiError::BadRequest("Invalid import task ID".into()));
        }
        for date in [&self.from, &self.through].into_iter().flatten() {
            calendar_date(date).map_err(ApiError::BadRequest)?;
        }
        if matches!((&self.from, &self.through), (Some(from), Some(through)) if from > through) {
            return Err(ApiError::BadRequest(
                "Date range start must be on or before its end".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(super) enum Facts<'a> {
    Sales {
        customer_id: String,
        customer: &'a str,
        source_customer: &'a str,
        product: &'a str,
        quantity: &'a str,
        unit: Option<&'a str>,
        unit_price: &'a str,
        amount: &'a str,
        currency: String,
        reported_payment: Option<&'a str>,
    },
    ShopSale {
        shop: &'a str,
        product: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        source_product: Option<&'a str>,
        #[serde(flatten)]
        catalog: Option<catalog::Mapping<'a>>,
        quantity: &'a str,
        unit: Option<&'a str>,
        unit_price: &'a str,
        amount: &'a str,
        currency: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        sale_line_issuer: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sale_line_reference: Option<&'a str>,
    },
    Warehouse {
        product: &'a str,
        pieces: &'a str,
        kilograms: &'a str,
        location: Option<&'a str>,
    },
}

#[derive(Clone, Copy)]
pub(super) struct ReviewedFacts<'a> {
    pub(super) original: &'a ReviewItem,
    pub(super) values: &'a BTreeMap<String, Option<String>>,
    pub(super) confirmed: &'a [String],
    pub(super) fully_confirmed: bool,
}

impl<'a> ReviewedFacts<'a> {
    pub(super) fn value(&self, keys: &[&str], labels: &[&str]) -> Option<&'a str> {
        let field = self.original.fields.iter().find(|field| {
            keys.contains(&field.key.as_str()) || labels.contains(&field.label.as_str())
        })?;
        if !self.fully_confirmed && !self.confirmed.contains(&field.key) {
            return None;
        }
        self.values
            .get(&field.key)?
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("unknown"))
    }

    pub(super) fn date(&self, keys: &[&str], labels: &[&str]) -> Option<NaiveDate> {
        calendar_date(self.value(keys, labels)?).ok()
    }

    pub(super) fn number(&self, keys: &[&str], labels: &[&str]) -> Option<&'a str> {
        self.value(keys, labels)
            .filter(|value| decimal(value).is_some_and(|n| n >= 0))
    }

    pub(super) fn explicit_line_identity(
        &self,
    ) -> Result<(Option<&'a str>, Option<&'a str>), &'static str> {
        let Some((issuer, reference)) = self
            .identity_field("sale_line_issuer")
            .zip(self.identity_field("sale_line_reference"))
        else {
            return Err(
                "Confirm the original line issuer and reference without changing their values",
            );
        };
        match (issuer, reference) {
            (None, None) | (Some(_), Some(_)) => Ok((issuer, reference)),
            _ => Err("Supply both the stable sale line reference and its issuing source"),
        }
    }

    /// None means the imported identity was changed, unsupported, or unconfirmed.
    fn identity_field(&self, key: &str) -> Option<Option<&'a str>> {
        let raw = self
            .original
            .fields
            .iter()
            .find(|field| field.key == key)
            .and_then(|field| field.source_value.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let chosen = self
            .values
            .get(key)
            .and_then(Option::as_deref)
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if raw.is_none() && chosen.is_none() {
            return Some(None);
        }
        let value =
            raw.filter(|value| value.len() <= 160 && !value.chars().any(char::is_control))?;
        (chosen == Some(value) && self.value(&[key], &[]) == Some(value)).then_some(Some(value))
    }
}

pub(super) struct PreparedTask<'a> {
    pub(super) actor: &'a str,
    pub(super) request: &'a str,
}

#[derive(Default)]
pub(super) struct BackfillLookups {
    pub(super) contacts: Vec<Value>,
    pub(super) catalog: Catalog,
}
