//! An additional data-minimization boundary shared by native capture and
//! history reads. The reader still requires current source and field access.

// Keep review history narrowly focused even for actors who may read richer
// source records. Never include leave notes, payroll, rates or payment details.
pub fn activity_field_allowed(table: &str, field: &str) -> bool {
    match table {
        "hr_leave" | "pos_session" => field == "state",
        "project_timesheet" => field == "validation_status",
        "project_project" => field == "name",
        "project_task" => matches!(
            field,
            "name" | "state" | "is_closed" | "project_id" | "planned_hours"
        ),
        "workflow_version" => field == "status",
        "proposal" => matches!(
            field,
            "status" | "title" | "value" | "currency_id" | "sale_order_id"
        ),
        "mrp_production" => matches!(
            field,
            "state"
                | "product_id"
                | "product_qty"
                | "qty_producing"
                | "qty_produced"
                | "move_raw_count"
        ),
        _ => true,
    }
}

/// A private-only change must not become a visible summary just because
/// its fields were removed. The approval producer explicitly records a
/// decision with no comparable status change.
pub fn activity_summary_allowed(table: &str, operation: &str) -> bool {
    match table {
        "hr_leave" | "pos_session" | "project_timesheet" | "project_project" | "project_task"
        | "workflow_version" | "mrp_production" => false,
        "proposal" => operation == "approve_proposal",
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operational_history_excludes_private_values_and_hidden_only_events() {
        for (table, field, private_field) in [
            ("hr_leave", "state", "number_of_days"),
            ("pos_session", "state", "cash_register_balance_start"),
            ("project_timesheet", "validation_status", "employee_cost"),
            ("project_project", "name", "partner_phone"),
            ("project_task", "state", "description"),
            ("workflow_version", "status", "snapshot_fields"),
            ("mrp_production", "qty_produced", "metadata"),
            ("proposal", "sale_order_id", "client_name"),
        ] {
            assert!(activity_field_allowed(table, field));
            assert!(!activity_field_allowed(table, private_field));
            assert!(!activity_summary_allowed(table, "update"));
        }
        assert!(activity_summary_allowed("proposal", "approve_proposal"));
        assert!(activity_summary_allowed("sale_order", "update_sale_order"));
    }
}
