use serde_json::Value;
use spacetimedb::{Identity, Timestamp};

pub(super) fn timestamp_to_json(timestamp: Option<Timestamp>) -> Value {
    match timestamp {
        Some(ts) => Value::String(
            ts.to_duration_since_unix_epoch()
                .unwrap_or_default()
                .as_micros()
                .to_string(),
        ),
        None => Value::Null,
    }
}

pub(super) fn identity_to_json(identity: Identity) -> Value {
    Value::String(identity.to_hex().to_string())
}

pub(super) fn optional_identity_to_json(identity: Option<Identity>) -> Value {
    match identity {
        Some(id) => identity_to_json(id),
        None => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn audit_timestamps_are_decimal_microseconds() {
        assert_eq!(
            timestamp_to_json(Some(Timestamp::from_micros_since_unix_epoch(1234567))),
            Value::String("1234567".into())
        );
        assert_eq!(timestamp_to_json(None), Value::Null);
        assert_eq!(optional_identity_to_json(None), Value::Null);
    }
}
