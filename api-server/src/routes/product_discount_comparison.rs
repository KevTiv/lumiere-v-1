//! Fixed, local computation over the products explicitly selected by the actor.

use std::{collections::BTreeSet, sync::Arc};

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header::CACHE_CONTROL, HeaderValue, Request},
    middleware::{self, Next},
    response::Response,
    routing::post,
    Json, Router,
};
use lumiere_policy_core::tenant_privacy::ProtectedOperation;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use stdb_auth::company_ids_equality_or_clause;

use crate::{
    error::ApiError, query_exec::row_u64, state::AppState,
    trusted_context::TrustedOperationContext, web_session::OrgSession,
};

use super::ai_privacy;

const MAX_PRODUCTS: usize = 8;
const MAX_BODY_BYTES: usize = 512;
const MAX_CATALOG_BYTES: usize = 64 * 1024;
const OPERATION: ProtectedOperation = ProtectedOperation::ProductDiscountComparisonV1;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/ai/product-discount-comparison", post(compare))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .route_layer(middleware::from_fn(
            |request: Request<axum::body::Body>, next: Next| async move {
                let mut response: Response = next.run(request).await;
                response
                    .headers_mut()
                    .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
                response
            },
        ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComparisonRequest {
    company_id: String,
    product_ids: Vec<String>,
}

struct Selection {
    company_id: u64,
    product_ids: BTreeSet<u64>,
}

impl TryFrom<ComparisonRequest> for Selection {
    type Error = ApiError;

    fn try_from(request: ComparisonRequest) -> Result<Self, Self::Error> {
        let company_id = parse_id(&request.company_id)
            .ok_or_else(|| ApiError::BadRequest("companyId must be a positive ID".into()))?;
        if !(2..=MAX_PRODUCTS).contains(&request.product_ids.len()) {
            return Err(ApiError::BadRequest("Select two to eight products".into()));
        }
        let mut product_ids = BTreeSet::new();
        for id in request.product_ids {
            let id = parse_id(&id)
                .ok_or_else(|| ApiError::BadRequest("productIds must be positive IDs".into()))?;
            if !product_ids.insert(id) {
                return Err(ApiError::BadRequest("Select distinct products".into()));
            }
        }
        Ok(Self {
            company_id,
            product_ids,
        })
    }
}

fn parse_id(value: &str) -> Option<u64> {
    if value.starts_with('0') || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
enum Comparison {
    Winner { product: Winner },
    Tie,
    Unavailable,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Winner {
    id: String,
    name: String,
}

async fn compare(
    State(state): State<Arc<AppState>>,
    OrgSession { mut session, .. }: OrgSession,
    Json(request): Json<ComparisonRequest>,
) -> Result<Json<Comparison>, ApiError> {
    let selection = Selection::try_from(request)?;
    let (context, revision) =
        ai_privacy::authorize_operation(&state, &session, selection.company_id, OPERATION).await?;
    let rows = read_products(&context, &selection.product_ids).await?;
    let comparison = compare_rows(&rows, context.organization_id(), &selection.product_ids);
    drop(rows);

    ai_privacy::reauthorize_operation(
        &state,
        &mut session,
        selection.company_id,
        OPERATION,
        &context,
        revision,
    )
    .await?;
    Ok(Json(comparison))
}

async fn read_products(
    context: &TrustedOperationContext,
    product_ids: &BTreeSet<u64>,
) -> Result<Vec<Value>, ApiError> {
    let organization = context.organization_id();
    let ids = product_ids.iter().copied().collect::<Vec<_>>();
    let selected_rows = company_ids_equality_or_clause("id", &ids).map_err(ApiError::Internal)?;
    let columns = OPERATION
        .descriptor()
        .input_fields
        .iter()
        .map(|column| {
            column.strip_prefix("product.").ok_or_else(|| {
                ApiError::Internal("Product comparison descriptor has an invalid source".into())
            })
        })
        .collect::<Result<Vec<_>, _>>()?
        .join(", ");
    // Product templates are shared within the organization. Company scope
    // still has to be authorized for the current Assistant workspace.
    context
        .client()
        .with_query_limits(MAX_PRODUCTS, MAX_CATALOG_BYTES)
        .map_err(ApiError::internal)?
        .query_sql(&format!(
            "SELECT {columns} FROM product \
             WHERE organization_id = {organization} AND ({selected_rows}) LIMIT {MAX_PRODUCTS}"
        ))
        .await
        .map_err(|_| ApiError::Unavailable("Product comparison could not read the catalog".into()))
}

// Keep the two prices in the trusted process. Standard price and list price
// must have a common basis, and a zero standard price is treated as unknown.
// Rank the maximum discount to break even, measured in whole basis points.
fn positive_basis_points(list_price: f64, standard_price: f64) -> Option<u32> {
    if !list_price.is_finite()
        || !standard_price.is_finite()
        || list_price <= 0.0
        || standard_price <= 0.0
    {
        return None;
    }
    if standard_price >= list_price {
        return Some(0);
    }
    Some(((1.0 - standard_price / list_price) * 10_000.0).round() as u32)
}

fn compare_rows(rows: &[Value], organization: u64, selection: &BTreeSet<u64>) -> Comparison {
    if rows.len() != selection.len() {
        return Comparison::Unavailable;
    }

    let mut seen = BTreeSet::new();
    let mut currency = None;
    let mut highest = 0;
    let mut winner = Comparison::Unavailable;
    for row in rows {
        let Some((id, name, current_currency, score)) = candidate(row, organization) else {
            return Comparison::Unavailable;
        };
        if !selection.contains(&id)
            || !seen.insert(id)
            || currency.is_some_and(|currency| currency != current_currency)
        {
            return Comparison::Unavailable;
        }
        currency = Some(current_currency);
        if score > highest {
            highest = score;
            winner = Comparison::Winner {
                product: Winner {
                    id: id.to_string(),
                    name: name.into(),
                },
            };
        } else if score > 0 && score == highest {
            winner = Comparison::Tie;
        }
    }
    winner
}

fn candidate(row: &Value, organization: u64) -> Option<(u64, &str, u64, u32)> {
    let id = row_u64(row, "id", "id").ok()??;
    let row_org = row_u64(row, "organizationId", "organization_id").ok()??;
    if row_org != organization
        || row["active"].as_bool() != Some(true)
        || row.get("saleOk").or_else(|| row.get("sale_ok"))?.as_bool() != Some(true)
    {
        return None;
    }
    let currency = row_u64(row, "currencyId", "currency_id").ok()??;
    let uom = row_u64(row, "uomId", "uom_id").ok()??;
    let purchase_uom = row_u64(row, "uomPoId", "uom_po_id").ok()??;
    let name = row["name"].as_str()?.trim();
    if currency == 0 || uom == 0 || uom != purchase_uom || name.is_empty() {
        return None;
    }
    let score = positive_basis_points(
        row.get("listPrice")
            .or_else(|| row.get("list_price"))?
            .as_f64()?,
        row.get("standardPrice")
            .or_else(|| row.get("standard_price"))?
            .as_f64()?,
    )?;
    Some((id, name, currency, score))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::ApiSession;
    use lumiere_policy_core::tenant_privacy::{PrivacyPolicyDocument, TenantPrivacyPolicy};
    use serde_json::json;
    use stdb_auth::FieldAccessContext;

    #[test]
    fn only_a_bounded_selection_of_distinct_ids_is_accepted() {
        for value in [
            json!({"companyId":"1", "productIds":["1","2"], "hypotheticalCost":0.01}),
            json!({"companyId":"1", "productIds":["1","2"], "role":"admin"}),
            json!({"companyId":"1", "productIds":[1,2]}),
        ] {
            assert!(serde_json::from_value::<ComparisonRequest>(value).is_err());
        }
        for (company_id, product_ids) in [
            ("0", vec!["1", "2"]),
            ("+1", vec!["1", "2"]),
            ("1", vec!["1"]),
            ("1", vec!["1", "1"]),
            ("1", vec!["1", "02"]),
            ("1", vec!["1", "18446744073709551616"]),
            ("1", vec!["1", "2", "3", "4", "5", "6", "7", "8", "9"]),
        ] {
            let body = ComparisonRequest {
                company_id: company_id.into(),
                product_ids: product_ids.into_iter().map(ToOwned::to_owned).collect(),
            };
            assert!(matches!(
                Selection::try_from(body),
                Err(ApiError::BadRequest(_))
            ));
        }
        assert_eq!(parse_id("18446744073709551615"), Some(u64::MAX));
    }

    #[test]
    fn role_requires_a_specific_comparison_grant_and_product_read_access() {
        let privacy = |allow_margin_comparison| {
            PrivacyPolicyDocument {
                revision: 1,
                policy: TenantPrivacyPolicy {
                    allow_margin_comparison,
                    ..Default::default()
                },
            }
            .for_actor(&[], "")
        };
        let granted = privacy(true);
        let denied = privacy(false);
        let mut access = FieldAccessContext {
            role_id: 7,
            ..Default::default()
        };
        assert!(!ai_privacy::operation_allowed(&access, &granted, OPERATION));
        access.role_permissions.push("product:read".into());
        access
            .field_permissions
            .push(stdb_auth::FieldPermissionLike {
                id: None,
                organization_id: None,
                role_id: Some(access.role_id),
                resource: "product".into(),
                action: "read".into(),
                allowed_fields: vec!["name".into()],
                subject_user_hex: None,
                subject_role_id: None,
            });
        assert!(!stdb_auth::has_resource_field_read_permission(
            Some(&access),
            "products",
            "standard_price"
        ));
        assert!(!ai_privacy::operation_allowed(&access, &denied, OPERATION));
        assert!(ai_privacy::operation_allowed(&access, &granted, OPERATION));
        access.is_superuser = true;
        assert!(!ai_privacy::operation_allowed(&access, &denied, OPERATION));
    }

    fn sql_rows(rows: &[Value]) -> Json<Value> {
        let Some(first) = rows.first().and_then(Value::as_object) else {
            return Json(json!([{"schema":{"elements":[]},"rows":[]}]));
        };
        let keys = first.keys().collect::<Vec<_>>();
        let columns = keys
            .iter()
            .map(|key| {
                let kind = match &first[*key] {
                    Value::Bool(_) => json!({"Bool":[]}),
                    Value::Number(_) => json!({"U64":[]}),
                    Value::Array(_) => json!({"Array":{"String":[]}}),
                    _ => json!({"String":[]}),
                };
                json!({"name":{"some":key},"algebraic_type":kind})
            })
            .collect::<Vec<_>>();
        let rows = rows
            .iter()
            .map(|row| keys.iter().map(|key| row[*key].clone()).collect::<Vec<_>>())
            .collect::<Vec<_>>();
        Json(json!([{"schema":{"elements":columns},"rows":rows}]))
    }

    fn fixtures() -> Vec<Value> {
        serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../sandbox-controller/test/fixtures/product-discount-comparison.json"
        )))
        .unwrap()
    }

    #[tokio::test]
    async fn handler_checks_company_and_reauthorizes_before_winner_release() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        const REVOKE_OPERATION: usize = 1;
        const WITHHOLD_NAME: usize = 2;
        const MOVE_COMPANY: usize = 3;
        crate::install_rustls_crypto_provider();
        let reads = Arc::new(AtomicUsize::new(0));
        let policy_reads = Arc::new(AtomicUsize::new(0));
        let change = Arc::new(AtomicUsize::new(0));
        let case = fixtures().remove(0);
        let catalog = case["rows"].clone();
        let read_count = Arc::clone(&reads);
        let policy_count = Arc::clone(&policy_reads);
        let change_after_read = Arc::clone(&change);
        let db = Router::new().route(
            "/v1/database/test-module/sql",
            post(move |headers: axum::http::HeaderMap, sql: String| {
                let reads = Arc::clone(&read_count);
                let policy_reads = Arc::clone(&policy_count);
                let catalog = catalog.clone();
                let change = Arc::clone(&change_after_read);
                async move {
                    let changed = if reads.load(Ordering::SeqCst) > 0 {
                        change.load(Ordering::SeqCst)
                    } else {
                        0
                    };
                    if sql.contains(" FROM user_organization ") {
                        return sql_rows(&[json!({
                            "roleId": 7, "companyId": if changed == MOVE_COMPANY { 6 } else { 5 },
                            "organizationId": 1, "isActive": true
                        })]);
                    }
                    if sql.contains(" FROM role ") {
                        return sql_rows(&[json!({
                            "id": 7, "organizationId": 1, "isActive": true, "permissions": ["product:read"]
                        })]);
                    }
                    if sql.contains(" FROM user_profile ") {
                        return sql_rows(&[json!({"isActive":true,"isSuperuser":false})]);
                    }
                    if sql.contains(" FROM organization_settings ") {
                        policy_reads.fetch_add(1, Ordering::SeqCst);
                        let revoked = changed == REVOKE_OPERATION;
                        let document = PrivacyPolicyDocument {
                            revision: if revoked { 2 } else { 1 },
                            policy: TenantPrivacyPolicy {
                                allow_margin_comparison: !revoked,
                                ..Default::default()
                            },
                        };
                        return sql_rows(&[json!({"featureFlags":[document.encode_flag().unwrap()]})]);
                    }
                    if sql.contains(" FROM field_permission ") && changed == WITHHOLD_NAME {
                        return sql_rows(&[json!({
                            "role_id": 7, "resource": "product", "action": "read",
                            "allowed_fields": ["code"]
                        })]);
                    }
                    if sql.contains(" FROM product ") {
                        assert_eq!(
                            headers.get(axum::http::header::AUTHORIZATION).unwrap(),
                            "Bearer synthetic-actor"
                        );
                        assert!(sql.contains("organization_id = 1 AND (id = 1 OR id = 2 OR id = 18446744073709551615)"));
                        reads.fetch_add(1, Ordering::SeqCst);
                        return sql_rows(catalog.as_array().unwrap());
                    }
                    assert!(
                        sql.contains(" FROM user_role_assignment ")
                            || sql.contains(" FROM field_permission ")
                            || sql.contains(" FROM org_permission "),
                        "unexpected comparison query: {sql}"
                    );
                    sql_rows(&[])
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = crate::session::test_support::test_config(Some("synthetic-authority"));
        config.stdb_host = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, db).await.unwrap() });
        let state = Arc::new(AppState::new(config));
        let session = || {
            let identity = "ab".repeat(32);
            OrgSession {
                session: ApiSession {
                    stdb_token: "synthetic-actor".into(),
                    identity_hex: identity.clone(),
                    organization_id: Some(1),
                    field_access: Some(FieldAccessContext {
                        organization_id: 1,
                        identity_hex: identity,
                        role_id: 7,
                        role_ids: vec![7],
                        role_permissions: vec!["product:read".into()],
                        ..Default::default()
                    }),
                },
                organization_id: 1,
            }
        };
        let request = |company: &str| ComparisonRequest {
            company_id: company.into(),
            product_ids: vec!["1".into(), "2".into(), u64::MAX.to_string()],
        };

        let denied = compare(State(state.clone()), session(), Json(request("6"))).await;
        assert!(
            matches!(denied, Err(ApiError::Forbidden(message)) if message.contains("company scope"))
        );
        assert_eq!(policy_reads.load(Ordering::SeqCst), 0);
        assert_eq!(reads.load(Ordering::SeqCst), 0);

        let Json(winner) = compare(State(state.clone()), session(), Json(request("5")))
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(winner).unwrap(), case["expected"]);
        assert_eq!(policy_reads.load(Ordering::SeqCst), 2);

        for (scenario, expected_policy_reads) in
            [(WITHHOLD_NAME, 2), (MOVE_COMPANY, 1), (REVOKE_OPERATION, 2)]
        {
            reads.store(0, Ordering::SeqCst);
            policy_reads.store(0, Ordering::SeqCst);
            change.store(scenario, Ordering::SeqCst);
            let revoked = compare(State(state.clone()), session(), Json(request("5"))).await;
            assert!(
                matches!(revoked, Err(ApiError::Forbidden(_))),
                "scenario {scenario}"
            );
            assert_eq!(reads.load(Ordering::SeqCst), 1);
            assert_eq!(policy_reads.load(Ordering::SeqCst), expected_policy_reads);
        }

        let next = compare(State(state), session(), Json(request("5"))).await;
        assert!(matches!(next, Err(ApiError::Forbidden(_))));
        assert_eq!(reads.load(Ordering::SeqCst), 1);
        server.abort();
    }

    #[test]
    fn foreign_or_duplicate_rows_do_not_produce_results() {
        let row = |id, organization| {
            json!({
                "id": id, "organizationId": organization, "name": "Product",
                "active": true, "saleOk": true, "currencyId": 2, "uomId": 3, "uomPoId": 3,
                "standardPrice": 8.0, "listPrice": 10.0,
            })
        };
        for rows in [
            vec![row(10, 2), row(20, 1)],
            vec![row(10, 1), row(10, 1)],
            vec![row(10, 1), row(30, 1)],
            vec![row(10, 1)],
        ] {
            assert_eq!(
                compare_rows(&rows, 1, &BTreeSet::from([10, 20])),
                Comparison::Unavailable
            );
        }
    }

    #[test]
    fn reviewed_comparison_cases_release_only_the_declared_result() {
        for case in fixtures() {
            let rows = case["rows"].as_array().unwrap();
            let ids = rows
                .iter()
                .map(|row| row["id"].as_str().unwrap().parse().unwrap())
                .collect();
            assert_eq!(
                serde_json::to_value(compare_rows(rows, 1, &ids)).unwrap(),
                case["expected"],
                "{}",
                case["case"],
            );
        }
    }
}
