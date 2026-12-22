//! Company-scoped journal items, accounting periods and authoritative entry details.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, NaiveDate};
use serde::{Deserialize, Deserializer, de::Error};
use serde_json::Value;
use serde_json::value::RawValue;

use crate::references::ReferenceRow;
use crate::wire::{Data, deserialize_id, deserialize_optional_id};
use crate::{ClientError, DesktopClient, Scoped};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerLine {
    #[serde(deserialize_with = "deserialize_id")]
    pub id: u64,
    #[serde(alias = "organization_id", deserialize_with = "deserialize_id")]
    organization_id: u64,
    #[serde(
        default,
        alias = "company_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub company_id: Option<u64>,
    #[serde(
        default,
        alias = "move_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub move_id: Option<u64>,
    #[serde(
        default,
        alias = "account_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub account_id: Option<u64>,
    #[serde(
        default,
        alias = "journal_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub journal_id: Option<u64>,
    #[serde(
        default,
        alias = "currency_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub currency_id: Option<u64>,
    #[serde(
        default,
        alias = "company_currency_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub company_currency_id: Option<u64>,
    #[serde(alias = "currency_code")]
    pub currency_code: Option<String>,
    #[serde(alias = "company_currency_code")]
    pub company_currency_code: Option<String>,
    #[serde(default, deserialize_with = "optional_date")]
    pub date: Option<String>,
    #[serde(alias = "name")]
    pub description: Option<String>,
    #[serde(alias = "ref", alias = "ref_")]
    pub reference: Option<String>,
    #[serde(alias = "move_name")]
    pub move_name: Option<String>,
    #[serde(alias = "parent_state")]
    pub parent_state: Option<String>,
    #[serde(alias = "account_name")]
    pub account_name: Option<String>,
    #[serde(alias = "account_code")]
    pub account_code: Option<String>,
    #[serde(default, deserialize_with = "optional_amount")]
    pub debit: Option<String>,
    #[serde(default, deserialize_with = "optional_amount")]
    pub credit: Option<String>,
    #[serde(default, deserialize_with = "optional_amount")]
    pub balance: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerPeriod {
    #[serde(deserialize_with = "deserialize_id")]
    pub id: u64,
    #[serde(
        default,
        alias = "organization_id",
        deserialize_with = "deserialize_optional_id"
    )]
    organization_id: Option<u64>,
    #[serde(alias = "company_id", deserialize_with = "deserialize_id")]
    company_id: u64,
    pub name: Option<String>,
    pub code: Option<String>,
    pub state: Option<String>,
    #[serde(default, alias = "date_from", deserialize_with = "optional_date")]
    pub date_from: Option<String>,
    #[serde(default, alias = "date_to", deserialize_with = "optional_date")]
    pub date_to: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    #[serde(deserialize_with = "deserialize_id")]
    pub id: u64,
    #[serde(alias = "organization_id", deserialize_with = "deserialize_id")]
    organization_id: u64,
    #[serde(alias = "company_id", deserialize_with = "deserialize_id")]
    pub company_id: u64,
    pub name: Option<String>,
    #[serde(alias = "ref", alias = "ref_")]
    pub reference: Option<String>,
    #[serde(default, deserialize_with = "optional_date")]
    pub date: Option<String>,
    pub state: Option<String>,
    #[serde(alias = "move_type")]
    pub move_type: Option<String>,
    #[serde(
        default,
        alias = "journal_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub journal_id: Option<u64>,
    #[serde(
        default,
        alias = "currency_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub currency_id: Option<u64>,
    #[serde(
        default,
        alias = "company_currency_id",
        deserialize_with = "deserialize_optional_id"
    )]
    pub company_currency_id: Option<u64>,
    #[serde(alias = "currency_code")]
    pub currency_code: Option<String>,
    #[serde(alias = "company_currency_code")]
    pub company_currency_code: Option<String>,
    #[serde(default, alias = "amount_total", deserialize_with = "optional_amount")]
    pub amount_total: Option<String>,
    /// None means the server did not include complete and authorized child rows.
    #[serde(skip)]
    pub lines: Option<Vec<LedgerLine>>,
}

#[derive(Deserialize)]
struct EntryDetail {
    data: JournalEntry,
    #[serde(default)]
    relations: EntryRelations,
}

#[derive(Default, Deserialize)]
struct EntryRelations {
    lines: Option<Vec<LedgerLine>>,
}

#[derive(Clone, Debug)]
pub struct LedgerSnapshot {
    lines: Vec<LedgerLine>,
}

#[derive(Clone, Debug, Default)]
pub struct LedgerFilter {
    pub search: String,
    /// Inclusive ISO calendar date (YYYY-MM-DD).
    pub from: Option<String>,
    /// Inclusive ISO calendar date (YYYY-MM-DD).
    pub through: Option<String>,
    pub account_id: Option<u64>,
}

impl LedgerFilter {
    pub fn valid_date_range(&self) -> bool {
        self.from.as_deref().is_none_or(is_calendar_date)
            && self.through.as_deref().is_none_or(is_calendar_date)
            && self
                .from
                .as_ref()
                .zip(self.through.as_ref())
                .is_none_or(|(from, through)| from <= through)
    }
}

#[derive(Debug)]
pub struct LedgerPage<'a> {
    pub lines: Vec<&'a LedgerLine>,
    pub offset: usize,
    pub total: usize,
    pub next_offset: Option<usize>,
}

impl LedgerSnapshot {
    pub fn line_count(&self) -> usize {
        self.lines.len()
    }

    /// The alpha query has no cursor/period arguments. Page the verified local
    /// snapshot and compute the total after applying the selected filters.
    pub fn page(&self, filter: &LedgerFilter, offset: usize, limit: usize) -> LedgerPage<'_> {
        let search = filter.search.trim().to_lowercase();
        let limit = limit.clamp(1, 200);
        let matching: Vec<_> = if filter.valid_date_range() {
            self.lines
                .iter()
                .filter(|line| line.matches(filter, &search))
                .collect()
        } else {
            Vec::new()
        };
        let total = matching.len();
        let offset = if offset >= total {
            total.saturating_sub(1) / limit * limit
        } else {
            offset
        };
        let end = (offset + limit).min(total);
        LedgerPage {
            lines: matching[offset..end].to_vec(),
            offset,
            total,
            next_offset: (end < total).then_some(end),
        }
    }
}

impl LedgerLine {
    fn matches(&self, filter: &LedgerFilter, search: &str) -> bool {
        if filter
            .account_id
            .is_some_and(|id| self.account_id != Some(id))
            || filter
                .from
                .as_ref()
                .is_some_and(|from| self.date.as_ref().is_none_or(|date| date < from))
            || filter
                .through
                .as_ref()
                .is_some_and(|through| self.date.as_ref().is_none_or(|date| date > through))
        {
            return false;
        }
        search.is_empty()
            || [
                self.description.as_ref(),
                self.reference.as_ref(),
                self.move_name.as_ref(),
                self.account_name.as_ref(),
                self.account_code.as_ref(),
            ]
            .into_iter()
            .flatten()
            .any(|value| value.to_lowercase().contains(search))
            || search.parse::<u64>().is_ok_and(|id| {
                id == self.id || self.move_id == Some(id) || self.account_id == Some(id)
            })
    }

    fn matches_scope(&self, organization_id: u64, company_id: u64) -> bool {
        // List authority is enforced by the server before projection. A field
        // rule can withhold company_id from the returned row.
        self.organization_id == organization_id && self.company_id.is_none_or(|id| id == company_id)
    }
}

impl DesktopClient {
    pub async fn load_ledger(&self) -> Result<Scoped<LedgerSnapshot>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let organization_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let query = company_query(organization_id, company_id);
        let result = tokio::try_join!(
            self.get::<Data<Vec<LedgerLine>>>(&bearer, "/api/query/account-move-lines", &query),
            self.account_references(&bearer, organization_id, company_id),
            self.currency_codes(&bearer, organization_id, company_id),
        )
        .and_then(|(Data { data: mut lines }, accounts, currencies)| {
            let mut ids = HashSet::new();
            if lines.iter().any(|line| {
                !line.matches_scope(organization_id, company_id) || !ids.insert(line.id)
            }) {
                return Err(ClientError::InvalidResponse);
            }
            enrich_ledger_lines(&mut lines, &accounts, &currencies);
            lines.sort_unstable_by(|a, b| b.date.cmp(&a.date).then_with(|| b.id.cmp(&a.id)));
            Ok(LedgerSnapshot { lines })
        });
        self.finish_read(session.scope, result)
    }

    pub async fn load_ledger_periods(&self) -> Result<Scoped<Vec<LedgerPeriod>>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let organization_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self
            .get::<Data<Vec<LedgerPeriod>>>(
                &bearer,
                "/api/query/account-periods",
                &company_query(organization_id, company_id),
            )
            .await
            .and_then(|Data { data: mut periods }| {
                let mut ids = HashSet::new();
                if periods.iter().any(|period| {
                    period.company_id != company_id
                        || period
                            .organization_id
                            .is_some_and(|id| id != organization_id)
                        || !ids.insert(period.id)
                }) {
                    return Err(ClientError::InvalidResponse);
                }
                periods.sort_unstable_by(|a, b| {
                    b.date_from.cmp(&a.date_from).then_with(|| b.id.cmp(&a.id))
                });
                Ok(periods)
            });
        self.finish_read(session.scope, result)
    }

    pub async fn load_journal_entry(&self, id: u64) -> Result<Scoped<JournalEntry>, ClientError> {
        if id == 0 {
            return Err(ClientError::InvalidRecordId);
        }
        let (bearer, session) = self.request_session()?;
        let organization_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self
            .get::<EntryDetail>(
                &bearer,
                &format!("/api/authoritative/account-moves/{id}"),
                &[
                    ("companyId", company_id.to_string()),
                    ("includeRelations", "true".into()),
                ],
            )
            .await
            .and_then(
                |EntryDetail {
                     mut data,
                     relations,
                 }| {
                    if data.id != id
                        || data.organization_id != organization_id
                        || data.company_id != company_id
                    {
                        return Err(ClientError::InvalidResponse);
                    }
                    if let Some(lines) = relations.lines {
                        let mut ids = HashSet::new();
                        if lines.iter().any(|line| {
                            line.move_id != Some(id)
                                || !line.matches_scope(organization_id, company_id)
                                || !ids.insert(line.id)
                        }) {
                            return Err(ClientError::InvalidResponse);
                        }
                        data.lines = Some(lines);
                    }
                    Ok(data)
                },
            );
        self.finish_read(session.scope, result)
    }
}

fn enrich_ledger_lines(
    lines: &mut [LedgerLine],
    accounts: &HashMap<u64, ReferenceRow>,
    currencies: &HashMap<u64, String>,
) {
    let code = |id: Option<u64>| currencies.get(&id?).cloned();
    for line in lines {
        if let Some(account) = line.account_id.and_then(|id| accounts.get(&id)) {
            line.account_code = line.account_code.take().or_else(|| account.code.clone());
            line.account_name = line.account_name.take().or_else(|| account.name.clone());
        }
        line.currency_code = line.currency_code.take().or_else(|| code(line.currency_id));
        line.company_currency_code = line
            .company_currency_code
            .take()
            .or_else(|| code(line.company_currency_id));
    }
}

fn company_query(organization_id: u64, company_id: u64) -> [(&'static str, String); 2] {
    [
        ("organizationId", organization_id.to_string()),
        ("companyId", company_id.to_string()),
    ]
}

fn optional_amount<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    let Some(raw) = Option::<Box<RawValue>>::deserialize(deserializer)? else {
        return Ok(None);
    };
    let value = raw.get();
    let text = if value.starts_with('"') {
        serde_json::from_str::<String>(value).map_err(D::Error::custom)?
    } else {
        value.to_owned()
    };
    // Validate the syntax of the decimal. Keep the original value and scale
    // from the wire for rendering instead of converting the amount to f64.
    if text != text.trim() || serde_json::from_str::<serde_json::Number>(&text).is_err() {
        return Err(D::Error::custom("expected a decimal amount"));
    }
    Ok(Some(text))
}

fn is_calendar_date(value: &str) -> bool {
    value.len() == 10
        && NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok_and(|date| date.to_string() == value)
}

fn optional_date<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    let Some(value) = Option::<Value>::deserialize(deserializer)? else {
        return Ok(None);
    };
    if let Some(text) = value.as_str() {
        if is_calendar_date(text) {
            return Ok(Some(text.to_owned()));
        }
        if let Ok(timestamp) = DateTime::parse_from_rfc3339(text) {
            return Ok(Some(timestamp.to_utc().date_naive().to_string()));
        }
    }
    let wire = value
        .get("microsSinceUnixEpoch")
        .or_else(|| value.get("__timestamp_micros_since_unix_epoch__"))
        .unwrap_or(&value);
    let date = wire
        .as_i64()
        .or_else(|| wire.as_str()?.parse().ok())
        .and_then(DateTime::from_timestamp_micros)
        .map(|timestamp| timestamp.date_naive().to_string())
        .filter(|date| is_calendar_date(date))
        .ok_or_else(|| D::Error::custom("expected an accounting date"))?;
    Ok(Some(date))
}
