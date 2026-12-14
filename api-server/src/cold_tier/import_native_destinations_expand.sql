-- Retain all original request bindings and permit exact submitted-row receipts.
ALTER TABLE lumiere_platform.import_task_native_request
    DROP CONSTRAINT import_task_native_request_entity_check,
    ADD CONSTRAINT import_task_native_request_entity_check CHECK (entity IN (
        'product', 'contact', 'stock_location',
        'mrp_workcenter', 'mrp_bom', 'mrp_production',
        'project_project', 'project_task', 'project_timesheet',
        'hr_contract', 'hr_leave', 'hr_payslip'
    ));
