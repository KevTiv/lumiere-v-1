use super::*;
use anyhow::{ensure, Result};

fn command() -> Value {
    json!({
        "companyId": 11, "profileId": "a".repeat(32), "expectedRevision": 0,
        "command": {
            "action": "publish", "recipeKey": "shop", "recipeVersion": 2,
            "sourceOrdinal": 0, "sectionKey": "sales", "recipient": "b".repeat(64),
            "fields": ["sold_quantity", "sale_amount"],
            "expiresAt": "2027-01-01T00:00:00Z",
            "sales": {
                "shop": "Shop A", "currency": "RWF", "unit": "kg",
                "locale": "rw-RW", "coverage": "incremental",
                "from": "2026-04-01", "toExclusive": "2026-05-01"
            }
        }
    })
}

fn recipe() -> Value {
    json!({
        "format": "lumiere-import-recipe/v1",
        "slots": [{"key":"source-1","label":"private.xlsx","options":{"sections":[{
            "key":"sales", "worksheetName":"Shop", "firstRecord":2, "lastRecord":8,
            "targetEntity":"source_observation",
            "expectedHeaders":["shop","sale_date","product_label","currency_code",
                               "sold_quantity","sale_unit_price","Amount","source_cells"],
            "headerMap":{"Amount":"sale_amount"}
        }]}}]
    })
}

fn coverage() -> Value {
    json!({"complete":true,"files":[{
        "fileName":"private.xlsx", "sourceSha256":"d".repeat(64),
        "status":"prepared", "worksheet":"Shop",
        "sections":[{"key":"sales", "targetEntity":"source_observation",
                     "firstRecord":2, "lastRecord":8}]
    }]})
}

fn section(command: Value, receipt: Value) -> Result<Section> {
    let change: Change = serde_json::from_value(command)?;
    let Command::Publish(publication) = change.command else {
        anyhow::bail!("missing publication");
    };
    Section::from_recipe(
        &recipe(),
        &receipt,
        "private.xlsx".into(),
        "d".repeat(64),
        &publication,
    )
    .map_err(|_| anyhow::anyhow!("invalid section"))
}

fn assigned() -> Result<Assignment> {
    Ok(Assignment {
        organization: 4097,
        company: 11,
        profile: "a".repeat(32),
        revision: 1,
        publisher: "c".repeat(64),
        recipient: "b".repeat(64),
        request: "f".repeat(32),
        grant: Grant {
            section: section(command(), coverage())?,
            expires_at: "2027-01-01T00:00:00Z".into(),
            allow_generated_sku: false,
        },
    })
}

fn reviewer() -> FieldAccessContext {
    FieldAccessContext {
        organization_id: 4097,
        identity_hex: "b".repeat(64),
        role_id: 3,
        role_permissions: vec!["import_job:read".into(), "sale_order_line:read".into()],
        ..FieldAccessContext::default()
    }
}

fn item() -> Value {
    json!({
        "key":"sales-row-5", "label":"private label", "issue":"private note",
        "source":{"row":5, "file":"private.xlsx", "sheet":"Shop", "sha256":"d".repeat(64)},
        "fields":[], "proposed":{
            "shop":"Shop A", "sale_date":"2026-04-24", "currency_code":"RWF",
            "sold_quantity":"3.50", "sale_amount":"44891",
            "source_cells":"private cells", "source_worksheet":"Shop"
        }
    })
}

#[test]
fn publication_requires_unrestricted_authority_not_a_role_name() {
    let mut access = reviewer();
    access.role_name = "Owner".into();
    assert!(!full_administrator(&access));
    access.role_permissions = vec!["*:*".into()];
    assert!(full_administrator(&access));
    access.role_name = "Administrator".into();
    assert!(full_administrator(&access));
    access.org_permissions.push(stdb_auth::ActionPermission {
        resource: "sale_order_line".into(),
        action: "read".into(),
        allow: false,
    });
    assert!(!full_administrator(&access));
}

#[test]
fn grant_checks_current_identity_revision_expiry_and_role() -> Result<()> {
    let assigned = assigned()?;
    let session = reviewer();
    let now = "2026-12-01T00:00:00Z".parse::<DateTime<Utc>>()?;
    let expiry = "2027-01-01T00:00:00Z".parse::<DateTime<Utc>>()?;
    ensure!(assigned.authorize(1, &session, &session, now).is_ok());
    // Replacing or revoking the grant advances the head even before dispatch.
    ensure!(assigned.authorize(2, &session, &session, now).is_err());
    ensure!(assigned.authorize(1, &session, &session, expiry).is_err());
    let mut other = reviewer();
    other.identity_hex = "c".repeat(64);
    ensure!(assigned.authorize(1, &session, &other, now).is_err());
    other = reviewer();
    other.organization_id += 1;
    ensure!(assigned.authorize(1, &session, &other, now).is_err());
    other = reviewer();
    other.role_permissions = vec!["import_job:read".into()];
    ensure!(assigned.authorize(1, &session, &other, now).is_err());
    Ok(())
}

#[test]
fn masked_projection_excludes_other_sections_and_sensitive_fields() -> Result<()> {
    let assigned = assigned()?;
    let mut restricted = reviewer();
    restricted
        .field_permissions
        .push(serde_json::from_value(json!({
            "roleId": 3, "resource":"sale_order_line", "action":"read",
            "allowedFields":["product_uom_qty"]
        }))?);
    let at = "2026-12-01T00:00:00Z".parse::<DateTime<Utc>>()?;
    let fields = assigned
        .authorize(1, &reviewer(), &restricted, at)
        .map_err(|_| anyhow::anyhow!("section should be visible"))?;
    ensure!(fields == BTreeSet::from(["sold_quantity".to_string()]));
    let section = &assigned.grant.section;
    let values = section.mask(serde_json::from_value(item())?, &fields);
    ensure!(serde_json::to_value(values)? == json!({"sold_quantity":"3.50"}));
    for (pointer, value) in [
        ("/key", "sales-private-row-5"),
        ("/source/file", "other.xlsx"),
        ("/source/sheet", "Other"),
        ("/source/sha256", "different"),
        ("/proposed/shop", "Shop B"),
        ("/proposed/sale_date", "2026-05-01"),
        ("/proposed/currency_code", "USD"),
    ] {
        let mut changed = item();
        let slot = changed
            .pointer_mut(pointer)
            .ok_or_else(|| anyhow::anyhow!("missing fixture field"))?;
        *slot = json!(value);
        ensure!(section
            .mask(serde_json::from_value(changed)?, &fields)
            .is_none());
    }
    Ok(())
}

#[test]
fn rejects_raw_fields_unverified_sources_and_business_commands() {
    let mut raw = command();
    raw["command"]["fields"] = json!(["source_cells"]);
    assert!(section(raw, coverage()).is_err());
    let mut changed = coverage();
    changed["files"][0]["sourceSha256"] = json!("f".repeat(64));
    assert!(section(command(), changed).is_err());
    let mut changed = command();
    changed["command"]["action"] = json!("dispatch");
    assert!(serde_json::from_value::<Change>(changed).is_err());
    let mut revoke = command();
    revoke["command"] = json!({"action":"revoke"});
    assert!(serde_json::from_value::<Change>(revoke.clone()).is_ok());
    revoke["command"]["recipient"] = json!("c".repeat(64));
    assert!(serde_json::from_value::<Change>(revoke).is_err());
}
