//! Chromium transport for owner-report PDF rendering.
use super::{expense_posting::render_symbolic_review, preview_key, render_html};
use crate::{
    error::ApiError,
    reports::{service::ReportPreview, symbolic::PrivateBinding},
    state::AppState,
};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChromiumRenderRequest<'a> {
    html: String,
    filename: &'a str,
    media: &'static str,
}

pub async fn render_pdf(state: &AppState, preview: &ReportPreview) -> Result<Vec<u8>, ApiError> {
    let filename = format!("{}.pdf", preview_key(preview));
    render_document(
        state,
        ChromiumRenderRequest {
            html: render_html(preview),
            filename: &filename,
            media: "print",
        },
        matches!(preview, ReportPreview::ExpensePostingReviewV1(_)),
    )
    .await
}

pub(crate) async fn render_symbolic_pdf(
    state: &AppState,
    binding: &PrivateBinding<'_>,
) -> Result<Vec<u8>, ApiError> {
    render_document(
        state,
        ChromiumRenderRequest {
            html: render_symbolic_review(binding),
            filename: "monthly_expense_review_v1.pdf",
            media: "print",
        },
        true,
    )
    .await
}

async fn render_document(
    state: &AppState,
    document: ChromiumRenderRequest<'_>,
    private_document: bool,
) -> Result<Vec<u8>, ApiError> {
    let url =
        state.config.report_renderer_url.as_deref().ok_or_else(|| {
            ApiError::Unavailable("owner-report renderer is not configured".into())
        })?;
    // Keep protected report content on the deployment-owned renderer route,
    // including when that service returns a redirect or a proxy is configured.
    let (client, path) = if private_document {
        (
            reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .map_err(ApiError::internal)?,
            "/v1/render/private-pdf",
        )
    } else {
        (state.http.clone(), "/v1/render/pdf")
    };
    let response = client
        .post(format!("{}{path}", url.trim_end_matches('/')))
        .json(&document)
        .send()
        .await
        .map_err(|error| {
            ApiError::Unavailable(format!("owner-report renderer request failed: {error}"))
        })?;
    if !response.status().is_success() {
        return Err(ApiError::Unavailable(format!(
            "owner-report renderer returned {}",
            response.status()
        )));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if !content_type.starts_with("application/pdf") {
        return Err(ApiError::Internal(
            "owner-report renderer returned a non-PDF response".into(),
        ));
    }
    response
        .bytes()
        .await
        .map(|bytes| bytes.to_vec())
        .map_err(|error| ApiError::Unavailable(format!("failed to read rendered PDF: {error}")))
}
