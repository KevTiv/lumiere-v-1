use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::inventory::stock::{
    create_stock_move_internal, done_stock_move, ensure_lot_for_product, ensure_serial_usable,
    move_stock_quant, stock_move, stock_quant, CreateStockMoveParams, DoneStockMoveParams,
    MoveStockQuantParams, StockMove, StockQuant,
};
use crate::inventory::tracking::{stock_production_serial, StockProductionSerial};
use crate::manufacturing::bill_of_materials::mrp_bom_line;
use crate::manufacturing::effects::ManufacturingEffectSnapshot;
use crate::manufacturing::relations::{
    require_bom_in_company, require_location_for_manufacturing, require_product_for_manufacturing,
    validate_positive_qty,
};
use crate::types::MoState;
use serde_json;
use spacetimedb::{reducer, ReducerContext, Table};

use super::helpers::{
    finished_move_params, require_mo_in_company, validate_manufacturing_output_lot,
};
use super::tables::MrpProduction;

/// Scrap a bounded quantity of finished, untracked output from a completed MO.
/// The stock move is the durable MO-owned effect; quant relocation changes stock.
#[reducer]
pub fn scrap_finished_manufacturing_output(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    scrap_location_id: u64,
    quantity: f64,
    request_id: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if mo.state != MoState::Done {
        return Err(
            "Manufacturing order must be Done before scrapping finished output".to_string(),
        );
    }
    if mo.product_tracking != "none" {
        return Err(
            "Tracked finished output requires a separate lot/serial scrap path".to_string(),
        );
    }
    validate_positive_qty(quantity, "scrap quantity")?;
    let request_id = request_id.trim();
    if request_id.is_empty() {
        return Err("Scrap request id is required".to_string());
    }
    let scrap_location =
        require_location_for_manufacturing(ctx, organization_id, scrap_location_id, "Scrap")?;
    if !scrap_location.scrap_location
        || scrap_location.company_id.is_some_and(|id| id != company_id)
        || scrap_location_id == mo.location_dest_id
    {
        return Err(
            "Destination must be a different, company-compatible scrap location".to_string(),
        );
    }

    let primary_finished_ids: Vec<_> = mo
        .move_finished_ids
        .iter()
        .filter_map(|id| {
            ctx.db
                .stock_move()
                .id()
                .find(id)
                .filter(|mv| mv.product_id == mo.product_id && !mv.scrapped)
                .map(|_| *id)
        })
        .collect();
    let finished_id = match primary_finished_ids.as_slice() {
        [id] => *id,
        _ => {
            return Err(
                "Manufacturing order must own exactly one primary finished move".to_string(),
            )
        }
    };
    let finished = ctx
        .db
        .stock_move()
        .id()
        .find(&finished_id)
        .ok_or("Finished move missing")?;
    if finished.organization_id != organization_id
        || finished.company_id != company_id
        || finished.production_id != Some(mo_id)
        || finished.scrapped
        || !finished.is_done
        || finished.state != "done"
        || finished.product_id != mo.product_id
        || finished.location_dest_id != mo.location_dest_id
        || (finished.quantity_done - mo.qty_produced).abs() > 1e-9
    {
        return Err("Finished move does not match manufacturing output".to_string());
    }

    let reference = format!("MO/{mo_id}/SCRAP/{request_id}");
    let scrap_moves: Vec<_> = ctx
        .db
        .stock_move()
        .iter()
        .filter(|mv| {
            mv.organization_id == organization_id
                && mv.company_id == company_id
                && mv.production_id == Some(mo_id)
                && mv.scrapped
        })
        .collect();
    if scrap_moves
        .iter()
        .any(|mv| mv.reference.as_deref() == Some(reference.as_str()))
    {
        return Err("Scrap request has already been recorded".to_string());
    }
    if scrap_moves.iter().any(|mv| {
        !mv.is_done
            || mv.state != "done"
            || mv.product_id != mo.product_id
            || mv.location_id != mo.location_dest_id
            || !mv.quantity_done.is_finite()
            || mv.quantity_done <= 0.0
    }) {
        return Err("Manufacturing scrap effects are inconsistent".to_string());
    }
    let already_scrapped: f64 = scrap_moves.iter().map(|mv| mv.quantity_done).sum();
    if quantity > mo.qty_produced - already_scrapped + 1e-9 {
        return Err("Scrap quantity exceeds unscrapped manufacturing output".to_string());
    }

    let mut source_quants = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&mo.product_id)
        .filter(|q| {
            q.organization_id == organization_id
                && q.company_id == company_id
                && q.location_id == mo.location_dest_id
                && q.product_variant_id.is_none()
                && q.lot_id.is_none()
                && q.package_id.is_none()
                && q.owner_id.is_none()
        });
    let source = source_quants
        .next()
        .ok_or("Finished output quant not found")?;
    if source_quants.next().is_some() {
        return Err("Finished output quant identity is ambiguous".to_string());
    }
    if source.available_quantity + 1e-9 < quantity {
        return Err("Not enough available finished output to scrap".to_string());
    }

    let effects = ManufacturingEffectSnapshot::capture_with_stock_scope(
        ctx,
        &mo,
        &[mo.product_id],
        &[mo.location_dest_id, scrap_location_id],
    )?;
    let created = create_stock_move_internal(
        ctx,
        organization_id,
        CreateStockMoveParams {
            name: format!("MO {mo_id} finished output scrap"),
            product_uom_qty: quantity,
            location_id: mo.location_dest_id,
            location_dest_id: scrap_location_id,
            reference: Some(reference),
            scrapped: true,
            ..finished_move_params(ctx, &mo, quantity)
        },
    )?;
    ctx.db.stock_move().id().update(StockMove {
        state: "assigned".to_string(),
        is_assigned: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..created.clone()
    });
    done_stock_move(
        ctx,
        organization_id,
        created.id,
        DoneStockMoveParams {
            company_id: Some(company_id),
            quantity_done: quantity,
        },
    )?;
    move_stock_quant(
        ctx,
        organization_id,
        source.id,
        MoveStockQuantParams {
            company_id: Some(company_id),
            dest_location_id: scrap_location_id,
            quantity,
        },
    )?;
    let completed = ctx
        .db
        .stock_move()
        .id()
        .find(&created.id)
        .ok_or("Scrap move disappeared")?;
    ctx.db.stock_move().id().update(StockMove {
        state: "done".to_string(),
        is_done: true,
        is_assigned: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..completed
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "mrp_production",
            record_id: mo_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({"scrap_move_id": created.id, "quantity": quantity}).to_string(),
            ),
            changed_fields: vec!["scrap_move".to_string()],
            metadata: None,
        },
    );
    effects.record(ctx, "erp.scrap_finished_manufacturing_output")?;
    Ok(())
}

/// Scrap an exact MO-owned tracked output, including a BOM byproduct. The
/// original output move bounds cumulative waste; lot and serial identity are
/// inherited from that move, never selected from unrelated stock.
#[reducer]
pub fn scrap_tracked_manufacturing_output(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    output_move_id: u64,
    scrap_location_id: u64,
    quantity: f64,
    request_id: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if mo.state != MoState::Done || !mo.move_finished_ids.contains(&output_move_id) {
        return Err(
            "Tracked scrap requires an exact output move owned by a completed MO".to_string(),
        );
    }
    validate_positive_qty(quantity, "scrap quantity")?;
    let output = ctx
        .db
        .stock_move()
        .id()
        .find(&output_move_id)
        .ok_or("Output move not found")?;
    let product =
        require_product_for_manufacturing(ctx, organization_id, output.product_id, "Scrap output")?;
    if output.organization_id != organization_id
        || output.company_id != company_id
        || output.production_id != Some(mo_id)
        || output.scrapped
        || !output.is_done
        || output.state != "done"
        || output.location_dest_id != mo.location_dest_id
        || output.product_variant_id.is_some()
        || output.package_id.is_some()
        || output.owner_id.is_some()
        || !output.quantity_done.is_finite()
        || output.quantity_done <= 0.0
        || product.tracking == "none"
    {
        return Err("Output move does not match tracked manufacturing stock".to_string());
    }
    match product.tracking.as_str() {
        "lot" if output.serial_id.is_none() => {
            validate_manufacturing_output_lot(
                ctx,
                organization_id,
                company_id,
                product.id,
                output.lot_id.ok_or("Output move has no lot identity")?,
            )?;
        }
        "serial" => {
            let serial = ctx
                .db
                .stock_production_serial()
                .id()
                .find(
                    &output
                        .serial_id
                        .ok_or("Output move has no serial identity")?,
                )
                .ok_or("Output serial not found")?;
            ensure_serial_usable(ctx, organization_id, company_id, product.id, &serial)?;
            if (quantity - 1.0).abs() > 1e-9
                || (output.quantity_done - 1.0).abs() > 1e-9
                || serial.lot_id != output.lot_id
                || serial.location_id != Some(mo.location_dest_id)
                || serial.state != "free"
                || serial.is_scrap
                || serial.product_variant_id.is_some()
                || serial.package_id.is_some()
                || serial.owner_id.is_some()
            {
                return Err("Serial scrap requires one available exact output serial at the output location".to_string());
            }
            if let Some(lot_id) = output.lot_id {
                validate_manufacturing_output_lot(
                    ctx,
                    organization_id,
                    company_id,
                    product.id,
                    lot_id,
                )?;
            }
        }
        _ => return Err("Output tracking identity is inconsistent".to_string()),
    }
    let reference = scrap_reference(ctx, &mo, &request_id)?;
    require_scrap_destination(ctx, &mo, scrap_location_id, mo.location_dest_id)?;
    let effects: Vec<_> = ctx
        .db
        .stock_move()
        .iter()
        .filter(|mv| {
            mv.organization_id == organization_id
                && mv.company_id == company_id
                && mv.production_id == Some(mo_id)
                && mv.scrapped
                && mv.product_id == output.product_id
                && mv.lot_id == output.lot_id
                && mv.serial_id == output.serial_id
                && mv.raw_material_production_id.is_none()
        })
        .collect();
    let mut already_scrapped = 0.0;
    for effect in effects {
        let source_output = effect
            .metadata
            .as_deref()
            .and_then(|data| serde_json::from_str::<serde_json::Value>(data).ok())
            .and_then(|data| {
                data.get("source_output_move_id")
                    .and_then(|value| value.as_u64())
            });
        if source_output != Some(output_move_id)
            || !effect.is_done
            || effect.state != "done"
            || effect.location_id != mo.location_dest_id
            || !effect.quantity_done.is_finite()
            || effect.quantity_done <= 0.0
        {
            return Err("Tracked manufacturing scrap effects are inconsistent".to_string());
        }
        already_scrapped += effect.quantity_done;
    }
    if quantity > output.quantity_done - already_scrapped + 1e-9 {
        return Err("Scrap quantity exceeds this output move's remaining stock".to_string());
    }
    let source = require_exact_scrap_quant(
        ctx,
        &mo,
        output.product_id,
        output.lot_id,
        mo.location_dest_id,
        quantity,
    )?;
    let effects = ManufacturingEffectSnapshot::capture_with_stock_scope(
        ctx,
        &mo,
        &[source.product_id],
        &[source.location_id, scrap_location_id],
    )?;
    let move_id = post_manufacturing_scrap(ctx, &mo, &source, scrap_location_id, quantity,
        CreateStockMoveParams {
            name: format!("MO {mo_id} tracked output scrap"),
            product_id: output.product_id, product_tmpl_id: output.product_tmpl_id,
            product_uom: output.product_uom, product_uom_qty: quantity,
            lot_id: output.lot_id, serial_id: output.serial_id, has_tracking: true,
            price_unit: output.price_unit, reference: Some(reference),
            location_id: mo.location_dest_id, location_dest_id: scrap_location_id, scrapped: true,
            metadata: Some(serde_json::json!({"source_output_move_id": output_move_id, "source_quant_id": source.id}).to_string()),
            ..finished_move_params(ctx, &mo, quantity)
        })?;
    if let Some(serial_id) = output.serial_id {
        let serial = ctx
            .db
            .stock_production_serial()
            .id()
            .find(&serial_id)
            .ok_or("Scrap serial disappeared")?;
        ctx.db
            .stock_production_serial()
            .id()
            .update(StockProductionSerial {
                location_id: Some(scrap_location_id),
                state: "scrapped".to_string(),
                is_scrap: true,
                write_date: ctx.timestamp,
                ..serial
            });
    }
    audit_manufacturing_scrap(ctx, &mo, move_id, quantity);
    effects.record(ctx, "erp.scrap_tracked_manufacturing_output")?;
    Ok(())
}

fn scrap_reference(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    request_id: &str,
) -> Result<String, String> {
    let request_id = request_id.trim();
    if request_id.is_empty() {
        return Err("Scrap request id is required".to_string());
    }
    let reference = format!("MO/{}/SCRAP/{request_id}", mo.id);
    if ctx.db.stock_move().iter().any(|mv| {
        mv.organization_id == mo.organization_id
            && mv.company_id == mo.company_id
            && mv.production_id == Some(mo.id)
            && mv.reference.as_deref() == Some(reference.as_str())
    }) {
        return Err("Scrap request has already been recorded".to_string());
    }
    Ok(reference)
}

/// Record additional material wastage while manufacturing is in progress.
/// This relocates still-available, unconsumed BOM stock. It does not reduce the
/// BOM consumption requirement, credit production, or invent unposted WIP.
#[reducer]
pub fn scrap_manufacturing_material(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    mo_id: u64,
    source_quant_id: u64,
    scrap_location_id: u64,
    quantity: f64,
    request_id: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "mrp_production", "write")?;
    let mo = require_mo_in_company(ctx, organization_id, company_id, mo_id)?;
    if mo.state != MoState::Progress || !mo.move_raw_ids.is_empty() {
        return Err(
            "Material scrap requires an in-progress MO before material consumption".to_string(),
        );
    }
    validate_positive_qty(quantity, "material scrap quantity")?;
    let bom = require_bom_in_company(
        ctx,
        organization_id,
        company_id,
        mo.bom_id.ok_or("Material scrap requires a BOM")?,
        "Material scrap",
    )?;
    let lines: Vec<_> = ctx
        .db
        .mrp_bom_line()
        .mrp_bom_line_by_bom()
        .filter(&bom.id)
        .collect();
    let mut actual_ids: Vec<_> = lines.iter().map(|line| line.id).collect();
    actual_ids.sort_unstable();
    let mut owned_ids = bom.bom_line_ids.clone();
    owned_ids.sort_unstable();
    if actual_ids != owned_ids
        || lines
            .iter()
            .any(|line| line.organization_id != organization_id || line.company_id != company_id)
    {
        return Err("Manufacturing BOM material ownership is inconsistent".to_string());
    }
    let source = ctx
        .db
        .stock_quant()
        .id()
        .find(&source_quant_id)
        .ok_or("Material scrap source quant not found")?;
    if source.organization_id != organization_id
        || source.company_id != company_id
        || source.location_id != mo.location_src_id
        || source.product_variant_id.is_some()
        || source.package_id.is_some()
        || source.owner_id.is_some()
        || !lines
            .iter()
            .any(|line| line.product_id == source.product_id)
    {
        return Err(
            "Material scrap source must be exact available BOM stock at the MO source".to_string(),
        );
    }
    let product = require_product_for_manufacturing(
        ctx,
        organization_id,
        source.product_id,
        "Scrap material",
    )?;
    if product.tracking == "serial" {
        return Err(
            "Serial material scrap requires a separate explicit serial-consumption contract"
                .to_string(),
        );
    }
    if product.tracking == "lot" || source.lot_id.is_some() {
        ensure_lot_for_product(
            ctx,
            organization_id,
            company_id,
            product.id,
            source
                .lot_id
                .ok_or("Material scrap requires the exact source lot")?,
        )?;
    }
    let exact_source = require_exact_scrap_quant(
        ctx,
        &mo,
        product.id,
        source.lot_id,
        mo.location_src_id,
        quantity,
    )?;
    if exact_source.id != source_quant_id {
        return Err("Material scrap quant does not match requested identity".to_string());
    }
    let reference = scrap_reference(ctx, &mo, &request_id)?;
    require_scrap_destination(ctx, &mo, scrap_location_id, mo.location_src_id)?;
    let effects = ManufacturingEffectSnapshot::capture_with_stock_scope(
        ctx,
        &mo,
        &[source.product_id],
        &[source.location_id, scrap_location_id],
    )?;
    let move_id = post_manufacturing_scrap(ctx, &mo, &source, scrap_location_id, quantity,
        CreateStockMoveParams {
            name: format!("MO {mo_id} material wastage"), product_id: product.id,
            product_tmpl_id: product.id, product_uom: product.uom_id,
            product_uom_qty: quantity, location_id: mo.location_src_id,
            location_dest_id: scrap_location_id, reference: Some(reference),
            lot_id: source.lot_id, serial_id: None, has_tracking: product.tracking != "none",
            scrapped: true, raw_material_production_id: Some(mo_id), price_unit: source.cost,
            metadata: Some(serde_json::json!({"source_quant_id": source.id, "bom_id": bom.id, "wastage_kind": "additional_unconsumed_material"}).to_string()),
            ..finished_move_params(ctx, &mo, quantity)
        })?;
    audit_manufacturing_scrap(ctx, &mo, move_id, quantity);
    effects.record(ctx, "erp.scrap_manufacturing_material")?;
    Ok(())
}

fn require_scrap_destination(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    location_id: u64,
    source_location_id: u64,
) -> Result<(), String> {
    let location =
        require_location_for_manufacturing(ctx, mo.organization_id, location_id, "Scrap")?;
    if !location.scrap_location
        || location.company_id.is_some_and(|id| id != mo.company_id)
        || location_id == source_location_id
    {
        return Err(
            "Destination must be a different, company-compatible scrap location".to_string(),
        );
    }
    Ok(())
}

fn require_exact_scrap_quant(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    product_id: u64,
    lot_id: Option<u64>,
    location_id: u64,
    quantity: f64,
) -> Result<StockQuant, String> {
    let mut matches = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == mo.organization_id
                && q.company_id == mo.company_id
                && q.location_id == location_id
                && q.lot_id == lot_id
                && q.product_variant_id.is_none()
                && q.package_id.is_none()
                && q.owner_id.is_none()
        });
    let source = matches.next().ok_or("Scrap source quant not found")?;
    if matches.next().is_some()
        || !source.available_quantity.is_finite()
        || source.available_quantity + 1e-9 < quantity
    {
        return Err("Scrap stock identity is ambiguous or insufficient".to_string());
    }
    Ok(source)
}

fn post_manufacturing_scrap(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    source: &StockQuant,
    scrap_location_id: u64,
    quantity: f64,
    params: CreateStockMoveParams,
) -> Result<u64, String> {
    let created = create_stock_move_internal(ctx, mo.organization_id, params)?;
    ctx.db.stock_move().id().update(StockMove {
        state: "assigned".to_string(),
        is_assigned: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..created.clone()
    });
    done_stock_move(
        ctx,
        mo.organization_id,
        created.id,
        DoneStockMoveParams {
            company_id: Some(mo.company_id),
            quantity_done: quantity,
        },
    )?;
    move_stock_quant(
        ctx,
        mo.organization_id,
        source.id,
        MoveStockQuantParams {
            company_id: Some(mo.company_id),
            dest_location_id: scrap_location_id,
            quantity,
        },
    )?;
    let completed = ctx
        .db
        .stock_move()
        .id()
        .find(&created.id)
        .ok_or("Scrap move disappeared")?;
    ctx.db.stock_move().id().update(StockMove {
        state: "done".to_string(),
        is_done: true,
        is_assigned: false,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..completed
    });
    Ok(created.id)
}

fn audit_manufacturing_scrap(
    ctx: &ReducerContext,
    mo: &MrpProduction,
    move_id: u64,
    quantity: f64,
) {
    write_audit_log_v2(
        ctx,
        mo.organization_id,
        AuditLogParams {
            company_id: Some(mo.company_id),
            table_name: "mrp_production",
            record_id: mo.id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({"scrap_move_id": move_id, "quantity": quantity}).to_string(),
            ),
            changed_fields: vec!["scrap_move".to_string()],
            metadata: None,
        },
    );
}
