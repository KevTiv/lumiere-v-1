//! Unmounted Streamable HTTP pilot. Only a trusted host can supply these
//! dependencies. There is deliberately no fallback to browser or ERP tokens.
//! The pinned MCP revision uses initialization and stateless JSON responses.

use std::future::Future;

use axum::{
    body::to_bytes,
    extract::Request,
    http::{header, request::Parts, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use lumiere_policy_core::tenant_privacy::recipient::{
    authorize_proposal, RecipientContext, RecipientGrant, RecipientScope,
};
use url::Url;

use super::compiler::CompiledDesign;

#[cfg(test)]
mod tests;
mod wire;

const REQUIRED_SCOPE: &str = "reports.expense.propose";
const MAX_RPC_BYTES: usize = 20 * 1024;

/// Trusted deployment configuration. The resource is the public HTTPS MCP URL.
pub(in crate::reports) struct Endpoint<'a> {
    pub enabled: bool,
    pub resource: &'a str,
    pub issuer: &'a str,
    pub origins: &'a [&'a str],
}

/// Result of token validation and server-side lookup of the exact delegation
/// bound to that token. Never deserialize this type from a request body.
#[derive(Clone)]
pub(in crate::reports) struct VerifiedToken {
    pub delegation: RecipientScope,
    pub expires_at_unix: i64,
    pub scope: String,
}

/// The trusted adapter verifies signatures or introspects the credential,
/// validates its lifetime and revocation, then resolves its grant binding.
/// All credential failures are opaque to the remote caller.
pub(in crate::reports) trait TokenVerifier {
    fn verify(&self, bearer: &str) -> impl Future<Output = Option<VerifiedToken>> + Send;
}

#[derive(Clone, Copy)]
pub(in crate::reports) enum IntakeError {
    Denied,
    Conflict,
    Unavailable,
}

/// Reauthorize and atomically commit the proposal, request digest and audit
/// receipt. Scope idempotency to client, actor, company, tool and request ID.
/// A matching replay succeeds. Changed content conflicts. Uncertain commits
/// must not report success. This interface cannot return ERP data.
pub(in crate::reports) trait ProposalIntake {
    fn persist(
        &self,
        grant: &RecipientGrant,
        request_id: &str,
        design: &CompiledDesign,
    ) -> impl Future<Output = Result<(), IntakeError>> + Send;
}

/// The host must enforce TLS and provide independently resolved current
/// membership and grant state for every request, including discovery and retries.
pub(in crate::reports) async fn handle(
    request: Request,
    endpoint: &Endpoint<'_>,
    verifier: &impl TokenVerifier,
    grant: &RecipientGrant,
    current: &RecipientContext<'_>,
    intake: &impl ProposalIntake,
) -> Response {
    let (parts, body) = request.into_parts();
    let response = match authorize(&parts, endpoint, verifier, grant, current).await {
        Err(rejection) => rejection,
        Ok(()) => match to_bytes(body, MAX_RPC_BYTES).await {
            Ok(bytes) => wire::dispatch(&parts.headers, &bytes, grant, intake).await,
            Err(_) => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        },
    };
    no_store(response)
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn https_url(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn metadata_path(resource: &Url) -> String {
    format!("/.well-known/oauth-protected-resource{}", resource.path())
}

/// Public RFC 9728 discovery document. This advertises the resource's
/// configuration only. Tool discovery requires a separate authorized POST.
pub(in crate::reports) fn protected_resource_metadata(
    request: Request,
    endpoint: &Endpoint<'_>,
) -> Response {
    let (parts, _) = request.into_parts();
    no_store(match check_endpoint(&parts, endpoint) {
        Err(status) => status.into_response(),
        Ok(resource) if parts.uri.path() != metadata_path(&resource) => {
            StatusCode::NOT_FOUND.into_response()
        }
        Ok(_) if parts.method != Method::GET => {
            (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "GET")]).into_response()
        }
        Ok(_) => Json(serde_json::json!({
            "resource": endpoint.resource,
            "authorization_servers": [endpoint.issuer],
            "scopes_supported": [REQUIRED_SCOPE],
            "bearer_methods_supported": ["header"],
        }))
        .into_response(),
    })
}

fn challenge(resource: &Url, status: StatusCode) -> Response {
    let metadata = format!(
        "{}{}",
        resource.origin().ascii_serialization(),
        metadata_path(resource)
    );
    let error = if status == StatusCode::FORBIDDEN {
        ", error=\"insufficient_scope\""
    } else {
        ""
    };
    let challenge =
        format!("Bearer resource_metadata=\"{metadata}\", scope=\"{REQUIRED_SCOPE}\"{error}");
    (status, [(header::WWW_AUTHENTICATE, challenge)]).into_response()
}

fn single_header<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = headers.get_all(key).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn check_endpoint(request: &Parts, endpoint: &Endpoint<'_>) -> Result<Url, StatusCode> {
    if !endpoint.enabled || https_url(endpoint.issuer).is_none() || request.uri.query().is_some() {
        return Err(StatusCode::NOT_FOUND);
    }
    let headers = &request.headers;
    if headers.contains_key(header::ORIGIN)
        && !single_header(headers, "origin").is_some_and(|origin| {
            endpoint.origins.contains(&origin)
                && https_url(origin).is_some_and(|url| url.origin().ascii_serialization() == origin)
        })
    {
        return Err(StatusCode::FORBIDDEN);
    }
    https_url(endpoint.resource).ok_or(StatusCode::NOT_FOUND)
}

async fn authorize(
    request: &Parts,
    endpoint: &Endpoint<'_>,
    verifier: &impl TokenVerifier,
    grant: &RecipientGrant,
    current: &RecipientContext<'_>,
) -> Result<(), Response> {
    let resource = check_endpoint(request, endpoint).map_err(IntoResponse::into_response)?;
    if request.uri.path() != resource.path() {
        return Err(StatusCode::NOT_FOUND.into_response());
    }
    let headers = &request.headers;
    if request.method != Method::POST {
        return Err((StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST")]).into_response());
    }
    let denied = || challenge(&resource, StatusCode::UNAUTHORIZED);
    let bearer = single_header(headers, "authorization")
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, token)| {
            scheme.eq_ignore_ascii_case("bearer")
                && !token.is_empty()
                && token.bytes().all(|b| b.is_ascii_graphic() && b != b',')
        })
        .ok_or_else(denied)?
        .1;
    let token = verifier.verify(bearer).await.ok_or_else(denied)?;
    if token.delegation.issuer != endpoint.issuer
        || token.delegation.audience != endpoint.resource
        || token.delegation != grant.scope
        || token.expires_at_unix <= current.now_unix
    {
        return Err(denied());
    }
    if !token
        .scope
        .split_ascii_whitespace()
        .any(|scope| scope == REQUIRED_SCOPE)
    {
        return Err(challenge(&resource, StatusCode::FORBIDDEN));
    }
    authorize_proposal(grant, current).map_err(|_| StatusCode::FORBIDDEN.into_response())?;
    if !single_header(headers, "content-type")
        .is_some_and(|value| media_type(value, "application/json"))
    {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response());
    }
    for required in ["application/json", "text/event-stream"] {
        if !headers
            .get_all(header::ACCEPT)
            .iter()
            .filter_map(|line| line.to_str().ok())
            .flat_map(|line| line.split(','))
            .any(|value| media_type(value, required))
        {
            return Err(StatusCode::NOT_ACCEPTABLE.into_response());
        }
    }
    Ok(())
}

fn media_type(value: &str, required: &str) -> bool {
    let mut parts = value.split(';');
    parts
        .next()
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case(required))
        && parts.all(|param| {
            let Some((name, value)) = param.trim().split_once('=') else {
                return false;
            };
            !name.trim().eq_ignore_ascii_case("q")
                || value
                    .trim()
                    .parse::<f32>()
                    .is_ok_and(|q| q > 0.0 && q <= 1.0)
        })
}
