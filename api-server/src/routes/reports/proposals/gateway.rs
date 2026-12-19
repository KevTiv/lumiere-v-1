//! The API sends an opaque reservation reference through the internal harness.
//! Neither the accounting period nor the verified PDF enters gateway state.
use super::*;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ResultRef {
    pub report_id: u64,
    pub artifact_sha256: String,
}

fn gateway_url(origin: &str) -> Result<reqwest::Url, ApiError> {
    let mut url = reqwest::Url::parse(origin).map_err(|_| unavailable())?;
    let host = url.host_str().ok_or_else(unavailable)?;
    let private =
        matches!(host, "localhost" | "127.0.0.1" | "[::1]") || host.ends_with(".railway.internal");
    if !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || url.scheme() == "http" && private)
    {
        return Err(unavailable());
    }
    url.set_path("/v1/internal/harness/symbolic-expense");
    Ok(url)
}

pub(super) async fn dispatch(
    state: &AppState,
    pilot: &Pilot,
    actor: ActorContext,
    req: &Confirm,
    confirmed: bool,
) -> Result<ResultRef, ApiError> {
    pilot.check_distinct_principals(state, &actor.token)?;
    let response = native::transport()?
        .post(gateway_url(&state.config.ai_gateway_url)?)
        .timeout(Duration::from_secs(120))
        .header(GATEWAY_SECRET, &pilot.gateway_secret)
        .headers(actor.headers().map_err(|_| ApiError::Unauthorized)?)
        .json(&json!({
            "organizationId": actor.organization_id,
            "companyId": actor.company_id,
            "requestId": req.request_id,
            "nonce": req.nonce,
            "action": if confirmed { "resume" } else { "confirm" }
        }))
        .send()
        .await
        .map_err(|_| unavailable())?;
    native::read_bounded(response, 1024).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Grant,
    Confirm,
    Observe,
    Verify,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Callback {
    organization_id: u64,
    company_id: u64,
    request_id: String,
    nonce: String,
    action: Action,
}

fn authenticate(headers: &HeaderMap, pilot: &Pilot) -> Result<(), ApiError> {
    for name in [GATEWAY_SECRET, "x-stdb-identity", "authorization"] {
        if headers.get_all(name).iter().count() != 1 {
            return Err(ApiError::Unauthorized);
        }
    }
    let supplied = headers.get(GATEWAY_SECRET).ok_or(ApiError::Unauthorized)?;
    let different = Sha256::digest(pilot.gateway_secret.as_bytes())
        .iter()
        .zip(Sha256::digest(supplied.as_bytes()))
        .fold(0, |acc, (a, b)| acc | (a ^ b));
    if different != 0
        || headers.contains_key(header::COOKIE)
        || headers.contains_key(header::ORIGIN)
        || headers.contains_key("sec-fetch-site")
    {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

pub(super) async fn callback(
    State(state): State<Arc<AppState>>,
    Extension(pilot): Extension<Arc<Pilot>>,
    headers: HeaderMap,
    body: Body<Callback>,
) -> Result<Json<Value>, ApiError> {
    authenticate(&headers, &pilot)?;
    let req = input(body)?;
    check_offer(&req.request_id, &req.nonce)?;
    let cookies = Cookies::default();
    presented_api_token(&headers, &cookies)?;
    let mut session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if require_org(&session)? != req.organization_id
        || headers.get("x-stdb-identity").and_then(|v| v.to_str().ok())
            != Some(session.identity_hex.as_str())
    {
        return Err(ApiError::Unauthorized);
    }
    pilot.check_distinct_principals(&state, &session.stdb_token)?;
    let admission = ProtectedReportAdmission::for_expense(
        &state,
        &session,
        req.company_id,
        ReportAccess::Export,
    )
    .await?;
    let mut run: Run = lookup(
        &admission.context,
        req.company_id,
        Lookup::Request(&req.request_id),
    )
    .await?;
    let manifest = run.authorize(&admission, &req.nonce)?;
    if matches!(req.action, Action::Confirm) {
        if run.state != "reserved" || run.confirmed {
            return Err(stale());
        }
        let current = admission.recheck(&state, &mut session).await?;
        decide(
            &state,
            &current,
            Decision::Confirm,
            req.company_id,
            json!({
                "company_id": req.company_id,
                "run_id": run.binding.run_id,
                "nonce": req.nonce,
                "request_sha_256": run.binding.request_sha256
            }),
        )
        .await?;
        let confirmed: Run =
            lookup(&current, req.company_id, Lookup::Request(&req.request_id)).await?;
        confirmed.authorize(&admission, &req.nonce)?;
        if !confirmed.confirmed
            || confirmed.binding != run.binding
            || confirmed.state != "confirmed"
        {
            return Err(stale());
        }
        run = confirmed;
    }

    match req.action {
        Action::Grant | Action::Confirm => {
            if !matches!(
                run.state.as_str(),
                "reserved" | "confirmed" | "claimed" | "observed" | "completed"
            ) {
                return Err(stale());
            }
            let current = admission.recheck(&state, &mut session).await?;
            let privacy = resolve_effective(&state, &current).await?;
            if !privacy.configured
                || !privacy.allows(EXPENSE_OPERATION)
                || privacy.revision != run.binding.privacy_revision
            {
                return Err(stale());
            }
            Ok(Json(json!({
                "binding": run.binding,
                "manifestJson": run.manifest_json,
                "privacy": privacy,
                "confirmed": run.confirmed,
                "nonce": run.nonce
            })))
        }
        Action::Observe => {
            if !run.confirmed || run.state != "confirmed" {
                return Err(stale());
            }
            let date = format!("{}-01", run.month);
            if month(&date, &run.timezone)? != run.month {
                return Err(stale());
            }
            let request = ReportPreviewRequest {
                company_id: req.company_id,
                date,
                timezone: run.timezone,
                scenario: None,
            };
            let writer =
                ReportWriter::new(&state, &session, &pilot.gateway_secret, &pilot.writer_token)?;
            // This atomic claim must succeed before the first source read.
            // Lost responses and duplicate calls cannot compute again.
            writer.claim(&run.binding, &req.nonce).await?;
            let outcome = async {
                let receipt = work_program::render(
                    &state,
                    &mut session,
                    request,
                    &manifest,
                    &run.binding,
                    &writer,
                )
                .await?;
                admission.recheck(&state, &mut session).await?;
                writer.register(&run.binding, &receipt).await
            }
            .await;
            if let Err(error) = outcome {
                // A failed response can follow a committed write. The native
                // state machine refuses to demote a completed run.
                writer.interrupted(&run.binding).await;
                return Err(error);
            }
            Ok(Json(json!({})))
        }
        Action::Verify => {
            let receipt = run.receipt()?;
            work_program::verify(&state, &mut session, &run.binding, &receipt).await?;
            Ok(Json(json!({
                "binding": run.binding,
                "reportId": receipt.report_id,
                "artifactSha256": receipt.artifact_sha256
            })))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_sent_only_to_a_service_origin() {
        for denied in [
            "http://example.org",
            "https://user@example.org",
            "https://example.org/path",
            "https://example.org/?x=1",
            "https://example.org/#path",
            "http://localhost.example.org",
        ] {
            assert!(gateway_url(denied).is_err());
        }
        for allowed in [
            "https://service.example.org",
            "http://127.0.0.1:7777",
            "http://gateway.railway.internal",
        ] {
            assert_eq!(
                gateway_url(allowed).unwrap().path(),
                "/v1/internal/harness/symbolic-expense"
            );
        }
    }

    #[test]
    fn callback_refuses_browser_headers_and_ambiguous_credentials() {
        let pilot = Pilot {
            gateway_secret: "test".into(),
            writer_token: "unrelated".into(),
        };
        let mut headers = HeaderMap::new();
        headers.insert(GATEWAY_SECRET, "test".parse().unwrap());
        headers.insert("x-stdb-identity", "actor".parse().unwrap());
        headers.insert(header::AUTHORIZATION, "Bearer t".parse().unwrap());
        assert!(authenticate(&headers, &pilot).is_ok());
        for key in [
            "origin",
            "cookie",
            "sec-fetch-site",
            GATEWAY_SECRET,
            "authorization",
            "x-stdb-identity",
        ] {
            let mut changed = headers.clone();
            changed.append(key, "wrong".parse().unwrap());
            assert!(authenticate(&changed, &pilot).is_err());
        }
        headers.insert(GATEWAY_SECRET, "wrong".parse().unwrap());
        assert!(authenticate(&headers, &pilot).is_err());
    }
}
