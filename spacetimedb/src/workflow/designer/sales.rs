//! The sales reducer supplies the authoritative warehouse selection. A
//! shortfall follow-up can coexist with a regular confirmation workflow.

use super::events::{dispatch, RecordEvent};
use spacetimedb::ReducerContext;

pub(crate) fn on_sale_confirmed(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    order_id: u64,
    primary_shortfall: bool,
) -> Result<(), String> {
    dispatch(
        ctx,
        organization_id,
        company_id,
        order_id,
        RecordEvent::SaleConfirmed { primary_shortfall },
    )
}
