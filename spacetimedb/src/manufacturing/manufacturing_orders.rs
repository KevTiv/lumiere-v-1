//! Manufacturing Orders Module — Production orders and work orders
//!
//! # Tables
//! | Table | Description |
//! |-------|-------------|
//! | **MrpProduction** | Manufacturing orders |
//! | **MrpWorkorder** | Work order operations |

mod consumption;
mod helpers;
mod orders;
mod params;
mod scrap;
mod tables;
mod workorders;

pub use consumption::*;
pub use orders::*;
pub use params::*;
pub use scrap::*;
pub use tables::*;
pub use workorders::*;

pub(crate) use workorders::{
    require_workorder_execution_scope, sync_workcenter_workorder_projection,
};
