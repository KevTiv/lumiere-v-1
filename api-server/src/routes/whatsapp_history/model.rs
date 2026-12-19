use super::{invalid, ApiError};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(super) fn clean(value: &str, max: usize) -> bool {
    value.chars().count() <= max
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}
pub(super) fn label(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && clean(value, max) && !value.chars().any(char::is_control)
}
pub(super) fn positive_id(value: &str) -> Result<u64, ApiError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == value)
        .ok_or_else(invalid)
}
pub(super) fn row_id(value: &str) -> Result<i64, ApiError> {
    positive_id(value)?.try_into().map_err(|_| invalid())
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Module {
    Pos,
    Inventory,
    Purchasing,
    Attendance,
    Expense,
    Payment,
    Calendar,
    Task,
    Other,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Proposal {
    pub module: Module,
    title: String,
    date: String,
    time: String,
    amount: String,
    currency: String,
    quantity: String,
    item: String,
    store: String,
    pub contact_id: String,
    reference: String,
    notes: String,
}

fn decimal(number: &str) -> bool {
    let (whole, fractional) = number
        .split_once('.')
        .map_or((number, None), |(w, f)| (w, Some(f)));
    let digits = |v: &str, max: usize| {
        !v.is_empty() && v.len() <= max && v.bytes().all(|c| c.is_ascii_digit())
    };
    digits(whole, 15) && fractional.is_none_or(|v| digits(v, 6))
}
fn nonzero(number: &str) -> bool {
    number.bytes().any(|b| matches!(b, b'1'..=b'9'))
}

impl Proposal {
    pub(super) fn checked(&self, approving: bool) -> Result<Value, ApiError> {
        if !clean(&self.title, 160)
            || !clean(&self.notes, 1000)
            || [&self.item, &self.store, &self.reference]
                .into_iter()
                .any(|s| !clean(s, 120))
            || (!self.contact_id.is_empty() && positive_id(&self.contact_id).is_err())
            || (!self.amount.is_empty() && !decimal(&self.amount))
            || (!self.quantity.is_empty() && !decimal(&self.quantity))
            || (!self.currency.is_empty()
                && (self.currency.len() != 3
                    || !self.currency.bytes().all(|b| b.is_ascii_uppercase())))
            || (!self.date.is_empty()
                && (self.date.len() != 10
                    || self.date.starts_with("0000")
                    || NaiveDate::parse_from_str(&self.date, "%Y-%m-%d").is_err()))
            || (!self.time.is_empty()
                && (self.time.len() != 5
                    || NaiveTime::parse_from_str(&self.time, "%H:%M").is_err()))
        {
            return Err(invalid());
        }
        if approving
            && (self.title.trim().is_empty()
                || match self.module {
                    Module::Pos => self.amount.is_empty() || self.currency.is_empty(),
                    Module::Expense | Module::Payment => {
                        !nonzero(&self.amount) || self.currency.is_empty()
                    }
                    Module::Inventory => self.item.trim().is_empty() || self.quantity.is_empty(),
                    Module::Purchasing => self.item.trim().is_empty() || !nonzero(&self.quantity),
                    Module::Attendance | Module::Calendar => self.date.is_empty(),
                    Module::Other => true,
                    Module::Task => false,
                })
        {
            return Err(invalid());
        }
        Ok(json!(self))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Upload {
    pub source: String,
    pub authorized: bool,
    pub order: String,
    pub messages: Vec<Message>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Message {
    timestamp: String,
    sender: String,
    text: String,
    occurrence: i32,
    attachment: Option<Attachment>,
    proposal: Proposal,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Attachment {
    name: String,
    mime: String,
    data: String,
}

pub(super) fn extension(mime: &str) -> Result<&'static str, ApiError> {
    match mime {
        "image/jpeg" => Ok("jpg"),
        "image/png" => Ok("png"),
        "image/webp" => Ok("webp"),
        "application/pdf" => Ok("pdf"),
        _ => Err(invalid()),
    }
}
impl Attachment {
    fn validate(&self) -> Result<(), ApiError> {
        if !label(&self.name, 180)
            || self.name.contains(['/', '\\'])
            || matches!(self.name.as_str(), "." | "..")
            || self.data.len() > 4 * 1024 * 1024
        {
            return Err(invalid());
        }
        let data = STANDARD.decode(&self.data).map_err(|_| invalid())?;
        let valid = match extension(&self.mime)? {
            "jpg" => data.starts_with(&[255, 216, 255]),
            "png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
            "webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
            "pdf" => data.starts_with(b"%PDF-"),
            _ => false,
        };
        if !valid {
            return Err(invalid());
        }
        Ok(())
    }
}

pub(super) fn normalized(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}
impl Message {
    pub fn prepare(self) -> Result<Value, ApiError> {
        if !label(&self.sender, 160)
            || !label(&self.timestamp, 60)
            || !clean(&self.text, 8000)
            || self.text.len() > 8000
            || self.text.trim().is_empty()
            || !(1..=10000).contains(&self.occurrence)
        {
            return Err(invalid());
        }
        let proposal = self.proposal.checked(false)?;
        // Include occurrence so identical reports in the same minute survive.
        // Leave proposals, the uploader and optional media out of the dedup key.
        let key = json!([
            normalized(&self.sender),
            normalized(&self.timestamp),
            self.text.trim().replace("\r\n", "\n"),
            self.occurrence
        ]);
        let fingerprint = hex::encode(Sha256::digest(key.to_string().as_bytes()));
        let mut item = json!({"fingerprint":fingerprint,"sender":self.sender,"original_time":self.timestamp,
            "body":self.text,"occurrence":self.occurrence,"proposal":proposal});
        if let Some(file) = self.attachment {
            file.validate()?;
            item["file_name"] = Value::String(file.name);
            item["file_mime"] = Value::String(file.mime);
            item["file_data"] = Value::String(file.data);
        }
        Ok(item)
    }
}
