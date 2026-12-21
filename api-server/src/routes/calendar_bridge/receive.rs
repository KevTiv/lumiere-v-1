//! Only a worker holding a verified account and event lease can request an
//! incoming time change. This path cannot write names, notes or participants.
use super::{conflict, id, invalid, ApiError, AppState, Request};
use crate::{commands::dispatch_session_reducer, session::ApiSession};
use chrono::{DateTime, TimeDelta, Utc};
use serde_json::{json, Value};

fn times(span: &Value, now: DateTime<Utc>) -> Result<(i64, i64), ApiError> {
    let parse = |name: &str| {
        let value = span[name].as_str().ok_or_else(invalid)?;
        let time = value.parse::<DateTime<Utc>>().map_err(|_| invalid())?;
        if time.timestamp_subsec_nanos() != 0
            || time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true) != value
        {
            return Err(conflict());
        }
        Ok(time)
    };
    let (start, stop) = (parse("start")?, parse("stop")?);
    if start <= now || start >= stop || stop > now + TimeDelta::days(30) {
        return Err(conflict());
    }
    Ok((start.timestamp_micros(), stop.timestamp_micros()))
}

fn params(
    local: &Value,
    binding: &Value,
    remote: Option<&Value>,
    now: DateTime<Utc>,
) -> Result<Value, ApiError> {
    let activity = id(local["activityId"].as_str().ok_or_else(invalid)?)?;
    let (start, stop) = times(&binding["baseline"], now)?;
    if local["cancelled"] != false || times(local, now)? != (start, stop) {
        return Err(conflict());
    }
    // Standard SATS option representation for UpdateCalendarEventParams.
    // The guard is consumed inside the same transaction as the overlap check
    // and write. A module without this support rejects it as a relink.
    let mut update = Value::Object(Default::default());
    for name in [
        "name",
        "start",
        "stop",
        "allday",
        "privacy",
        "show_as",
        "state",
        "recurrency",
        "partner_ids",
        "alarm_ids",
        "user_id",
        "location",
        "videocall_location",
        "color",
        "recurrence_id",
        "rrule",
        "rrule_type",
        "final_date",
        "metadata",
    ] {
        update[name] = json!({"none":[]});
    }
    let guard = format!("lumiere:activity-block:v1:{activity}:if-confirmed:{start}:{stop}");
    update["description"] = json!({"some":guard});
    if let Some(changed) = remote {
        let (from, to) = times(&changed["baseline"], now)?;
        if binding["remoteId"].as_str().is_none_or(str::is_empty)
            || changed["remoteId"] != binding["remoteId"]
            || changed["lastVersion"].as_str().is_none_or(str::is_empty)
            || changed["lastVersion"] == binding["lastVersion"]
            || (from, to) == (start, stop)
        {
            return Err(conflict());
        }
        update["start"] = json!({"some":{"__timestamp_micros_since_unix_epoch__":from}});
        update["stop"] = json!({"some":{"__timestamp_micros_since_unix_epoch__":to}});
    } else {
        update["state"] = json!({"some":"cancelled"});
    }
    Ok(update)
}

pub(super) async fn receive(
    state: &AppState,
    session: &ApiSession,
    req: &Request,
    local: &Value,
    binding: &Value,
    remote: Option<&Value>,
) -> Result<Value, ApiError> {
    let org = id(&req.organization_id)?;
    let event = id(req.local_id.as_deref().ok_or_else(invalid)?)?;
    let update = params(local, binding, remote, Utc::now())?;
    dispatch_session_reducer(
        state,
        session,
        "update_calendar_event",
        json!([org, event, update]),
    )
    .await
    .map_err(|error| match error {
        ApiError::Unprocessable(_) => conflict(),
        other => other,
    })?;
    Ok(json!({"ok":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_current_bound_reservation_can_be_moved_or_cancelled() {
        let now = "2026-03-01T00:00:00Z".parse().unwrap();
        let local = json!({"activityId":"3","start":"2026-03-02T09:00:00.000Z",
            "stop":"2026-03-02T09:30:00.000Z","cancelled":false});
        let previous = json!({"remoteId":"event","lastVersion":"1","baseline":local});
        let mut next = json!({"remoteId":"event","lastVersion":"2",
            "baseline":{"start":"2026-03-02T11:00:00.000Z","stop":"2026-03-02T11:30:00.000Z"}});
        let moved = params(&local, &previous, Some(&next), now).unwrap();
        assert_eq!(moved.as_object().unwrap().len(), 20);
        assert!(moved["start"]["some"]["__timestamp_micros_since_unix_epoch__"].is_i64());
        assert_eq!(moved["state"], json!({"none":[]}));
        let cancelled = params(&local, &previous, None, now).unwrap();
        assert_eq!(cancelled["state"], json!({"some":"cancelled"}));
        assert_eq!(cancelled["start"], json!({"none":[]}));
        assert_eq!(cancelled["description"], moved["description"]);
        for (field, value) in [
            ("cancelled", json!(true)),
            ("start", json!("2026-03-02T09:05:00.000Z")),
        ] {
            let mut altered = local.clone();
            altered[field] = value;
            assert!(params(&altered, &previous, None, now).is_err());
        }
        assert!(params(&local, &previous, Some(&previous), now).is_err());
        next["remoteId"] = json!("another");
        assert!(params(&local, &previous, Some(&next), now).is_err());
        next["remoteId"] = json!("event");
        for bad in [
            "2026-03-02T11:00:00.123Z",
            "2026-03-02T11:00:00.000Z",
            "2026-05-01T09:00:00.000Z",
        ] {
            next["baseline"]["stop"] = json!(bad);
            assert!(params(&local, &previous, Some(&next), now).is_err());
        }
    }
}
