use axum::{
    body::Body,
    http::{header::CACHE_CONTROL, HeaderValue, Request},
    middleware::Next,
    response::Response,
};

pub mod metrics;

pub(crate) async fn no_store(request: Request<Body>, next: Next) -> Response {
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{http::StatusCode, middleware, routing::get, Router};
    use tower::ServiceExt;

    #[tokio::test]
    async fn no_store_overrides_caching_on_success_and_error() {
        for status in [StatusCode::OK, StatusCode::FORBIDDEN] {
            let router = Router::new()
                .route(
                    "/",
                    get(move || async move { (status, [(CACHE_CONTROL, "public")]) }),
                )
                .route_layer(middleware::from_fn(no_store));
            let response = router.oneshot(Request::new(Body::empty())).await.unwrap();
            assert_eq!(response.status(), status);
            assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
        }
    }
}
