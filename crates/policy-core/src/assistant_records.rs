//! The caller's live read authority and field masks must narrow these projections.
//! A live projection never grants permission to index the source.

#[derive(Clone, Copy, Debug)]
pub struct AssistantRecord {
    pub entity: &'static str,
    pub resource: &'static str,
    pub fields: &'static [&'static str],
    /// Only an explicit null on a shared version can match multiple companies.
    pub shared_company: bool,
}

pub const PROJECT: AssistantRecord = AssistantRecord {
    entity: "project_project",
    resource: "projects",
    fields: &["id", "organization_id", "company_id", "name", "active"],
    shared_company: false,
};

pub const TIMESHEET: AssistantRecord = AssistantRecord {
    entity: "project_timesheet",
    resource: "timesheets",
    fields: &[
        "id",
        "organization_id",
        "company_id",
        "project_id",
        "date",
        "validation_status",
        "unit_amount",
    ],
    shared_company: false,
};

pub const LEAVE: AssistantRecord = AssistantRecord {
    entity: "hr_leave",
    resource: "leave-requests",
    fields: &[
        "id",
        "organization_id",
        "company_id",
        "state",
        "date_from",
        "date_to",
    ],
    shared_company: false,
};

pub const PROPOSAL: AssistantRecord = AssistantRecord {
    entity: "proposal",
    resource: "proposals",
    fields: &[
        "id",
        "organization_id",
        "company_id",
        "title",
        "status",
        "value",
        "currency_id",
        "sale_order_id",
        "project_id",
    ],
    shared_company: false,
};

pub const WORKFLOW_VERSION: AssistantRecord = AssistantRecord {
    entity: "workflow_version",
    resource: "workflow-versions",
    fields: &[
        "id",
        "organization_id",
        "company_id",
        "workflow_id",
        "version",
        "status",
        "name",
    ],
    shared_company: true,
};

pub const POS_SESSION: AssistantRecord = AssistantRecord {
    entity: "pos_session",
    resource: "pos-sessions",
    // company_id is supplied by the authorized register read.
    fields: &[
        "id",
        "organization_id",
        "company_id",
        "config_id",
        "name",
        "state",
        "start_at",
        "stop_at",
    ],
    shared_company: false,
};

pub const LIVE_RECORDS: &[AssistantRecord] = &[
    PROJECT,
    TIMESHEET,
    LEAVE,
    PROPOSAL,
    WORKFLOW_VERSION,
    POS_SESSION,
];

pub fn by_resource(resource: &str) -> Option<&'static AssistantRecord> {
    LIVE_RECORDS.iter().find(|spec| spec.resource == resource)
}

pub fn by_entity(entity: &str) -> Option<&'static AssistantRecord> {
    LIVE_RECORDS.iter().find(|spec| spec.entity == entity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_projections_have_unique_scoped_identities_and_exclude_private_data() {
        for spec in LIVE_RECORDS {
            assert_eq!(
                by_entity(spec.entity).map(|row| row.resource),
                Some(spec.resource)
            );
            assert_eq!(
                by_resource(spec.resource).map(|row| row.entity),
                Some(spec.entity)
            );
            assert_eq!(spec.shared_company, spec.entity == "workflow_version");
            for key in ["id", "organization_id", "company_id"] {
                assert!(spec.fields.contains(&key));
            }
            for private in [
                "employee_id",
                "user_id",
                "description",
                "notes",
                "employee_cost",
                "sell_rate",
                "amount",
                "cash_register_balance_start",
                "cash_register_balance_end_real",
                "snapshot_fields",
                "trigger",
                "metadata",
                "client_name",
            ] {
                assert!(!spec.fields.contains(&private));
            }
        }
        assert!(!LEAVE.fields.contains(&"name"));
        assert!(!TIMESHEET.fields.contains(&"name"));
    }
}
