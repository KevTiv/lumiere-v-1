//! Focused acceptance checks compiling the actual production `reviewed_plans`
//! orchestrator and route modules directly.
#![allow(dead_code)]

extern crate self as stdb_client;

use serde_json::Value;

#[derive(Clone)]
pub struct StdbClient;

#[derive(Clone, Debug)]
pub struct ReducerCall {
    pub name: String,
    pub args: Value,
}

impl ReducerCall {
    pub fn from_name(name: &str, args: Value) -> Self {
        Self {
            name: name.to_string(),
            args,
        }
    }
}

impl StdbClient {
    pub async fn query_sql(&self, _query: &str) -> anyhow::Result<Vec<Value>> {
        anyhow::bail!("live database transport is unavailable in focused checks")
    }

    pub async fn call_reducer(&self, _call: ReducerCall) -> anyhow::Result<()> {
        anyhow::bail!("live database transport is unavailable in focused checks")
    }
}

pub mod ai_spend {
    use anyhow::{bail, Result};

    pub const REQUEST_KEY_MAX_LEN: usize = 160;

    pub fn validate_request_key(key: &str) -> Result<()> {
        if key.is_empty() || key.len() > REQUEST_KEY_MAX_LEN {
            bail!("request key must be 1..={REQUEST_KEY_MAX_LEN} bytes");
        }
        if !key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b':' || b == b'_')
        {
            bail!("request key contains unsupported characters");
        }
        Ok(())
    }
}

pub mod error {
    #[derive(Debug, thiserror::Error)]
    pub enum AppError {
        #[error("Not found: {0}")]
        NotFound(String),
        #[error("Bad request: {0}")]
        BadRequest(String),
        #[error("Forbidden: {0}")]
        Forbidden(String),
        #[error("Budget exceeded: {0}")]
        BudgetExceeded(String),
        #[error("Internal error: {0}")]
        Internal(String),
        #[error("Unavailable: {0}")]
        Unavailable(String),
    }

    impl From<lumiere_auth_context::ActorContextError> for AppError {
        fn from(error: lumiere_auth_context::ActorContextError) -> Self {
            Self::Forbidden(error.to_string())
        }
    }

    pub type AppResult<T> = Result<T, AppError>;
}

pub mod state {
    use std::sync::Arc;

    #[derive(Clone)]
    pub struct AppState {
        pub stdb: Arc<crate::StdbClient>,
        pub spend_read_stdb: Option<Arc<crate::StdbClient>>,
    }
}

#[path = "../../../src/orchestrator/reviewed_plans/mod.rs"]
pub mod reviewed_plans_impl;

#[path = "../../../src/routes/reviewed_plans.rs"]
pub mod reviewed_plans_route_impl;

pub mod orchestrator {
    pub use crate::reviewed_plans_impl as reviewed_plans;
}

pub mod routes {
    pub mod run_lifecycle {
        pub const LIFECYCLE_CAPABILITY: &str = "ai.run.lifecycle";
    }

    pub mod evidence {
        use crate::{error::AppResult, state::AppState};

        pub async fn require_scoped_capability_grant(
            _state: &AppState,
            _identity: &str,
            _token: &str,
            _org_id: u64,
            _company_id: u64,
            _capability: &str,
        ) -> AppResult<()> {
            Ok(())
        }
    }

    pub use crate::reviewed_plans_route_impl as reviewed_plans;
}
