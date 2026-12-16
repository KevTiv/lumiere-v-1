/// Fleet & Geo Module — Vehicle tracking, POS terminals, warehouse geo
///
/// # Tables
/// | Table | Description |
/// |-------|-------------|
/// | **FleetVehicle** | Vehicle with GPS lat/lng, driver, status |
/// | **PosTerminal** | POS terminal with lat/lng, status, revenue |
/// | **WarehouseGeo** | Lat/lng enrichment for warehouse records |
use crate::core::business_changes::{capture_business_audit, merge_business_audit_changes};
use crate::core::business_changes::{history_fields, write_business_audit};
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::core::organization::require_company_in_organization;
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::{check_permission, AuditLogParams};
use crate::hr::employees::hr_employee;
use crate::inventory::warehouse::warehouse;

// ============================================================================
// ENUMS
// ============================================================================

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum VehicleStatus {
    Active,
    Idle,
    Maintenance,
    Offline,
}

impl VehicleStatus {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "active" => Ok(Self::Active),
            "idle" => Ok(Self::Idle),
            "maintenance" => Ok(Self::Maintenance),
            "offline" => Ok(Self::Offline),
            other => Err(format!(
                "Invalid vehicle status '{}'. Valid: active, idle, maintenance, offline",
                other
            )),
        }
    }
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum PosStatus {
    Open,
    Closed,
    Error,
    Maintenance,
}

impl PosStatus {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "open" => Ok(Self::Open),
            "closed" => Ok(Self::Closed),
            "error" => Ok(Self::Error),
            "maintenance" => Ok(Self::Maintenance),
            other => Err(format!(
                "Invalid POS status '{}'. Valid: open, closed, error, maintenance",
                other
            )),
        }
    }
}

// ============================================================================
// TABLES
// ============================================================================

/// FleetVehicle — a vehicle tracked with GPS coordinates
#[derive(Clone)]
#[spacetimedb::table(
    accessor = fleet_vehicle,
    public,
    index(accessor = fleet_vehicle_by_org, btree(columns = [organization_id])),
    index(accessor = fleet_vehicle_by_company, btree(columns = [company_id])),
    index(accessor = fleet_vehicle_by_status, btree(columns = [status]))
)]
pub struct FleetVehicle {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    pub organization_id: u64,
    pub company_id: u64,
    pub name: String, // e.g. "Truck #101"
    pub license_plate: Option<String>,
    pub driver_name: Option<String>,
    pub driver_id: Option<u64>,       // FK -> HrEmployee.id
    pub service_type_id: Option<u64>, // FK -> FleetVehicleServiceType.id
    pub status: VehicleStatus,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub heading: Option<f64>, // degrees (0–360)
    pub last_position_at: Option<Timestamp>,
    pub fuel_level: Option<f64>, // 0.0–1.0
    pub odometer_km: Option<f64>,
    pub vehicle_type: String, // "truck", "van", "bike", etc.
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// PosTerminal — a point-of-sale terminal with geo location
#[derive(Clone)]
#[spacetimedb::table(
    accessor = pos_terminal,
    public,
    index(accessor = pos_terminal_by_org, btree(columns = [organization_id])),
    index(accessor = pos_terminal_by_status, btree(columns = [status]))
)]
pub struct PosTerminal {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    pub organization_id: u64,
    pub name: String, // e.g. "NYC Store — 5th Ave"
    pub location_label: Option<String>,
    pub status: PosStatus,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub daily_revenue: f64,
    pub open_orders: u32,
    pub currency_id: Option<u64>,
    pub company_id: Option<u64>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// WarehouseGeo — adds lat/lng to existing warehouse records
#[derive(Clone)]
#[spacetimedb::table(
    accessor = warehouse_geo,
    public,
    index(accessor = warehouse_geo_by_org, btree(columns = [organization_id])),
    index(accessor = warehouse_geo_by_warehouse, btree(columns = [warehouse_id]))
)]
pub struct WarehouseGeo {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    pub organization_id: u64,
    pub warehouse_id: u64, // FK → Warehouse.id
    pub latitude: f64,
    pub longitude: f64,
    pub address: Option<String>,
    pub city: Option<String>,
    pub country_code: Option<String>,
    pub manager_name: Option<String>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

/// FleetVehicleServiceType — reference list of vehicle service/maintenance types.
/// `company_id = None` means the type is shared across every company in the org.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = fleet_vehicle_service_type,
    public,
    index(accessor = fleet_vehicle_service_type_by_org, btree(columns = [organization_id]))
)]
pub struct FleetVehicleServiceType {
    #[primary_key]
    #[auto_inc]
    pub id: u64,

    pub organization_id: u64,
    pub company_id: Option<u64>,
    pub name: String,
    pub is_active: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateFleetVehicleParams {
    pub name: String,
    pub vehicle_type: String,
    pub license_plate: Option<String>,
    pub driver_name: Option<String>,
    pub driver_id: Option<u64>,
    pub service_type_id: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateFleetVehicleServiceTypeParams {
    pub name: String,
    pub company_id: Option<u64>,
}

/// Patch semantics: outer `None` = leave unchanged; `Some(None)` = clear the FK;
/// `Some(Some(id))` = set/validate the FK.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateFleetVehicleParams {
    pub driver_id: Option<Option<u64>>,
    pub service_type_id: Option<Option<u64>>,
}

/// Patch semantics for descriptive vehicle details: outer `None` = leave unchanged;
/// `Some(None)` = clear (only for nullable columns); `Some(Some(v))` = set.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateFleetVehicleDetailsParams {
    pub name: Option<String>,
    pub vehicle_type: Option<String>,
    pub license_plate: Option<Option<String>>,
    pub driver_name: Option<Option<String>>,
    pub odometer_km: Option<Option<f64>>,
    pub fuel_level: Option<Option<f64>>,
    pub metadata: Option<Option<String>>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateVehiclePositionParams {
    pub latitude: f64,
    pub longitude: f64,
    pub speed_kmh: f64,
    pub heading: f64,
    pub status: String,
}

// ============================================================================
// REDUCERS
// ============================================================================

pub(super) fn require_fleet_vehicle_company(
    vehicle: &FleetVehicle,
    organization_id: u64,
    company_id: u64,
) -> Result<(), String> {
    if vehicle.organization_id != organization_id {
        return Err("Vehicle does not belong to this organization".to_string());
    }
    if vehicle.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    Ok(())
}

/// FLT-003: driver_id must resolve to an active hr_employee in this org/company.
pub(super) fn require_fleet_driver_in_org_and_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    driver_id: u64,
) -> Result<(), String> {
    let employee = ctx
        .db
        .hr_employee()
        .id()
        .find(&driver_id)
        .ok_or_else(|| format!("Driver employee {} not found", driver_id))?;
    if employee.organization_id != organization_id {
        return Err("Driver does not belong to this organization".to_string());
    }
    if employee.company_id != company_id {
        return Err("Driver does not belong to this company".to_string());
    }
    if !employee.is_active || employee.deleted_at.is_some() {
        return Err("Driver employee is not active".to_string());
    }
    Ok(())
}

/// FLT-004: service_type_id must resolve to an active FleetVehicleServiceType in
/// this org; when the type carries a company_id, it must match the vehicle's.
pub(super) fn require_fleet_service_type_in_org_and_company(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    service_type_id: u64,
) -> Result<(), String> {
    let service_type = ctx
        .db
        .fleet_vehicle_service_type()
        .id()
        .find(&service_type_id)
        .ok_or_else(|| format!("Service type {} not found", service_type_id))?;
    if service_type.organization_id != organization_id {
        return Err("Service type does not belong to this organization".to_string());
    }
    if let Some(st_company_id) = service_type.company_id {
        if st_company_id != company_id {
            return Err("Service type does not belong to this company".to_string());
        }
    }
    if !service_type.is_active {
        return Err(format!("Service type {} is not active", service_type_id));
    }
    Ok(())
}

/// Create or register a fleet vehicle
#[reducer]
pub fn create_fleet_vehicle(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: CreateFleetVehicleParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "fleet_vehicle", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    if params.name.trim().is_empty() {
        return Err("Vehicle name cannot be empty".to_string());
    }
    if params.vehicle_type.trim().is_empty() {
        return Err("Vehicle type cannot be empty".to_string());
    }
    if let Some(driver_id) = params.driver_id {
        require_fleet_driver_in_org_and_company(ctx, organization_id, company_id, driver_id)?;
    }
    if let Some(service_type_id) = params.service_type_id {
        require_fleet_service_type_in_org_and_company(
            ctx,
            organization_id,
            company_id,
            service_type_id,
        )?;
    }

    let row = ctx.db.fleet_vehicle().insert(FleetVehicle {
        id: 0,
        organization_id,
        company_id,
        name: params.name.trim().to_string(),
        license_plate: params.license_plate,
        driver_name: params.driver_name,
        driver_id: params.driver_id,
        service_type_id: params.service_type_id,
        status: VehicleStatus::Idle,
        latitude: None,
        longitude: None,
        speed_kmh: None,
        heading: None,
        last_position_at: None,
        fuel_level: None,
        odometer_km: None,
        vehicle_type: params.vehicle_type.trim().to_string(),
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_fleet_vehicle",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "fleet_vehicle",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": row.name,
                    "vehicle_type": row.vehicle_type,
                    "company_id": company_id
                })
                .to_string(),
            ),
            changed_fields: vec![
                "name".to_string(),
                "vehicle_type".to_string(),
                "company_id".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Create a fleet vehicle service/maintenance type.
#[reducer]
pub fn create_fleet_vehicle_service_type(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateFleetVehicleServiceTypeParams,
) -> Result<(), String> {
    save_fleet_service_type(ctx, organization_id, params, false)
}

/// Create an active type for one company, reusing its exact name on a retry.
#[reducer]
pub fn create_company_fleet_service_type(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    name: String,
) -> Result<(), String> {
    save_fleet_service_type(
        ctx,
        organization_id,
        CreateFleetVehicleServiceTypeParams {
            name,
            company_id: Some(company_id),
        },
        true,
    )
}

fn save_fleet_service_type(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateFleetVehicleServiceTypeParams,
    reuse_active: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "fleet_vehicle_service_type", "create")?;

    if params.name.trim().is_empty() {
        return Err("Service type name cannot be empty".to_string());
    }
    if let Some(company_id) = params.company_id {
        require_company_in_organization(ctx, organization_id, company_id)?;
    }

    if reuse_active
        && ctx
            .db
            .fleet_vehicle_service_type()
            .fleet_vehicle_service_type_by_org()
            .filter(&organization_id)
            .any(|row| {
                row.company_id == params.company_id
                    && row.is_active
                    && row.name == params.name.trim()
            })
    {
        return Ok(());
    }

    let row = ctx
        .db
        .fleet_vehicle_service_type()
        .insert(FleetVehicleServiceType {
            id: 0,
            organization_id,
            company_id: params.company_id,
            name: params.name.trim().to_string(),
            is_active: true,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
        });

    write_business_audit(
        ctx,
        organization_id,
        "create_fleet_vehicle_service_type",
        AuditLogParams {
            company_id: params.company_id,
            table_name: "fleet_vehicle_service_type",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "name": row.name }).to_string()),
            changed_fields: vec!["name".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Update a fleet vehicle's driver_id and/or service_type_id (FLT-003/FLT-004).
#[reducer]
pub fn update_fleet_vehicle(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    vehicle_id: u64,
    params: UpdateFleetVehicleParams,
) -> Result<(), String> {
    require_company_in_organization(ctx, organization_id, company_id)?;

    let vehicle = ctx
        .db
        .fleet_vehicle()
        .id()
        .find(&vehicle_id)
        .ok_or_else(|| format!("Vehicle {} not found", vehicle_id))?;

    require_fleet_vehicle_company(&vehicle, organization_id, company_id)?;
    check_permission(ctx, organization_id, "fleet_vehicle", "write")?;

    let next_driver_id = match params.driver_id {
        Some(Some(driver_id)) => {
            require_fleet_driver_in_org_and_company(ctx, organization_id, company_id, driver_id)?;
            Some(driver_id)
        }
        Some(None) => None,
        None => vehicle.driver_id,
    };
    let next_service_type_id = match params.service_type_id {
        Some(Some(service_type_id)) => {
            require_fleet_service_type_in_org_and_company(
                ctx,
                organization_id,
                company_id,
                service_type_id,
            )?;
            Some(service_type_id)
        }
        Some(None) => None,
        None => vehicle.service_type_id,
    };

    ctx.db.fleet_vehicle().id().update(FleetVehicle {
        driver_id: next_driver_id,
        service_type_id: next_service_type_id,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..vehicle
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_fleet_vehicle",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "fleet_vehicle",
            record_id: vehicle_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "driver_id": next_driver_id,
                    "service_type_id": next_service_type_id
                })
                .to_string(),
            ),
            changed_fields: vec!["driver_id".to_string(), "service_type_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Update a fleet vehicle's descriptive details (name, type, plate, driver name,
/// odometer, fuel level, metadata). Driver/service-type FKs stay on `update_fleet_vehicle`.
#[reducer]
pub fn update_fleet_vehicle_details(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    vehicle_id: u64,
    params: UpdateFleetVehicleDetailsParams,
) -> Result<(), String> {
    require_company_in_organization(ctx, organization_id, company_id)?;

    let vehicle = ctx
        .db
        .fleet_vehicle()
        .id()
        .find(&vehicle_id)
        .ok_or_else(|| format!("Vehicle {} not found", vehicle_id))?;

    require_fleet_vehicle_company(&vehicle, organization_id, company_id)?;
    check_permission(ctx, organization_id, "fleet_vehicle", "write")?;

    let next_name = match params.name {
        Some(name) => {
            if name.trim().is_empty() {
                return Err("Vehicle name cannot be empty".to_string());
            }
            name.trim().to_string()
        }
        None => vehicle.name.clone(),
    };
    let next_vehicle_type = match params.vehicle_type {
        Some(vehicle_type) => {
            if vehicle_type.trim().is_empty() {
                return Err("Vehicle type cannot be empty".to_string());
            }
            vehicle_type.trim().to_string()
        }
        None => vehicle.vehicle_type.clone(),
    };
    let next_license_plate = match params.license_plate {
        Some(v) => v,
        None => vehicle.license_plate.clone(),
    };
    let next_driver_name = match params.driver_name {
        Some(v) => v,
        None => vehicle.driver_name.clone(),
    };
    let next_odometer_km = match params.odometer_km {
        Some(v) => v,
        None => vehicle.odometer_km,
    };
    if let Some(odometer_km) = next_odometer_km {
        if !odometer_km.is_finite() || odometer_km < 0.0 {
            return Err("odometer_km must be a non-negative number".to_string());
        }
    }
    let next_fuel_level = match params.fuel_level {
        Some(v) => v,
        None => vehicle.fuel_level,
    };
    if let Some(fuel_level) = next_fuel_level {
        if !fuel_level.is_finite() || !(0.0..=1.0).contains(&fuel_level) {
            return Err("fuel_level must be between 0.0 and 1.0".to_string());
        }
    }
    let next_metadata = match params.metadata {
        Some(v) => v,
        None => vehicle.metadata.clone(),
    };

    let history = |source: &FleetVehicle| {
        history_fields!(source, name, vehicle_type, odometer_km, fuel_level)
    };
    let history_before = history(&vehicle);
    let saved = ctx.db.fleet_vehicle().id().update(FleetVehicle {
        name: next_name.clone(),
        vehicle_type: next_vehicle_type.clone(),
        license_plate: next_license_plate.clone(),
        driver_name: next_driver_name.clone(),
        odometer_km: next_odometer_km,
        fuel_level: next_fuel_level,
        metadata: next_metadata,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..vehicle
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_fleet_vehicle_details",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "fleet_vehicle",
            record_id: vehicle_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": next_name,
                    "vehicle_type": next_vehicle_type,
                    "license_plate": next_license_plate,
                    "driver_name": next_driver_name,
                    "odometer_km": next_odometer_km,
                    "fuel_level": next_fuel_level
                })
                .to_string(),
            ),
            changed_fields: vec![
                "name".to_string(),
                "vehicle_type".to_string(),
                "license_plate".to_string(),
                "driver_name".to_string(),
                "odometer_km".to_string(),
                "fuel_level".to_string(),
                "metadata".to_string(),
            ],
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    Ok(())
}

/// Update a vehicle's last-known GPS position and status (operational state only).
///
/// High-frequency historical telemetry must not call this at sample cadence —
/// use an external time-series tier and downsample last-known updates here.
#[reducer]
pub fn update_vehicle_position(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    vehicle_id: u64,
    params: UpdateVehiclePositionParams,
) -> Result<(), String> {
    require_company_in_organization(ctx, organization_id, company_id)?;

    let vehicle = ctx
        .db
        .fleet_vehicle()
        .id()
        .find(&vehicle_id)
        .ok_or_else(|| format!("Vehicle {} not found", vehicle_id))?;

    require_fleet_vehicle_company(&vehicle, organization_id, company_id)?;
    check_permission(ctx, organization_id, "fleet_vehicle", "write")?;

    let new_status = VehicleStatus::from_str(&params.status)?;

    ctx.db.fleet_vehicle().id().update(FleetVehicle {
        latitude: Some(params.latitude),
        longitude: Some(params.longitude),
        speed_kmh: Some(params.speed_kmh),
        heading: Some(params.heading),
        status: new_status,
        last_position_at: Some(ctx.timestamp),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..vehicle
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_vehicle_position",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "fleet_vehicle",
            record_id: vehicle_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "latitude": params.latitude,
                    "longitude": params.longitude,
                    "status": params.status
                })
                .to_string(),
            ),
            changed_fields: vec![
                "latitude".to_string(),
                "longitude".to_string(),
                "status".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Create a POS terminal
#[reducer]
pub fn create_pos_terminal(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: Option<u64>,
    name: String,
    location_label: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "pos_terminal", "create")?;

    // FLT-001: validate company belongs to this organization when provided
    if let Some(cid) = company_id {
        require_company_in_organization(ctx, organization_id, cid)?;
    }

    let row = ctx.db.pos_terminal().insert(PosTerminal {
        id: 0,
        organization_id,
        name,
        location_label,
        status: PosStatus::Closed,
        latitude,
        longitude,
        daily_revenue: 0.0,
        open_orders: 0,
        currency_id: None,
        company_id,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: None,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_pos_terminal",
        AuditLogParams {
            company_id,
            table_name: "pos_terminal",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "name": row.name, "company_id": company_id }).to_string(),
            ),
            changed_fields: vec!["name".to_string(), "company_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn update_pos_terminal(
    ctx: &ReducerContext,
    terminal_id: u64,
    status: String,
    daily_revenue: f64,
    open_orders: u32,
) -> Result<(), String> {
    let terminal = ctx
        .db
        .pos_terminal()
        .id()
        .find(&terminal_id)
        .ok_or_else(|| format!("POS terminal {} not found", terminal_id))?;

    check_permission(ctx, terminal.organization_id, "pos_terminal", "write")?;

    let new_status = PosStatus::from_str(&status)?;

    ctx.db.pos_terminal().id().update(PosTerminal {
        status: new_status,
        daily_revenue,
        open_orders,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..terminal
    });

    write_business_audit(
        ctx,
        terminal.organization_id,
        "update_pos_terminal",
        AuditLogParams {
            company_id: terminal.company_id,
            table_name: "pos_terminal",
            record_id: terminal_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "status": status, "daily_revenue": daily_revenue }).to_string(),
            ),
            changed_fields: vec!["status".to_string(), "daily_revenue".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[reducer]
pub fn upsert_warehouse_geo(
    ctx: &ReducerContext,
    organization_id: u64,
    warehouse_id: u64,
    latitude: f64,
    longitude: f64,
    address: Option<String>,
    city: Option<String>,
    country_code: Option<String>,
    manager_name: Option<String>,
) -> Result<(), String> {
    let mut business_audit_changes = Vec::new();
    check_permission(ctx, organization_id, "warehouse_geo", "write")?;

    // FLT-002: validate warehouse exists and belongs to this organization
    let wh = ctx
        .db
        .warehouse()
        .id()
        .find(&warehouse_id)
        .ok_or_else(|| format!("Warehouse {} not found", warehouse_id))?;
    if wh.organization_id != organization_id {
        return Err("Warehouse does not belong to this organization".to_string());
    }

    // Find existing geo record for this warehouse
    let existing = ctx
        .db
        .warehouse_geo()
        .warehouse_geo_by_warehouse()
        .filter(&warehouse_id)
        .next();

    if let Some(geo) = existing {
        if geo.organization_id != organization_id {
            return Err("Warehouse geo does not belong to this organization".to_string());
        }
        ctx.db.warehouse_geo().id().update(WarehouseGeo {
            latitude,
            longitude,
            address,
            city,
            country_code,
            manager_name,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..geo
        });
        business_audit_changes.extend(capture_business_audit(
            ctx,
            organization_id,
            "upsert_warehouse_geo",
            AuditLogParams {
                company_id: None,
                table_name: "warehouse_geo",
                record_id: geo.id,
                action: "UPDATE",
                old_values: None,
                new_values: Some(
                    serde_json::json!({
                        "warehouse_id": warehouse_id,
                        "latitude": latitude,
                        "longitude": longitude
                    })
                    .to_string(),
                ),
                changed_fields: vec!["latitude".to_string(), "longitude".to_string()],
                metadata: None,
            },
        )?);
    } else {
        let row = ctx.db.warehouse_geo().insert(WarehouseGeo {
            id: 0,
            organization_id,
            warehouse_id,
            latitude,
            longitude,
            address,
            city,
            country_code,
            manager_name,
            create_uid: ctx.sender(),
            create_date: ctx.timestamp,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
        });
        business_audit_changes.extend(capture_business_audit(
            ctx,
            organization_id,
            "upsert_warehouse_geo",
            AuditLogParams {
                company_id: None,
                table_name: "warehouse_geo",
                record_id: row.id,
                action: "CREATE",
                old_values: None,
                new_values: Some(serde_json::json!({ "warehouse_id": warehouse_id }).to_string()),
                changed_fields: vec!["warehouse_id".to_string()],
                metadata: None,
            },
        )?);
    }

    let committed_geo = ctx
        .db
        .warehouse_geo()
        .warehouse_geo_by_warehouse()
        .filter(&warehouse_id)
        .next()
        .ok_or("Warehouse geo disappeared before commit recording")?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.upsert_warehouse_geo".to_string(),
            correlation_id: format!("warehouse-geo:{}", warehouse_id),
            changes: merge_business_audit_changes(
                vec![RowChange::upsert_stdb_row(
                    "warehouse_geo",
                    serde_json::json!({"id": committed_geo.id}),
                    &committed_geo,
                )?],
                business_audit_changes,
            )?,
        },
    )?;

    Ok(())
}
