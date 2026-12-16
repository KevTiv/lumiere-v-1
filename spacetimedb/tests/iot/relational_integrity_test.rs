//! IOT-007/008/009/010: company_id denormalization on IoTTelemetry, IoTThreshold,
//! IoTAlert, and IoTAction — all four previously had no company_id column at all.
use spacetimedb::{ReducerContext, Table};

use crate::core::persistence::{organization_commit, organization_row_change};
use crate::iot::actions::{
    acknowledge_iot_action, create_iot_action, fail_iot_action, iot_action, CreateActionParams,
};
use crate::iot::alerts::{create_iot_alert, iot_alert, resolve_iot_alert};
use crate::iot::integrations::link_device_to_location;
use crate::iot::registry::{
    iot_device, iot_hub, register_iot_device, register_iot_hub, sync_hub_devices, DeviceSyncEntry,
    RegisterDeviceParams, RegisterHubParams,
};
use crate::iot::telemetry::{
    iot_telemetry, iot_threshold, record_telemetry, set_iot_threshold, RecordTelemetryParams,
};
use crate::test_harness::{ensure_test_superuser, OrgFixture};

fn seed_device(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    name: &str,
    device_type: &str,
) -> Result<u64, String> {
    register_iot_hub(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        RegisterHubParams {
            name: format!("{name} Hub"),
            serial: format!("SN-{name}"),
            ip_address: None,
            firmware_version: None,
            metadata: None,
        },
    )?;
    let hub_id = ctx
        .db
        .iot_hub()
        .iter()
        .find(|h| h.organization_id == fixture.organization_id && h.serial == format!("SN-{name}"))
        .map(|h| h.id)
        .ok_or("hub missing after register")?;

    register_iot_device(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        hub_id,
        RegisterDeviceParams {
            name: name.to_string(),
            device_type: device_type.to_string(),
            identifier: format!("ID-{name}"),
            capabilities: vec![],
            metadata: None,
        },
    )?;
    ctx.db
        .iot_device()
        .iter()
        .find(|d| d.organization_id == fixture.organization_id && d.name == name)
        .map(|d| d.id)
        .ok_or_else(|| format!("device {name} missing after register"))
}

/// IOT-007/008: telemetry readings and threshold configs both carry the
/// device's company_id.
pub fn test_telemetry_and_threshold_company_id(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let device_id = seed_device(ctx, &fixture, "Iot Temp Sensor", "TemperatureSensor")?;

    record_telemetry(
        ctx,
        fixture.organization_id,
        device_id,
        RecordTelemetryParams {
            sensor_type: "temperature".to_string(),
            value: 21.5,
            raw_value: None,
            unit: "Celsius".to_string(),
            quality: "good".to_string(),
        },
    )?;
    let reading = ctx
        .db
        .iot_telemetry()
        .iter()
        .find(|t| t.device_id == device_id)
        .ok_or("telemetry row missing")?;
    if reading.company_id != fixture.company_id {
        return Err(format!(
            "telemetry company_id {} != device company_id {}",
            reading.company_id, fixture.company_id
        ));
    }

    set_iot_threshold(
        ctx,
        fixture.organization_id,
        device_id,
        "temperature".to_string(),
        Some(0.0),
        Some(30.0),
        "Warning".to_string(),
    )?;
    let threshold = ctx
        .db
        .iot_threshold()
        .iter()
        .find(|t| t.device_id == device_id)
        .ok_or("threshold row missing")?;
    if threshold.company_id != fixture.company_id {
        return Err(format!(
            "threshold company_id {} != device company_id {}",
            threshold.company_id, fixture.company_id
        ));
    }
    // A degraded measurement is history, never a trusted threshold breach.
    for quality in ["bad", "uncertain", "good"] {
        record_telemetry(
            ctx,
            fixture.organization_id,
            device_id,
            RecordTelemetryParams {
                sensor_type: "temperature".to_string(),
                value: 31.0,
                raw_value: None,
                unit: "Celsius".to_string(),
                quality: quality.to_string(),
            },
        )?;
        let readings = ctx
            .db
            .iot_telemetry()
            .iter()
            .filter(|row| row.device_id == device_id && row.value == 31.0 && row.quality == quality)
            .count();
        let alerts = ctx
            .db
            .iot_alert()
            .iter()
            .filter(|row| row.device_id == device_id)
            .count();
        if readings != 1 || alerts != usize::from(quality == "good") {
            return Err(format!("unexpected {quality} telemetry or alert count"));
        }
    }
    Ok(())
}

/// IOT-009: a threshold breach auto-creates an IoTAlert carrying the device's
/// company_id. IOT-010: create_iot_action also carries it.
pub fn test_alert_and_action_company_id(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let device_id = seed_device(ctx, &fixture, "Iot Alert Sensor", "TemperatureSensor")?;

    set_iot_threshold(
        ctx,
        fixture.organization_id,
        device_id,
        "temperature".to_string(),
        Some(0.0),
        Some(30.0),
        "Critical".to_string(),
    )?;

    // Breach the max — record_telemetry auto-creates an IoTAlert inline.
    record_telemetry(
        ctx,
        fixture.organization_id,
        device_id,
        RecordTelemetryParams {
            sensor_type: "temperature".to_string(),
            value: 99.0,
            raw_value: None,
            unit: "Celsius".to_string(),
            quality: "good".to_string(),
        },
    )?;
    let alert = ctx
        .db
        .iot_alert()
        .iter()
        .find(|a| a.device_id == device_id)
        .ok_or("alert row missing after threshold breach")?;
    if alert.company_id != fixture.company_id {
        return Err(format!(
            "alert company_id {} != device company_id {}",
            alert.company_id, fixture.company_id
        ));
    }

    let action_device_id = seed_device(ctx, &fixture, "Iot Action Printer", "ReceiptPrinter")?;
    create_iot_action(
        ctx,
        fixture.organization_id,
        action_device_id,
        CreateActionParams {
            action_type: "PrintReceipt".to_string(),
            payload: r#"{"order_id":1}"#.to_string(),
            triggered_by: "test".to_string(),
        },
    )?;
    let action = ctx
        .db
        .iot_action()
        .iter()
        .find(|a| a.device_id == action_device_id)
        .ok_or("action row missing")?;
    if action.company_id != fixture.company_id {
        return Err(format!(
            "action company_id {} != device company_id {}",
            action.company_id, fixture.company_id
        ));
    }
    Ok(())
}

/// IOT-011: `link_device_to_location` must reject a stock_location that
/// belongs to a different organization than the device (the IOT-002 check
/// already exists in `link_device_to_location` — this proves it).
pub fn test_link_device_rejects_cross_org(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let other_org = OrgFixture::seed_minimal(ctx)?;
    let device_id = seed_device(ctx, &fixture, "Iot Cross Org Device", "TemperatureSensor")?;

    let location_error = link_device_to_location(
        ctx,
        fixture.organization_id,
        device_id,
        other_org.location_id,
    )
    .err()
    .ok_or("cross-org location link unexpectedly succeeded")?;
    if !location_error.contains("does not belong to the same organization") {
        return Err(format!(
            "unexpected cross-org location link error: {location_error}"
        ));
    }
    let unlinked = ctx
        .db
        .iot_device()
        .id()
        .find(&device_id)
        .ok_or("device missing after cross-org location attempt")?;
    if unlinked.stock_location_id.is_some() {
        return Err("cross-org location link was persisted despite rejection".to_string());
    }
    Ok(())
}

/// A device discovery batch is one ordered organization commit, including
/// every changed device and no rows from another tenant.
pub fn test_device_sync_records_one_ordered_commit(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let device_id = seed_device(ctx, &fixture, "Iot Sync Existing", "TemperatureSensor")?;
    let hub_id = ctx
        .db
        .iot_device()
        .id()
        .find(&device_id)
        .ok_or("sync device missing")?
        .hub_id;
    let before_commits = ctx
        .db
        .organization_commit()
        .organization_commit_by_org()
        .filter(&fixture.organization_id)
        .count();

    sync_hub_devices(
        ctx,
        fixture.organization_id,
        hub_id,
        vec![
            DeviceSyncEntry {
                identifier: "ID-Iot Sync Existing".to_string(),
                name: "Iot Sync Existing Updated".to_string(),
                device_type: "TemperatureSensor".to_string(),
                capabilities: vec!["temperature".to_string()],
            },
            DeviceSyncEntry {
                identifier: "ID-Iot Sync New".to_string(),
                name: "Iot Sync New".to_string(),
                device_type: "BarcodeScanner".to_string(),
                capabilities: vec!["barcode".to_string()],
            },
        ],
    )?;

    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .organization_commit_by_org()
        .filter(&fixture.organization_id)
        .collect();
    if commits.len() != before_commits + 1 {
        return Err("device sync must create exactly one commit".to_string());
    }
    let commit = commits
        .iter()
        .max_by_key(|commit| commit.sequence)
        .ok_or("device sync commit missing")?;
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .organization_row_change_by_commit()
        .filter(&fixture.organization_id)
        .filter(|change| change.commit_sequence == commit.sequence)
        .collect();
    changes.sort_by_key(|change| change.ordinal);
    let synced_ids: Vec<u64> = ctx
        .db
        .iot_device()
        .iter()
        .filter(|device| device.hub_id == hub_id)
        .filter(|device| {
            device.identifier == "ID-Iot Sync Existing" || device.identifier == "ID-Iot Sync New"
        })
        .map(|device| device.id)
        .collect();
    let new_device_id = ctx
        .db
        .iot_device()
        .iter()
        .find(|device| device.identifier == "ID-Iot Sync New")
        .map(|device| device.id)
        .ok_or("new synced device missing")?;
    if commit.row_change_count != 2
        || changes.len() != 2
        || changes[0].row_identity_json != format!(r#"{{"id":{device_id}}}"#)
        || changes[1].row_identity_json != format!(r#"{{"id":{new_device_id}}}"#)
        || changes.iter().enumerate().any(|(ordinal, change)| {
            change.ordinal as usize != ordinal
                || change.table_name != "iot_device"
                || change.organization_id != fixture.organization_id
        })
        || changes
            .iter()
            .filter_map(|change| {
                serde_json::from_str::<serde_json::Value>(&change.row_identity_json).ok()
            })
            .filter_map(|identity| identity.get("id").and_then(serde_json::Value::as_u64))
            .any(|id| !synced_ids.contains(&id))
    {
        return Err("device sync commit did not preserve exact ordered org rows".to_string());
    }
    Ok(())
}

/// COV-16: resolving an alert is a one-way transition. Cross-organization
/// resolution and a replay of the accepted resolution must both be rejected
/// and leave the alert row unchanged.
pub fn test_resolve_alert_rejects_replay(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let other = OrgFixture::seed_minimal(ctx)?;
    let device_id = seed_device(ctx, &fixture, "Cov16 Resolve Sensor", "TemperatureSensor")?;

    create_iot_alert(
        ctx,
        fixture.organization_id,
        device_id,
        "cov16_manual".to_string(),
        "Warning".to_string(),
        "COV-16 resolve proof".to_string(),
    )?;
    let open = ctx
        .db
        .iot_alert()
        .iter()
        .find(|a| a.device_id == device_id && a.alert_type == "cov16_manual")
        .ok_or("COV-16 alert missing after create")?;
    if open.resolved_at.is_some() || open.resolved_by.is_some() {
        return Err("new alert must start unresolved".to_string());
    }

    if resolve_iot_alert(ctx, other.organization_id, open.id).is_ok() {
        return Err("cross-organization resolution must be rejected".to_string());
    }
    let untouched = ctx
        .db
        .iot_alert()
        .id()
        .find(&open.id)
        .ok_or("alert vanished after rejected resolution")?;
    if untouched != open {
        return Err("rejected cross-organization resolution mutated the alert".to_string());
    }

    resolve_iot_alert(ctx, fixture.organization_id, open.id)?;
    let resolved = ctx
        .db
        .iot_alert()
        .id()
        .find(&open.id)
        .ok_or("alert vanished after resolution")?;
    if resolved.resolved_at.is_none() || resolved.resolved_by != Some(ctx.sender()) {
        return Err("resolution did not persist resolved_at/resolved_by".to_string());
    }

    match resolve_iot_alert(ctx, fixture.organization_id, open.id) {
        Err(message) if message.contains("already resolved") => {}
        Err(message) => return Err(format!("unexpected replay rejection: {message}")),
        Ok(()) => return Err("replayed resolution must be rejected".to_string()),
    }
    let after_replay = ctx
        .db
        .iot_alert()
        .id()
        .find(&open.id)
        .ok_or("alert vanished after replay")?;
    if after_replay != resolved {
        return Err("rejected replay mutated the resolved alert".to_string());
    }
    Ok(())
}

/// COV-16: device acknowledgement is only valid after Sent and cannot be
/// replayed to overwrite the original acknowledgement/result.
pub fn test_acknowledge_action_rejects_stale_state(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let device_id = seed_device(ctx, &fixture, "Cov16 Action Device", "WeighingScale")?;
    create_iot_action(
        ctx,
        fixture.organization_id,
        device_id,
        CreateActionParams {
            action_type: "Custom".to_string(),
            payload: r#"{"cmd":"get_reading"}"#.to_string(),
            triggered_by: "cov16".to_string(),
        },
    )?;
    let pending = ctx
        .db
        .iot_action()
        .iter()
        .find(|action| action.device_id == device_id)
        .ok_or("COV-16 action missing after create")?;

    // Gateway may acknowledge before mark_action_sent lands: Pending is accepted.
    acknowledge_iot_action(
        ctx,
        fixture.organization_id,
        pending.id,
        Some(r#"{"value":12.5}"#.to_string()),
    )?;
    let acknowledged = ctx
        .db
        .iot_action()
        .id()
        .find(&pending.id)
        .ok_or("COV-16 action vanished after acknowledgement")?;
    if acknowledged.status != "Acknowledged" || acknowledged.acknowledged_at.is_none() {
        return Err("action acknowledgement was not persisted".to_string());
    }

    if acknowledge_iot_action(
        ctx,
        fixture.organization_id,
        pending.id,
        Some(r#"{"value":99}"#.to_string()),
    )
    .is_ok()
    {
        return Err("acknowledged action replay must be rejected".to_string());
    }
    if fail_iot_action(
        ctx,
        fixture.organization_id,
        pending.id,
        "late failure".to_string(),
    )
    .is_ok()
    {
        return Err("late failure overwrote a terminal acknowledgement".to_string());
    }
    let after_replay = ctx
        .db
        .iot_action()
        .id()
        .find(&pending.id)
        .ok_or("COV-16 action vanished after replay")?;
    if after_replay.status != acknowledged.status
        || after_replay.acknowledged_at != acknowledged.acknowledged_at
        || after_replay.result_payload != acknowledged.result_payload
    {
        return Err("rejected acknowledgement replay mutated the action".to_string());
    }
    Ok(())
}
