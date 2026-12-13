//! Prepare reviews from explicitly submitted originals after the browser leaves.
//! Inputs and decisions already reside on the tenant's durable store.

use std::time::Duration;

use deadpool_postgres::Pool;
use tokio_postgres::{Row, Transaction};

use super::{
    load_originals, run_preparation, saved_submission, validate_preparation, write_preparation,
    InitialMode, ProcessingMode, StorageScope,
};
use crate::{
    cold_tier::pg_pool,
    error::ApiError,
    organization_placement::{
        ConfiguredPlacementResolver, OrganizationPlacementResolver, PlacementGeneration,
    },
};

const RETRY_LIMIT: i32 = 4;

fn require_placement(
    placements: &impl OrganizationPlacementResolver,
    organization: u64,
    generation: PlacementGeneration,
) -> Result<(), ApiError> {
    let placement = placements
        .resolve(organization)
        .map_err(ApiError::internal)?;
    if placement.organization_id() != organization
        || placement.generation() != generation
        || !placement.lifecycle().permits_business_execution()
    {
        return Err(ApiError::Conflict(
            "Organization placement changed. Reopen this import to resume preparation.".into(),
        ));
    }
    Ok(())
}

async fn prepare(
    tx: &Transaction<'_>,
    placements: &impl OrganizationPlacementResolver,
    scoped: StorageScope<'_>,
    request: &str,
    task: &Row,
    generation: PlacementGeneration,
    automatic: bool,
) -> Result<(), ApiError> {
    let attempts = task.get::<_, i32>("assessment_attempts");
    let outcome = async {
        // This job processes only immutable bytes that the upload request was
        // authorized to submit. It does not retrieve managed documents or ERP
        // records, and review access is checked on each interactive read.
        require_placement(placements, scoped.organization, generation)?;
        let originals = load_originals(tx, scoped, request).await?;
        let body = saved_submission(
            scoped.company,
            request,
            task.get("conversation_key"),
            &originals,
            Some(InitialMode::AssessImport),
            None,
        );
        let mode = ProcessingMode::PrepareImport;
        let vocabulary = super::super::product_vocabulary::for_task(tx, scoped, request).await?;
        let prepared = run_preparation(&body, mode, vocabulary).await?;
        validate_preparation(&prepared, &originals, mode)?;
        require_placement(placements, scoped.organization, generation)?;
        Ok::<_, ApiError>(prepared)
    }
    .await;

    match outcome {
        Ok(prepared) => {
            write_preparation(
                tx,
                scoped,
                request,
                &prepared,
                ProcessingMode::PrepareImport,
                task.get("decision_revision"),
            )
            .await?;
            require_placement(placements, scoped.organization, generation)
        }
        Err(error) => {
            let (state, message, retry) = match error {
                ApiError::BadRequest(message) => ("failed", message, false),
                ApiError::Conflict(message) => ("saved", message, false),
                _ => (
                    "saved",
                    "Assessment is unavailable. The uploaded files are saved.".to_owned(),
                    automatic && attempts + 1 < RETRY_LIMIT,
                ),
            };
            let retry_seconds = retry.then(|| 5 * 2_i32.pow(attempts as u32));
            tx.execute(
                "UPDATE lumiere_platform.import_task
                 SET state=$5,error=$6,assessment_attempts=least(assessment_attempts+1,$8),
                     assessment_available_at=clock_timestamp()+make_interval(secs=>$7::int)
                 WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                   AND actor_identity=$3 AND request_id=$4",
                &[
                    &scoped.organization.to_string(),
                    &scoped.company.to_string(),
                    &scoped.actor,
                    &request,
                    &state,
                    &message,
                    &retry_seconds,
                    &RETRY_LIMIT,
                ],
            )
            .await
            .map_err(ApiError::internal)?;
            Ok(())
        }
    }
}

pub(super) async fn advance(
    pool: &Pool,
    placements: &impl OrganizationPlacementResolver,
) -> Result<bool, ApiError> {
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    // The row lock survives through parsing and result persistence. A second
    // worker skips it, and a crash rolls back so another worker can resume.
    let task = tx.query_opt(
        "SELECT organization_id::text,company_id::text,actor_identity,request_id,
                conversation_key,decision_revision,assessment_generation::text,assessment_attempts
         FROM lumiere_platform.import_task
         WHERE state='saved' AND approved_mode='prepare_import' AND assessment_generation IS NOT NULL
           AND assessment_available_at<=now()
         ORDER BY assessment_available_at,created_at,organization_id,actor_identity,request_id
         LIMIT 1 FOR UPDATE SKIP LOCKED",
        &[],
    ).await.map_err(ApiError::internal)?;
    let Some(task) = task else {
        return Ok(false);
    };
    let scoped = StorageScope {
        organization: task
            .get::<_, &str>("organization_id")
            .parse()
            .map_err(ApiError::internal)?,
        company: task
            .get::<_, &str>("company_id")
            .parse()
            .map_err(ApiError::internal)?,
        actor: task.get("actor_identity"),
    };
    let generation = task
        .get::<_, &str>("assessment_generation")
        .parse()
        .map_err(ApiError::internal)?;
    prepare(
        &tx,
        placements,
        scoped,
        task.get("request_id"),
        &task,
        PlacementGeneration::new(generation).map_err(ApiError::internal)?,
        true,
    )
    .await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(true)
}

pub(super) async fn resume(
    pool: &Pool,
    placements: &impl OrganizationPlacementResolver,
    scoped: StorageScope<'_>,
    request: &str,
    generation: PlacementGeneration,
) -> Result<(), ApiError> {
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let task = tx.query_opt(
        "SELECT conversation_key,decision_revision,assessment_attempts
         FROM lumiere_platform.import_task
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
           AND actor_identity=$3 AND request_id=$4
           AND state='saved' AND approved_mode='prepare_import' AND assessment_generation IS NOT NULL
         FOR UPDATE SKIP LOCKED",
        &[&scoped.organization.to_string(),&scoped.company.to_string(),&scoped.actor,&request],
    ).await.map_err(ApiError::internal)?;
    if let Some(task) = task {
        prepare(&tx, placements, scoped, request, &task, generation, false).await?;
    }
    tx.commit().await.map_err(ApiError::internal)
}

pub(crate) fn start(placements: ConfiguredPlacementResolver) {
    if pg_pool::shared_pool().is_none() {
        return;
    }
    tokio::spawn(async move {
        loop {
            let result = async {
                let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
                advance(pool, &placements).await
            }
            .await;
            match result {
                Ok(true) => tokio::task::yield_now().await,
                Ok(false) => tokio::time::sleep(Duration::from_secs(2)).await,
                Err(error) => {
                    tracing::warn!(%error, "import assessment worker could not advance");
                    tokio::time::sleep(Duration::from_secs(10)).await;
                }
            }
        }
    });
}
