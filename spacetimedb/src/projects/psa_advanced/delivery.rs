//! The native queue and the worker independently bind each send to one company,
//! operation and durable intent. No application request supplies a destination.
use chrono::{DateTime, SecondsFormat};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    summary: String,
    start: String,
    end: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    provider: String,
    document_id: String,
    document_sha256: String,
}

pub(super) fn label(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.chars().count() <= max
        && !value.chars().any(char::is_control)
}

fn valid_event(payload: &str) -> bool {
    let Ok(event) = serde_json::from_str::<Event>(payload) else {
        return false;
    };
    let utc = |value: &str| {
        DateTime::parse_from_rfc3339(value)
            .ok()
            .filter(|time| time.to_rfc3339_opts(SecondsFormat::Secs, true) == value)
    };
    label(&event.summary, 256)
        && matches!((utc(&event.start),utc(&event.end)),(Some(start),Some(end)) if start < end)
}

fn valid_document(payload: &str, provider: &str) -> bool {
    let Ok(doc) = serde_json::from_str::<Document>(payload) else {
        return false;
    };
    doc.provider == provider
        && (1..=128).contains(&doc.document_id.len())
        && !matches!(doc.document_id.as_str(), "." | "..")
        && doc
            .document_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
        && doc.document_sha256.len() == 64
        && doc
            .document_sha256
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub(super) fn provider(kind: &str, payload: &str) -> Result<&'static str, String> {
    match kind {
        "calendar_sync" if payload.len() <= 4096 && valid_event(payload) => Ok("google_calendar"),
        "payroll_export" if payload.len() <= 1024 && valid_document(payload, "payroll_bridge") => {
            Ok("payroll_bridge")
        }
        "e_invoice" if payload.len() <= 1024 && valid_document(payload, "einvoice_bridge") => {
            Ok("einvoice_bridge")
        }
        _ => Err("Invalid project delivery operation or payload".into()),
    }
}

pub(super) fn key(kind: &str, org: u64, company: u64, id: u64) -> String {
    let channel = if kind == "calendar_sync" {
        "calendar"
    } else {
        kind
    };
    format!(
        "{:x}",
        Sha256::digest(format!("lumiere:project:{channel}:v1:{org}:{company}:{id}"))
    )
}

pub(super) fn fresh(now: i64, created: i64) -> bool {
    (0..900_000_000).contains(&now.saturating_sub(created))
}

pub(super) fn valid_receipt(receipt: &str, delivery_id: &str) -> bool {
    label(receipt, 200)
        && !receipt.eq_ignore_ascii_case(delivery_id)
        && !matches!(
            receipt
                .to_ascii_lowercase()
                .split([':', '-', '_', '/', ' '])
                .next(),
            Some("stub" | "mock" | "fake" | "simulated" | "synthetic" | "placeholder")
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_bounded_event_with_ordered_utc_times_is_sendable() {
        let event =
            json!({"summary":"Review","start":"2030-01-15T10:00:00Z","end":"2030-01-15T10:15:00Z"});
        let check = |v: &serde_json::Value| provider("calendar_sync", &v.to_string());
        assert_eq!(check(&event).unwrap(), "google_calendar");
        for (field, value) in [
            ("attendees", "other"),
            ("summary", " "),
            ("end", "2030-01-15T10:00:00Z"),
            ("start", "2030-01-15T09:00:00+00:00"),
        ] {
            let mut bad = event.clone();
            bad[field] = json!(value);
            assert!(check(&bad).is_err());
        }
    }

    #[test]
    fn export_accepts_only_a_scoped_artifact_reference() {
        let mut doc = json!({"provider":"payroll_bridge","document_id":"run_42.pdf","document_sha256":"a".repeat(64)});
        assert_eq!(
            provider("payroll_export", &doc.to_string()).unwrap(),
            "payroll_bridge"
        );
        assert!(provider("e_invoice", &doc.to_string()).is_err());
        doc["provider"] = json!("einvoice_bridge");
        assert_eq!(
            provider("e_invoice", &doc.to_string()).unwrap(),
            "einvoice_bridge"
        );
        for (field, value) in [
            ("document_id", "../x"),
            ("document_sha256", "123"),
            ("url", "other"),
        ] {
            let mut bad = doc.clone();
            bad[field] = json!(value);
            assert!(provider("e_invoice", &bad.to_string()).is_err());
        }
    }

    #[test]
    fn claim_and_evidence_are_bounded_and_distinct() {
        let id = key("calendar_sync", 1, 2, 3);
        assert_ne!(id, key("calendar_sync", 1, 3, 3));
        assert_ne!(id, key("e_invoice", 1, 2, 3));
        assert!(fresh(899_999_999, 0));
        assert!(!fresh(900_000_000, 0));
        assert!(!fresh(0, 1));
        for reference in [&id[..], "", " Stub", "mock:x", "STUB-42", "x\ny"] {
            assert!(!valid_receipt(reference, &id));
        }
        assert!(valid_receipt("provider-42", &id));
    }
}
