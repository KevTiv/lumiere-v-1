//! Governed typed-program execution.
//!
//! This is the convergence runtime for GP-09 through GP-13: the graph owns
//! control flow, providers answer narrow typed questions, capabilities always
//! route through the shared governed execution service, and reasoning can only
//! return proposals that are re-admitted by the runtime.

mod answer_nodes;
mod capability_nodes;
mod executor;
mod persistence;
mod services;
mod support;
mod symbolic;
mod types;

#[cfg(test)]
#[path = "governed_program_tests.rs"]
mod tests;

pub(super) use executor::GovernedProgramExecutor;
use persistence::hash_json;
pub(crate) use persistence::{ProgramCheckpointStore, StdbProgramCheckpointStore};
pub(crate) use services::{
    run_generation_only_program, IntelligenceEventRecorder, StdbIntelligenceEventRecorder,
};
pub(super) use services::{BuiltinComputeService, ComputeService, NoopIntelligenceEventRecorder};
pub(crate) use symbolic::symbolic_expense_route;
pub(super) use types::{
    graph_hash, graph_requests_generated_capabilities, GovernedProgramCheckpoint,
};
pub(crate) use types::{
    GovernedProgramContext, GovernedProgramOutcome, GovernedProgramStop, GovernedProgramTraceStep,
};
