use std::sync::Arc;

use crate::config::Config;
use crate::organization_placement::ConfiguredPlacementResolver;
use crate::worker_provisioning::WorkerProvisioningRuntime;
use stdb_client::StdbClient;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub stdb: StdbClient,
    pub http: reqwest::Client,
    pub workos_auth_gate: Arc<tokio::sync::Semaphore>,
    pub workos_jwks:
        Arc<tokio::sync::RwLock<Option<(std::time::Instant, jsonwebtoken::jwk::JwkSet)>>>,
    pub organization_placements: ConfiguredPlacementResolver,
    pub worker_provisioning: Arc<WorkerProvisioningRuntime>,
}

impl AppState {
    pub fn new(config: Config) -> Self {
        let organization_placements = config.organization_placement.clone();
        let stdb = StdbClient::new(
            config.stdb_host.clone(),
            config.stdb_module.clone(),
            config
                .stdb_server_token
                .clone()
                .unwrap_or_else(|| "local-dev-token".into()),
        );
        Self {
            config: Arc::new(config),
            stdb,
            http: reqwest::Client::new(),
            workos_auth_gate: Arc::new(tokio::sync::Semaphore::new(32)),
            workos_jwks: Arc::new(tokio::sync::RwLock::new(None)),
            organization_placements,
            worker_provisioning: Arc::new(WorkerProvisioningRuntime::disabled()),
        }
    }

    pub fn with_worker_provisioning(
        mut self,
        worker_provisioning: Arc<WorkerProvisioningRuntime>,
    ) -> Self {
        self.worker_provisioning = worker_provisioning;
        self
    }

    pub fn client_with_token(&self, token: &str) -> StdbClient {
        self.stdb.with_token(token)
    }
}
