//! Strict, stateless subset of MCP 2025-11-25. Original proposal bytes are
//! borrowed through RawValue so deserialization cannot silently merge keys.

use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{de::IgnoredAny, Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue, Value};

use super::{
    super::compiler::{compile, Object},
    single_header, IntakeError, ProposalIntake, RecipientGrant,
};

const VERSION: &str = "2025-11-25";
const TOOL: &str = "lumiere_propose_expense_review";

/// A bounded write into the proposal inbox. Discovery is static for all
/// admitted clients and includes no instance data or internal catalog text.
fn tool() -> Value {
    serde_json::from_str(include_str!("public-tool-v1.json")).expect("static tool contract")
}

#[derive(Default, Deserialize, Serialize)]
#[serde(untagged)]
enum Id {
    Number(i64),
    Text(String),
    #[default]
    #[serde(skip)]
    Missing,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Message<'a> {
    jsonrpc: String,
    #[serde(default)]
    id: Id,
    method: String,
    #[serde(default, borrow, deserialize_with = "present_params")]
    params: Option<&'a RawValue>,
}

// Keep explicit null distinct from omitted parameters.
fn present_params<'de, D: Deserializer<'de>>(d: D) -> Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Initialize {
    protocol_version: String,
    #[serde(rename = "capabilities")]
    _capabilities: Object<IgnoredAny>,
    client_info: Object<ClientInfo>,
    #[serde(default, rename = "_meta")]
    _meta: Option<Object<IgnoredAny>>,
}

#[derive(Deserialize)]
struct ClientInfo {
    name: String,
    version: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {
    #[serde(default)]
    _meta: Option<Object<IgnoredAny>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call<'a> {
    name: String,
    #[serde(borrow)]
    arguments: Object<Arguments<'a>>,
    #[serde(default)]
    _meta: Option<Object<IgnoredAny>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Arguments<'a> {
    request_id: String,
    #[serde(borrow)]
    proposal: &'a RawValue,
}

fn request_id_valid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, ch)| match index {
            8 | 13 | 18 | 23 => ch == b'-',
            14 => ch == b'4',
            19 => matches!(ch, b'8' | b'9' | b'a' | b'b'),
            _ => ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch),
        })
}

fn error(status: StatusCode, id: impl Serialize, code: i32, message: &'static str) -> Response {
    let reply = json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
    (status, Json(reply)).into_response()
}

pub(super) async fn dispatch(
    headers: &HeaderMap,
    bytes: &[u8],
    grant: &RecipientGrant,
    intake: &impl ProposalIntake,
) -> Response {
    let invalid_request = || error(StatusCode::BAD_REQUEST, (), -32600, "Invalid Request");
    let Object(message) = match serde_json::from_slice::<Object<Message<'_>>>(bytes) {
        Ok(msg) => msg,
        Err(e) if e.is_syntax() || e.is_eof() => {
            return error(StatusCode::BAD_REQUEST, (), -32700, "Parse error");
        }
        Err(_) => return invalid_request(),
    };
    if message.jsonrpc != "2.0" {
        return invalid_request();
    }
    let method = message.method.as_str();
    if (method != "initialize" || headers.contains_key("mcp-protocol-version"))
        && single_header(headers, "mcp-protocol-version") != Some(VERSION)
    {
        return invalid_request();
    }
    let params = message.params.map_or("{}", RawValue::get);
    let empty = || serde_json::from_str::<Object<Empty>>(params).is_ok();
    match &message.id {
        Id::Missing => {
            return if method == "notifications/initialized" && empty() {
                StatusCode::ACCEPTED.into_response()
            } else {
                StatusCode::BAD_REQUEST.into_response()
            }
        }
        Id::Text(text) if text.len() > 128 => return invalid_request(),
        _ => {}
    }
    let id = &message.id;
    let invalid_params = || error(StatusCode::OK, id, -32602, "Invalid params");
    let result = match method {
        "initialize" => {
            let Ok(Object(init)) = serde_json::from_str::<Object<Initialize>>(params) else {
                return invalid_params();
            };
            if init.protocol_version.is_empty()
                || init.client_info.0.name.is_empty()
                || init.client_info.0.version.is_empty()
            {
                return invalid_params();
            }
            // An unsupported requested version is negotiated down to the
            // sole version we implement. Client info never grants authority.
            json!({
                "protocolVersion": VERSION,
                "serverInfo":{"name":"lumiere-expense-proposals","version":"1"},
                "capabilities":{"tools":{"listChanged":false}}
            })
        }
        "ping" if empty() => json!({}),
        "tools/list" if empty() => json!({"tools":[tool()]}),
        "ping" | "tools/list" => return invalid_params(),
        "tools/call" => {
            let Ok(Object(call)) = serde_json::from_str::<Object<Call<'_>>>(params) else {
                return invalid_params();
            };
            let args = call.arguments.0;
            if call.name != TOOL || !request_id_valid(&args.request_id) {
                return invalid_params();
            }
            let Ok(design) = compile(args.proposal.get().as_bytes()) else {
                return invalid_params();
            };
            match intake.persist(grant, &args.request_id, &design).await {
                Ok(()) => {
                    json!({"content":[{"type":"text","text":design.intake_acknowledgement()}]})
                }
                Err(IntakeError::Denied) => return StatusCode::FORBIDDEN.into_response(),
                Err(IntakeError::Conflict) => {
                    return error(StatusCode::OK, id, -32602, "Request ID conflict");
                }
                Err(IntakeError::Unavailable) => {
                    return error(StatusCode::OK, id, -32603, "Intake unavailable");
                }
            }
        }
        _ => return error(StatusCode::NOT_FOUND, id, -32601, "Method not found"),
    };
    Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
}
