//! Dev seed section: `manufacturing_hr_ext`.

use super::state::{SeedRef, SeedState};
use crate::hr::contracts::{hr_contract, HrContract};
use crate::hr::leaves::{hr_leave, hr_leave_type, HrLeave, HrLeaveType};
use crate::hr::payroll::{
    hr_payroll_structure, hr_payslip, hr_salary_rule, HrPayrollStructure, HrPayslip, HrSalaryRule,
};
use crate::manufacturing::bill_of_materials::{mrp_bom, mrp_bom_line, MrpBom, MrpBomLine};
use crate::manufacturing::work_centers::{mrp_workcenter, MrpWorkcenter};
use crate::types::{BomType, ContractState, HrLeaveState, PayslipState};
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_manufacturing_hr_ext(
    ctx: &ReducerContext,
    state: &mut SeedState,
) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let usd_currency_id = state.usd_currency_id;
    let company_id = state.company_id;
    let uom_units = state.uom_units;
    let product_laptop = &state.product_laptop;
    let product_mouse = &state.product_mouse;
    let dept_sales = state.dept_sales;
    let dept_eng = state.dept_eng;
    let emp_alex = state.emp_alex;
    let emp_jordan = state.emp_jordan;
    let emp_casey = state.emp_casey;

    // =========================================================================
    // TIER 7 — MANUFACTURING
    // =========================================================================

    // ── 7.1 Work Centers ──────────────────────────────────────────────────────
    let wc_assembly = ctx.db.mrp_workcenter().insert(MrpWorkcenter {
        id: 0,
        organization_id: org_id,
        name: "Assembly Line A".to_string(),
        active: true,
        code: Some("WC-ASM-01".to_string()),
        company_id,
        working_state: "normal".to_string(),
        oee_target: 85.0,
        time_efficiency: 100.0,
        capacity: 1.0,
        capacity_ids: vec![],
        oee: 0.0,
        performance: 0.0,
        blocked_time: 0.0,
        productive_time: 0.0,
        productivity_ids: vec![],
        order_ids: vec![],
        workorder_count: 0,
        workorder_ready_count: 0,
        workorder_progress_count: 0,
        workorder_pending_count: 0,
        workorder_late_count: 0,
        alternative_workcenter_ids: vec![],
        color: Some(1),
        resource_calendar_id: None,
        tag_ids: vec![],
        default_capacity_parent_id: None,
        default_time_efficiency: 100.0,
        default_oee_target: 85.0,
        sequence: 1,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let wc_qc = ctx.db.mrp_workcenter().insert(MrpWorkcenter {
        id: 0,
        organization_id: org_id,
        name: "QC Station".to_string(),
        active: true,
        code: Some("WC-QC-01".to_string()),
        company_id,
        working_state: "normal".to_string(),
        oee_target: 90.0,
        time_efficiency: 100.0,
        capacity: 1.0,
        capacity_ids: vec![],
        oee: 0.0,
        performance: 0.0,
        blocked_time: 0.0,
        productive_time: 0.0,
        productivity_ids: vec![],
        order_ids: vec![],
        workorder_count: 0,
        workorder_ready_count: 0,
        workorder_progress_count: 0,
        workorder_pending_count: 0,
        workorder_late_count: 0,
        alternative_workcenter_ids: vec![],
        color: Some(4),
        resource_calendar_id: None,
        tag_ids: vec![],
        default_capacity_parent_id: None,
        default_time_efficiency: 100.0,
        default_oee_target: 90.0,
        sequence: 2,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 7.2 Bill of Materials ─────────────────────────────────────────────────
    let bom_laptop = ctx.db.mrp_bom().insert(MrpBom {
        id: 0,
        organization_id: org_id,
        type_: BomType::Manufacture,
        product_id: product_laptop.id,
        product_tmpl_id: product_laptop.id,
        product_qty: 1.0,
        product_uom_id: uom_units.id,
        sequence: 1,
        company_id,
        ready_to_produce: "all_available".to_string(),
        consumption: "warning".to_string(),
        picking_type_id: None,
        location_src_id: None,
        location_dest_id: None,
        warehouse_id: None,
        routing_id: None,
        bom_line_ids: vec![],
        byproduct_ids: vec![],
        operation_ids: vec![],
        message_follower_ids: vec![],
        activity_ids: vec![],
        message_ids: vec![],
        estimated_cost: 0.0,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // BOM Lines - Note: using mouse as placeholder for components (screen, motherboard, keyboard)
    let bom_line1 = ctx.db.mrp_bom_line().insert(MrpBomLine {
        id: 0,
        organization_id: org_id,
        bom_id: bom_laptop.id,
        product_id: product_mouse.id, // Using mouse as placeholder for "Screen"
        product_tmpl_id: product_mouse.id,
        product_qty: 1.0,
        product_uom_id: uom_units.id,
        sequence: 1,
        manual_consumption: false,
        operation_id: None,
        bom_product_template_attribute_value_ids: vec![],
        parent_product_tmpl_id: None,
        possible_bom_product_template_attribute_value_ids: vec![],
        child_bom_id: None,
        child_line_ids: vec![],
        attachments_count: 0,
        company_id,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"component\":\"Screen\"}".to_string()),
    });

    let bom_line2 = ctx.db.mrp_bom_line().insert(MrpBomLine {
        id: 0,
        organization_id: org_id,
        bom_id: bom_laptop.id,
        product_id: product_mouse.id, // Using mouse as placeholder for "Motherboard"
        product_tmpl_id: product_mouse.id,
        product_qty: 1.0,
        product_uom_id: uom_units.id,
        sequence: 2,
        manual_consumption: false,
        operation_id: None,
        bom_product_template_attribute_value_ids: vec![],
        parent_product_tmpl_id: None,
        possible_bom_product_template_attribute_value_ids: vec![],
        child_bom_id: None,
        child_line_ids: vec![],
        attachments_count: 0,
        company_id,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"component\":\"Motherboard\"}".to_string()),
    });

    let bom_line3 = ctx.db.mrp_bom_line().insert(MrpBomLine {
        id: 0,
        organization_id: org_id,
        bom_id: bom_laptop.id,
        product_id: product_mouse.id, // Using mouse as placeholder for "Keyboard"
        product_tmpl_id: product_mouse.id,
        product_qty: 1.0,
        product_uom_id: uom_units.id,
        sequence: 3,
        manual_consumption: false,
        operation_id: None,
        bom_product_template_attribute_value_ids: vec![],
        parent_product_tmpl_id: None,
        possible_bom_product_template_attribute_value_ids: vec![],
        child_bom_id: None,
        child_line_ids: vec![],
        attachments_count: 0,
        company_id,
        create_uid: seeder,
        create_date: ctx.timestamp,
        write_uid: seeder,
        write_date: ctx.timestamp,
        metadata: Some("{\"component\":\"Keyboard\"}".to_string()),
    });

    // Update BOM with line IDs
    ctx.db.mrp_bom().id().update(MrpBom {
        bom_line_ids: vec![bom_line1.id, bom_line2.id, bom_line3.id],
        estimated_cost: 75.0, // 3 × $25 (mouse cost)
        write_uid: seeder,
        write_date: ctx.timestamp,
        ..bom_laptop
    });

    // =========================================================================
    // TIER 8 — HR EXTENSIONS (Leaves, Contracts, Payroll)
    // =========================================================================

    // ── 8.1 Leave Types ───────────────────────────────────────────────────────
    let leave_type_annual = ctx.db.hr_leave_type().insert(HrLeaveType {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Annual Leave".to_string(),
        code: Some("AL".to_string()),
        color: Some(4),
        allocation_type: "fixed".to_string(),
        validity_start: Some(ctx.timestamp),
        validity_stop: None,
        max_leaves: 20.0,
        is_active: true,
        created_at: ctx.timestamp,
    });

    let leave_type_sick = ctx.db.hr_leave_type().insert(HrLeaveType {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Sick Leave".to_string(),
        code: Some("SL".to_string()),
        color: Some(1),
        allocation_type: "fixed".to_string(),
        validity_start: Some(ctx.timestamp),
        validity_stop: None,
        max_leaves: 10.0,
        is_active: true,
        created_at: ctx.timestamp,
    });

    let _ = ctx.db.hr_leave_type().insert(HrLeaveType {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Unpaid Leave".to_string(),
        code: Some("UL".to_string()),
        color: Some(9),
        allocation_type: "no".to_string(),
        validity_start: None,
        validity_stop: None,
        max_leaves: 0.0,
        is_active: true,
        created_at: ctx.timestamp,
    });

    // ── 8.2 Leave Requests ────────────────────────────────────────────────────
    ctx.db.hr_leave().insert(HrLeave {
        id: 0,
        organization_id: org_id,
        company_id,
        employee_id: emp_alex.id,
        leave_type_id: leave_type_annual.id,
        name: Some("Summer vacation".to_string()),
        state: HrLeaveState::Validated,
        date_from: ctx.timestamp,
        date_to: ctx.timestamp,
        number_of_days: 5.0,
        notes: Some("Approved annual leave".to_string()),
        manager_id: None,
        first_approver_id: Some(seeder),
        second_approver_id: None,
        created_at: ctx.timestamp,
        deleted_at: None,
    });

    ctx.db.hr_leave().insert(HrLeave {
        id: 0,
        organization_id: org_id,
        company_id,
        employee_id: emp_jordan.id,
        leave_type_id: leave_type_sick.id,
        name: Some("Sick day".to_string()),
        state: HrLeaveState::Draft,
        date_from: ctx.timestamp,
        date_to: ctx.timestamp,
        number_of_days: 1.0,
        notes: Some("Pending approval".to_string()),
        manager_id: None,
        first_approver_id: None,
        second_approver_id: None,
        created_at: ctx.timestamp,
        deleted_at: None,
    });

    // ── 8.3 Contracts ─────────────────────────────────────────────────────────
    ctx.db.hr_contract().insert(HrContract {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Alex Rivera - Employment Contract".to_string(),
        employee_id: emp_alex.id,
        job_id: None,
        department_id: Some(dept_sales.id),
        date_start: ctx.timestamp,
        date_end: None,
        wage: 8_000.0,
        currency_id: usd_currency_id,
        state: ContractState::Open,
        notes: Some("Full-time sales manager contract".to_string()),
        created_at: ctx.timestamp,
    });

    ctx.db.hr_contract().insert(HrContract {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Jordan Kim - Employment Contract".to_string(),
        employee_id: emp_jordan.id,
        job_id: None,
        department_id: Some(dept_eng.id),
        date_start: ctx.timestamp,
        date_end: None,
        wage: 9_500.0,
        currency_id: usd_currency_id,
        state: ContractState::Open,
        notes: Some("Senior engineer contract".to_string()),
        created_at: ctx.timestamp,
    });

    ctx.db.hr_contract().insert(HrContract {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Casey Morgan - Contract".to_string(),
        employee_id: emp_casey.id,
        job_id: None,
        department_id: Some(dept_eng.id),
        date_start: ctx.timestamp,
        date_end: Some(ctx.timestamp), // Contract has end date
        wage: 6_000.0,
        currency_id: usd_currency_id,
        state: ContractState::Open,
        notes: Some("Contractor agreement".to_string()),
        created_at: ctx.timestamp,
    });

    // ── 8.4 Payroll Structure ────────────────────────────────────────────────
    let payroll_structure = ctx.db.hr_payroll_structure().insert(HrPayrollStructure {
        id: 0,
        organization_id: org_id,
        name: "Monthly Staff".to_string(),
        type_: "employee".to_string(),
        is_active: true,
        created_at: ctx.timestamp,
    });

    // ── 8.5 Salary Rules ──────────────────────────────────────────────────────
    ctx.db.hr_salary_rule().insert(HrSalaryRule {
        id: 0,
        organization_id: org_id,
        name: "Basic Salary".to_string(),
        code: "BASIC".to_string(),
        structure_id: payroll_structure.id,
        category: "BASIC".to_string(),
        condition_type: "none".to_string(),
        amount_type: "fix".to_string(),
        amount_fix: 8_000.0,
        amount_percentage: 0.0,
        sequence: 1,
        is_active: true,
    });

    ctx.db.hr_salary_rule().insert(HrSalaryRule {
        id: 0,
        organization_id: org_id,
        name: "Income Tax".to_string(),
        code: "TAX".to_string(),
        structure_id: payroll_structure.id,
        category: "DED".to_string(),
        condition_type: "none".to_string(),
        amount_type: "percentage".to_string(),
        amount_fix: 0.0,
        amount_percentage: 15.0,
        sequence: 10,
        is_active: true,
    });

    ctx.db.hr_salary_rule().insert(HrSalaryRule {
        id: 0,
        organization_id: org_id,
        name: "Net Salary".to_string(),
        code: "NET".to_string(),
        structure_id: payroll_structure.id,
        category: "NET".to_string(),
        condition_type: "none".to_string(),
        amount_type: "code".to_string(),
        amount_fix: 0.0,
        amount_percentage: 0.0,
        sequence: 100,
        is_active: true,
    });

    // ── 8.6 Payslips ──────────────────────────────────────────────────────────
    ctx.db.hr_payslip().insert(HrPayslip {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Payslip - Alex Rivera - March 2026".to_string(),
        number: Some("PAY-001".to_string()),
        employee_id: emp_alex.id,
        contract_id: None,
        struct_id: payroll_structure.id,
        date_from: ctx.timestamp,
        date_to: ctx.timestamp,
        basic_wage: 8_000.0,
        gross_wage: 8_000.0,
        net_wage: 6_800.0, // 15% tax deducted
        state: PayslipState::Verify,
        calculation_source: Some("manual".to_string()),
        calculation_metadata: None,
        account_move_id: None,
        export_intent_id: None,
        notes: Some("Approved for export (seed demo)".to_string()),
        created_at: ctx.timestamp,
    });

    ctx.db.hr_payslip().insert(HrPayslip {
        id: 0,
        organization_id: org_id,
        company_id,
        name: "Payslip - Jordan Kim - March 2026".to_string(),
        number: Some("PAY-002".to_string()),
        employee_id: emp_jordan.id,
        contract_id: None,
        struct_id: payroll_structure.id,
        date_from: ctx.timestamp,
        date_to: ctx.timestamp,
        basic_wage: 9_500.0,
        gross_wage: 9_500.0,
        net_wage: 8_075.0, // 15% tax deducted
        state: PayslipState::Verify,
        calculation_source: Some("manual".to_string()),
        calculation_metadata: None,
        account_move_id: None,
        export_intent_id: None,
        notes: Some("Approved for export (seed demo)".to_string()),
        created_at: ctx.timestamp,
    });

    state.wc_assembly = SeedRef { id: wc_assembly.id };
    state.wc_qc = SeedRef { id: wc_qc.id };
    state.bom_laptop = SeedRef { id: bom_laptop.id };

    Ok(())
}
