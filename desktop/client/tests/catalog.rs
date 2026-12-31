use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use lumiere_desktop_client::catalog::{
    CatalogField as Field, CatalogKind as Kind, CatalogRelationKind as Relation, CatalogValue as V,
};
use lumiere_desktop_client::{ClientError, DesktopClient};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

const IDENTITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const COMPANY: u64 = 9_007_199_254_740_993;
const RECORD: u64 = 9_007_199_254_740_995;
const OTHER_COMPANY: u64 = 10;
const ORGANIZATION: u64 = 7;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Normal,
    ForeignOrganization,
    Duplicate,
    WrongRecord,
    ForeignCompany,
    WrongParent,
    ForeignChild,
    MissingCompany,
    SharedContact,
    EmptyRelations,
    Denied,
    Wait,
}

#[derive(Clone)]
struct Fixture {
    mode: Arc<Mutex<Mode>>,
    waiting: Arc<Semaphore>,
    release: Arc<Semaphore>,
}

impl Fixture {
    async fn start() -> (Self, DesktopClient) {
        let fixture = Self {
            mode: Arc::new(Mutex::new(Mode::Normal)),
            waiting: Arc::new(Semaphore::new(0)),
            release: Arc::new(Semaphore::new(0)),
        };
        let app = Router::new()
            .route("/api/session/field-access", get(session))
            .route("/api/query/companies", get(companies))
            .route("/api/query/user-organization", get(membership))
            .route("/api/query/:resource", get(list))
            .route("/api/authoritative/:resource/:id", get(detail))
            .route("/api/bootstrap/currencies", get(currencies))
            .with_state(fixture.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client =
            DesktopClient::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        client.connect("fixture".to_owned()).await.unwrap();
        (fixture, client)
    }

    fn set_mode(&self, mode: Mode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn mode(&self) -> Mode {
        *self.mode.lock().unwrap()
    }
}

async fn session(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({
        "identityHex": IDENTITY,
        "organizationId": ORGANIZATION,
        "fieldAccess": {
            "identityHex": IDENTITY, "organizationId": ORGANIZATION, "roleName": "Manager",
            "roleIds": [5], "rolePermissions": ["*:*"], "isSuperuser": false,
            "fieldPermissions": [], "orgPermissions": [],
        },
    }))
}

async fn companies() -> Json<Value> {
    Json(json!({ "data": [
        {"id": COMPANY, "organizationId": ORGANIZATION, "name": "First", "isParent": true},
        {"id": OTHER_COMPANY, "organizationId": ORGANIZATION, "name": "Second", "isParent": false},
    ] }))
}

async fn membership() -> Json<Value> {
    Json(json!({ "data": [
        {"organizationId": ORGANIZATION, "companyId": COMPANY, "isActive": true}
    ] }))
}

async fn currencies(headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture");
    Json(json!({ "data": [
        {"id": 13, "code": "RWF"},
        {"id": 14, "code": "USD", "organization_id": 8},
        {"id": 15, "code": "EUR", "company_id": OTHER_COMPANY}
    ] }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompanyQuery {
    organization_id: u64,
    company_id: u64,
}

async fn list(
    Path(resource): Path<String>,
    State(fixture): State<Fixture>,
    Query(query): Query<CompanyQuery>,
    headers: HeaderMap,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(query.organization_id, ORGANIZATION);
    assert_eq!(query.company_id, COMPANY);
    let mut row = record(&resource);
    let mut rows = vec![row.clone()];
    match fixture.mode() {
        Mode::Denied => return StatusCode::FORBIDDEN.into_response(),
        Mode::ForeignOrganization => {
            row["organizationId"] = json!(8);
            rows.push(row);
        }
        Mode::Duplicate => rows.push(row),
        Mode::Normal if resource != "products" => {
            row["companyId"] = json!(OTHER_COMPANY);
            rows.push(row.clone());
            row.as_object_mut().unwrap().remove("companyId");
            rows.push(row.clone());
            row["companyId"] = Value::Null;
            rows.push(row);
        }
        _ => {}
    }
    Json(json!({ "data": rows })).into_response()
}

fn record(resource: &str) -> Value {
    // Parsed directly from JSON so a numeric token never passes through f64.
    let mut row: Value = match resource {
        "products" => serde_json::from_str(
            r#"{"name":"Travel","default_code":"TRV","list_price":9007199254740993.75,"standardPrice":"2500.0000","canBeExpensed":false,"sale_ok":true,"purchaseOk":false,"type":{"Service":[]}}"#,
        )
        .unwrap(),
        "contacts" => json!({"name":"Customer","email":{"some":["desk@example.test"]},"phone":null}),
        "sale-orders" => json!({
            "reference":"SO-007","state":{"tag":"Sale"},"partner_id":RECORD,
            "date_order":{"microsSinceUnixEpoch":1796083200000000i64},
            "currency_id":{"some":[13]},"amount_total":"105.50"
        }),
        "purchase-orders" => json!({
            "name":"PO-008","state":"Purchase","date_planned":"2026-12-05T13:00:00+02:00",
            "currencyId":14,"amount_tax":"12.3400","receipt_status":"Pending"
        }),
        "fleet-vehicles" => json!({"name":"Unit 3","license_plate":"TEST3","odometer_km":123456}),
        "subscriptions" => json!({
            "code":"SUB-011","description":"Office support","plan_id":RECORD,
            "recurring_next_date":"2026-12-10","recurring_total":"44.5000","currency_id":13,
            "is_trial":false,"health":"at_risk"
        }),
        "stock-pickings" => json!({
            "name":"WH/OUT/12","state":"assigned","picking_code":{"some":["outgoing"]},
            "location_id":23,"location_dest_id":24,"is_return":false
        }),
        "stock-locations" => json!({
            "name":"Receiving","complete_name":"Warehouse/Receiving","usage":"internal",
            "location_id":{"none":[]},
        }),
        _ => panic!("Unexpected catalog resource {resource}"),
    };
    row["id"] = json!(RECORD.to_string());
    row["organizationId"] = json!(ORGANIZATION);
    if resource != "products" {
        row["companyId"] = json!({"some": [COMPANY.to_string()]});
    }
    row
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DetailQuery {
    company_id: u64,
    include_relations: bool,
}

async fn detail(
    Path((resource, id)): Path<(String, u64)>,
    State(fixture): State<Fixture>,
    Query(query): Query<DetailQuery>,
    headers: HeaderMap,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer fixture");
    assert_eq!(id, RECORD);
    assert_eq!(query.company_id, COMPANY);
    assert!(query.include_relations);
    let mode = fixture.mode();
    if mode == Mode::Denied {
        return StatusCode::FORBIDDEN.into_response();
    }
    if mode == Mode::Wait {
        fixture.waiting.add_permits(1);
        fixture.release.acquire().await.unwrap().forget();
    }
    let mut row = record(&resource);
    if resource == "stock-pickings" {
        row["scheduled_date"] = json!({"some":["2026-12-06"]});
    }
    match mode {
        Mode::WrongRecord => row["id"] = json!(22),
        Mode::ForeignCompany => row["companyId"] = json!(OTHER_COMPANY),
        Mode::ForeignOrganization => row["organizationId"] = json!(8),
        Mode::MissingCompany => {
            row.as_object_mut().unwrap().remove("companyId");
        }
        Mode::SharedContact => row["companyId"] = json!({"none": []}),
        _ => {}
    }
    let mut child = json!({"id": 21,"organization_id": ORGANIZATION,"company_id": COMPANY});
    if mode == Mode::ForeignChild {
        child["company_id"] = json!(OTHER_COMPANY);
    }
    let parent_id = if mode == Mode::WrongParent { 22 } else { id };
    let relations = match resource.as_str() {
        "sale-orders" => {
            child["order_id"] = json!({"some": [parent_id]});
            child["name"] = json!("Office tools");
            child["product_uom_qty"] = json!("1.500");
            json!({"lines": relation_rows(mode, child)})
        }
        "purchase-orders" => {
            child["orderId"] = json!(parent_id);
            child["product_qty"] = json!("2.00");
            child["product_id"] = json!(RECORD);
            json!({"lines": relation_rows(mode, child)})
        }
        "fleet-vehicles" => {
            child["vehicle_id"] = json!(parent_id);
            child["serviced_at"] = json!("2026-12-05");
            child["provider"] = json!("Test shop");
            child["currencyId"] = json!(13);
            json!({"inspections":[],"service_records":relation_rows(mode, child)})
        }
        "subscriptions" => {
            child["subscription_id"] = json!(parent_id);
            child["name"] = json!("Office support line");
            child["price_subtotal"] = json!("44.5000");
            child["currency_id"] = json!(13);
            json!({"lines": relation_rows(mode, child)})
        }
        "stock-pickings" => {
            child["picking_id"] = json!({"some":[parent_id]});
            child["reference"] = json!("Move A");
            child["quantity_done"] = json!("1.25");
            json!({"moves": relation_rows(mode, child)})
        }
        "stock-locations" => {
            child["location_id"] = json!(parent_id);
            child["product_id"] = json!(RECORD);
            child["reserved_quantity"] = json!("0.00");
            json!({"quants": relation_rows(mode, child)})
        }
        _ => json!({}),
    };
    Json(json!({"data":row,"relations":relations})).into_response()
}

fn relation_rows(mode: Mode, child: Value) -> Vec<Value> {
    if mode == Mode::EmptyRelations {
        Vec::new()
    } else {
        vec![child]
    }
}

#[tokio::test]
async fn each_catalog_uses_scoped_lists_and_authoritative_exact_details() {
    let (_, client) = Fixture::start().await;
    for kind in Kind::ALL {
        let list = client.load_catalog(kind).await.unwrap();
        assert!(client.is_current(list.scope));
        assert_eq!(list.data.records.len(), 1);
        assert_eq!(list.data.records[0].id, RECORD);
        assert_eq!(list.data.scope_withheld, kind != Kind::Products);
        let detail = client.load_catalog_detail(kind, RECORD).await.unwrap();
        assert!(client.is_current(detail.scope));
        assert_eq!(detail.data.record.id, RECORD);
        assert_eq!(detail.data.relations.len(), kind.relation_kinds().len());
    }
}

#[tokio::test]
async fn canonical_projections_preserve_values_masks_and_precise_ids() {
    let (_, client) = Fixture::start().await;
    let products = client.load_catalog(Kind::Products).await.unwrap().data;
    let product = &products.records[0];
    assert_eq!(product.value(Field::Code), Some(&V::Text("TRV".into())));
    assert_eq!(
        product.value(Field::SalePrice),
        Some(&V::Decimal("9007199254740993.75".into()))
    );
    assert_eq!(
        product.value(Field::StandardPrice),
        Some(&V::Decimal("2500.0000".into()))
    );
    assert_eq!(
        product.value(Field::ProductType),
        Some(&V::Status("Service".into()))
    );
    assert_eq!(product.value(Field::CanBeExpensed), Some(&V::Flag(false)));
    assert_eq!(product.value(Field::Active), None);

    let contacts = client.load_catalog(Kind::Contacts).await.unwrap().data;
    let contact = &contacts.records[0];
    assert_eq!(
        contact.value(Field::Email),
        Some(&V::Text("desk@example.test".into()))
    );
    assert_eq!(contact.value(Field::Phone), None);

    let sales = client.load_catalog(Kind::SalesOrders).await.unwrap().data;
    let order = &sales.records[0];
    assert_eq!(
        order.value(Field::Reference),
        Some(&V::Text("SO-007".into()))
    );
    assert_eq!(order.value(Field::PartnerId), Some(&V::Id(RECORD)));
    assert_eq!(
        order.value(Field::CurrencyCode),
        Some(&V::Text("RWF".into()))
    );
    assert_eq!(
        order.value(Field::OrderDate),
        Some(&V::Date("2026-12-01".into()))
    );
    assert_eq!(order.value(Field::State), Some(&V::Status("Sale".into())));

    let purchases = client
        .load_catalog(Kind::PurchaseOrders)
        .await
        .unwrap()
        .data;
    let order = &purchases.records[0];
    assert_eq!(
        order.value(Field::Reference),
        Some(&V::Text("PO-008".into()))
    );
    assert_eq!(order.value(Field::CurrencyId), Some(&V::Id(14)));
    assert_eq!(order.value(Field::CurrencyCode), None);
    assert_eq!(
        order.value(Field::PlannedDate),
        Some(&V::Date("2026-12-05".into()))
    );
}

#[tokio::test]
async fn contradictory_scope_and_denials_fail_closed() {
    let (fixture, client) = Fixture::start().await;
    for mode in [Mode::ForeignOrganization, Mode::Duplicate] {
        fixture.set_mode(mode);
        assert_eq!(
            client.load_catalog(Kind::SalesOrders).await.unwrap_err(),
            ClientError::InvalidResponse
        );
    }
    for mode in [
        Mode::WrongRecord,
        Mode::ForeignCompany,
        Mode::ForeignOrganization,
        Mode::MissingCompany,
    ] {
        fixture.set_mode(mode);
        assert_eq!(
            client
                .load_catalog_detail(Kind::SalesOrders, RECORD)
                .await
                .unwrap_err(),
            ClientError::InvalidResponse
        );
    }
    fixture.set_mode(Mode::MissingCompany);
    assert_eq!(
        client
            .load_catalog_detail(Kind::Contacts, RECORD)
            .await
            .unwrap_err(),
        ClientError::InvalidResponse
    );
    fixture.set_mode(Mode::SharedContact);
    assert_eq!(
        client
            .load_catalog_detail(Kind::Contacts, RECORD)
            .await
            .unwrap()
            .data
            .record
            .id,
        RECORD
    );
    fixture.set_mode(Mode::Denied);
    assert_eq!(
        client.load_catalog(Kind::SalesOrders).await.unwrap_err(),
        ClientError::Denied
    );
    assert_eq!(
        client
            .load_catalog_detail(Kind::SalesOrders, RECORD)
            .await
            .unwrap_err(),
        ClientError::Denied
    );
    assert_eq!(
        client
            .load_catalog_detail(Kind::SalesOrders, 0)
            .await
            .unwrap_err(),
        ClientError::InvalidRecordId
    );
}

#[tokio::test]
async fn relation_rows_are_verified_and_missing_relations_remain_distinct_from_empty() {
    let (fixture, client) = Fixture::start().await;
    let sales = client
        .load_catalog_detail(Kind::SalesOrders, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(sales.relations[0].kind, Relation::OrderLines);
    assert_eq!(
        sales.relations[0].records[0].value(Field::Quantity),
        Some(&V::Decimal("1.500".into()))
    );
    let purchases = client
        .load_catalog_detail(Kind::PurchaseOrders, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(
        purchases.relations[0].records[0].value(Field::ProductId),
        Some(&V::Id(RECORD))
    );
    let fleet = client
        .load_catalog_detail(Kind::FleetVehicles, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(fleet.relations[0].kind, Relation::Inspections);
    assert!(fleet.relations[0].records.is_empty());
    assert_eq!(fleet.relations[1].kind, Relation::ServiceRecords);
    assert_eq!(
        fleet.relations[1].records[0].value(Field::CurrencyCode),
        Some(&V::Text("RWF".into()))
    );
    for mode in [Mode::WrongParent, Mode::ForeignChild] {
        fixture.set_mode(mode);
        let detail = client
            .load_catalog_detail(Kind::SalesOrders, RECORD)
            .await
            .unwrap()
            .data;
        assert!(detail.relations.is_empty());
        assert_eq!(detail.record.id, RECORD);
    }
    fixture.set_mode(Mode::EmptyRelations);
    let sales = client
        .load_catalog_detail(Kind::SalesOrders, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(sales.relations.len(), 1);
    assert!(sales.relations[0].records.is_empty());
}

#[tokio::test]
async fn catalog_detail_finishing_after_company_switch_is_stale() {
    let (fixture, client) = Fixture::start().await;
    fixture.set_mode(Mode::Wait);
    let load = {
        let client = client.clone();
        tokio::spawn(async move { client.load_catalog_detail(Kind::SalesOrders, RECORD).await })
    };
    tokio::time::timeout(Duration::from_secs(3), fixture.waiting.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    client.select_company(OTHER_COMPANY).unwrap();
    fixture.release.add_permits(1);
    assert_eq!(load.await.unwrap().unwrap_err(), ClientError::Stale);
}

#[tokio::test]
async fn subscription_and_warehouse_views_project_authorized_fields() {
    let (fixture, client) = Fixture::start().await;
    let subscriptions = client.load_catalog(Kind::Subscriptions).await.unwrap().data;
    let subscription = &subscriptions.records[0];
    assert_eq!(
        subscription.value(Field::RecurringTotal),
        Some(&V::Decimal("44.5000".into()))
    );
    assert_eq!(subscription.value(Field::PlanId), Some(&V::Id(RECORD)));
    let subscription = client
        .load_catalog_detail(Kind::Subscriptions, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(subscription.relations[0].kind, Relation::SubscriptionLines);
    assert_eq!(
        subscription.relations[0].records[0].value(Field::CurrencyCode),
        Some(&V::Text("RWF".into()))
    );
    let transfers = client
        .load_catalog(Kind::StockTransfers)
        .await
        .unwrap()
        .data;
    assert_eq!(transfers.records[0].value(Field::ScheduledDate), None);
    let transfer = client
        .load_catalog_detail(Kind::StockTransfers, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(
        transfer.record.value(Field::ScheduledDate),
        Some(&V::Date("2026-12-06".into()))
    );
    assert_eq!(transfer.relations[0].kind, Relation::StockMoves);
    assert_eq!(
        transfer.relations[0].records[0].value(Field::QuantityDone),
        Some(&V::Decimal("1.25".into()))
    );
    let location = client
        .load_catalog_detail(Kind::StockLocations, RECORD)
        .await
        .unwrap()
        .data;
    assert_eq!(
        location.record.value(Field::CompleteName),
        Some(&V::Text("Warehouse/Receiving".into()))
    );
    assert_eq!(location.record.value(Field::ParentLocationId), None);
    assert_eq!(location.relations[0].kind, Relation::StockQuants);
    assert_eq!(
        location.relations[0].records[0].value(Field::ReservedQuantity),
        Some(&V::Decimal("0.00".into()))
    );
    fixture.set_mode(Mode::SharedContact);
    assert_eq!(
        client
            .load_catalog_detail(Kind::StockLocations, RECORD)
            .await
            .unwrap_err(),
        ClientError::InvalidResponse
    );
}
