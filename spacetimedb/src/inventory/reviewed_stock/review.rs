//! Typed, closed snapshots of the sourcing options shown in the stock review.
//! Treat every field as an expectation to check against current rows.
use chrono::{DateTime, NaiveDate};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use spacetimedb::Timestamp;

use crate::inventory::atp_promise::add_working_days;

pub(super) const INVALID: &str = "stock_review_invalid";
pub(super) const STALE: &str = "stock_review_stale";
pub(super) const EPSILON: f64 = 1e-9;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(super) struct Id(pub u64);

impl TryFrom<String> for Id {
    type Error = &'static str;

    fn try_from(s: String) -> Result<Self, Self::Error> {
        let id = s.parse::<u64>().map_err(|_| INVALID)?;
        if id == 0 || s != id.to_string() {
            return Err(INVALID);
        }
        Ok(Self(id))
    }
}

impl From<Id> for String {
    fn from(id: Id) -> Self {
        id.0.to_string()
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Review {
    pub product_id: Id,
    #[serde(deserialize_with = "Option::deserialize")]
    pub variant_id: Option<Id>,
    pub uom_id: Id,
    pub location_id: Id,
    pub today: String,
    pub due_date: String,
    pub quantity: f64,
    pub shortfall: f64,
    pub draft_quantity: f64,
    pub arrival: String,
    pub source: Source,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum Source {
    Purchase(Offer),
    Transfer(Donor),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Offer {
    pub offer_id: Id,
    pub vendor_id: Id,
    pub currency_id: Id,
    pub unit_price: f64,
    pub minimum: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Donor {
    pub location_id: Id,
    pub minimum: f64,
    pub available: f64,
    pub committed: f64,
}

fn parse_date(value: &str) -> Result<NaiveDate, String> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| INVALID)?;
    if value.len() != 10 || date.to_string() != value {
        return Err(INVALID.into());
    }
    Ok(date)
}

pub(super) fn day(timestamp: Timestamp) -> Result<NaiveDate, String> {
    DateTime::from_timestamp_micros(timestamp.to_micros_since_unix_epoch())
        .map(|date| date.date_naive())
        .ok_or_else(|| STALE.into())
}

pub(super) struct Horizon {
    pub today: NaiveDate,
    pub due: NaiveDate,
    arrival: NaiveDate,
}

impl Horizon {
    pub fn delivery(&self, lead_days: i32) -> Result<Timestamp, String> {
        // Bound the native weekday calculator before passing it stored supplier data.
        if lead_days < 0 || i64::from(lead_days) > (self.due - self.today).num_days() {
            return Err(STALE.into());
        }
        let midnight = self.today.and_hms_opt(0, 0, 0).ok_or(STALE)?.and_utc();
        let today = Timestamp::from_micros_since_unix_epoch(midnight.timestamp_micros());
        let delivery = add_working_days(today, lead_days);
        if day(delivery)? != self.arrival {
            return Err(STALE.into());
        }
        Ok(delivery)
    }
}

impl Review {
    pub fn parse(json: &str, key: &str) -> Result<Self, String> {
        let valid_key = key.len() == 36
            && key.bytes().enumerate().all(|(index, ch)| match index {
                8 | 13 | 18 | 23 => ch == b'-',
                _ => matches!(ch, b'0'..=b'9' | b'a'..=b'f'),
            });
        if json.len() > 4096 || !valid_key {
            return Err(INVALID.into());
        }
        let review: Self = serde_json::from_str(json).map_err(|_| INVALID)?;
        let valid_source = match &review.source {
            Source::Purchase(offer) => {
                offer.minimum >= 0.0
                    && offer.unit_price >= 0.0
                    && (offer.unit_price * review.draft_quantity).is_finite()
            }
            Source::Transfer(donor) => {
                donor.location_id.0 != review.location_id.0
                    && donor.minimum >= 0.0
                    && donor.available >= 0.0
                    && donor.committed >= 0.0
            }
        };
        // serde_json rejects non-finite numeric input. Zero additional demand
        // is valid when existing confirmed moves alone cause a shortage.
        if !valid_source
            || review.quantity < 0.0
            || review.shortfall <= EPSILON
            || review.draft_quantity <= 0.0
        {
            return Err(INVALID.into());
        }
        Ok(review)
    }

    pub fn fingerprint(&self, actor: &str) -> Result<String, String> {
        let bytes = serde_json::to_vec(&(actor, self)).map_err(|_| INVALID)?;
        Ok(hex::encode(Sha256::digest(bytes)))
    }

    pub fn horizon(&self, now: Timestamp) -> Result<Horizon, String> {
        let today = parse_date(&self.today)?;
        let due = parse_date(&self.due_date)?;
        let arrival = parse_date(&self.arrival)?;
        if today > arrival || arrival > due {
            return Err(INVALID.into());
        }
        if today != day(now)? {
            return Err(STALE.into());
        }
        Ok(Horizon {
            today,
            due,
            arrival,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const KEY: &str = "d23a3ca4-c3ea-49c7-8fd5-49e2443ba530";

    fn transfer() -> Value {
        json!({
            "productId":"18446744073709551615", "variantId":null, "uomId":"3", "locationId":"4",
            "today":"2026-12-12", "dueDate":"2026-12-15", "arrival":"2026-12-14",
            "quantity":12, "shortfall":4, "draftQuantity":4,
            "source":{"kind":"transfer","locationId":"2","available":6,"minimum":2,"committed":0}
        })
    }

    fn timestamp(date: &str) -> Timestamp {
        let noon = parse_date(date).unwrap().and_hms_opt(12, 0, 0).unwrap();
        Timestamp::from_micros_since_unix_epoch(noon.and_utc().timestamp_micros())
    }

    #[test]
    fn closed_wire_shape_and_lossless_ids() {
        let mut input = transfer();
        let review = Review::parse(&input.to_string(), KEY).unwrap();
        assert_eq!(review.product_id.0, u64::MAX);
        assert!(Review::parse(&input.to_string(), &KEY.to_uppercase()).is_err());
        for bad_id in [
            json!("04"),
            json!("0"),
            json!(4),
            json!("18446744073709551616"),
        ] {
            input["productId"] = bad_id;
            assert!(Review::parse(&input.to_string(), KEY).is_err());
        }
        let mut input = transfer();
        input["source"]["vendorId"] = json!("2");
        assert!(Review::parse(&input.to_string(), KEY).is_err());
        let mut input = transfer();
        input["source"]["locationId"] = json!("4");
        assert!(Review::parse(&input.to_string(), KEY).is_err());
        let mut input = transfer();
        input.as_object_mut().unwrap().remove("variantId");
        assert!(Review::parse(&input.to_string(), KEY).is_err());
    }

    #[test]
    fn bind_receipt_to_actor_and_reviewed_terms_not_json_whitespace() {
        let body = transfer();
        let mut review = Review::parse(&body.to_string(), KEY).unwrap();
        let expected = review.fingerprint("alice").unwrap();
        let pretty = Review::parse(&serde_json::to_string_pretty(&body).unwrap(), KEY).unwrap();
        assert_eq!(expected, pretty.fingerprint("alice").unwrap());
        assert_ne!(expected, review.fingerprint("bob").unwrap());
        review.quantity = 13.0;
        assert_ne!(expected, review.fingerprint("alice").unwrap());
    }

    #[test]
    fn recheck_order_day_deadline_and_working_days() {
        let today = timestamp("2026-12-12"); // Saturday
        let mut review = Review::parse(&transfer().to_string(), KEY).unwrap();
        let horizon = review.horizon(today).unwrap();
        assert_eq!(
            day(horizon.delivery(1).unwrap()).unwrap().to_string(),
            "2026-12-14"
        );
        assert_eq!(horizon.delivery(2).unwrap_err(), STALE);
        assert_eq!(horizon.delivery(i32::MAX).unwrap_err(), STALE);
        assert!(review.horizon(timestamp("2026-12-13")).is_err());
        review.arrival = "2026-12-16".into();
        assert!(review.horizon(today).is_err());
        review.arrival = "2026-12-12".into();
        assert!(review.horizon(today).unwrap().delivery(0).is_ok());
        review.due_date = "2026-12-32".into();
        assert!(review.horizon(today).is_err());
    }
}
