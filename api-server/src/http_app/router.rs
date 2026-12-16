//! Route composition and middleware order; no listener or environment side effects.
use crate::routes::{health, operations, queries};
use crate::{middleware::metrics::track_http_metrics, realtime, routes, state::AppState};
use axum::{
    body::Body,
    extract::MatchedPath,
    http::Request,
    middleware::from_fn,
    routing::{get, post},
    Router,
};
use std::sync::Arc;
use tower_cookies::CookieManagerLayer;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

pub(super) fn app(state: Arc<AppState>, cors: CorsLayer) -> Router {
    let v1 = Router::new()
        .route("/query/:resource", get(queries::get_query))
        .route(
            "/authoritative/:resource/:id",
            get(queries::get_authoritative_resource),
        )
        .route(
            "/authoritative-search/:resource",
            get(queries::get_authoritative_search),
        )
        .route("/operations/:operation", post(operations::post_operation))
        .route(
            "/compat/reducer/:reducer",
            post(operations::post_compat_reducer),
        )
        .route("/realtime/ws", get(realtime::realtime_ws_upgrade))
        .route(
            "/realtime/native/ws",
            get(realtime::native_realtime_ws_upgrade),
        )
        .route("/realtime/info", get(realtime::realtime_info))
        .merge(routes::domain_router());

    Router::new()
        .route("/live", get(health::health))
        .route("/ready", get(health::health_ready))
        .route("/health", get(health::health))
        .route("/health/ready", get(health::health_ready))
        .route("/metrics", get(health::metrics_handler))
        .nest("/v1", v1)
        .layer(CookieManagerLayer::new())
        .layer(cors)
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &Request<Body>| {
                let route = request
                    .extensions()
                    .get::<MatchedPath>()
                    .map(MatchedPath::as_str)
                    .unwrap_or("unmatched");
                tracing::debug_span!("http_request", method = %request.method(), route)
            }),
        )
        .layer(from_fn(track_http_metrics))
        .with_state(state)
}
