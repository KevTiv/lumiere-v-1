//! Read-only Alpha catalog adapters. Resource names and projected fields come
//! from the #507 application contract, including separately authorized detail
//! relations.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, NaiveDate};
use serde::Deserialize;
use serde_json::Value;

use crate::wire::{Data, aliased, row_id};
use crate::{ClientError, DesktopClient, Scoped};

/// Record collections with a verified list and authoritative detail endpoint.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CatalogKind {
    Products,
    Contacts,
    SalesOrders,
    PurchaseOrders,
    FleetVehicles,
    Subscriptions,
    StockTransfers,
    StockLocations,
}

impl CatalogKind {
    pub const ALL: [Self; 8] = [
        Self::Products,
        Self::Contacts,
        Self::SalesOrders,
        Self::PurchaseOrders,
        Self::FleetVehicles,
        Self::Subscriptions,
        Self::StockTransfers,
        Self::StockLocations,
    ];

    pub fn resource(self) -> &'static str {
        self.descriptor().resource
    }

    pub fn permission_resource(self) -> &'static str {
        self.descriptor().permission
    }

    pub fn module_permission(self) -> Option<&'static str> {
        self.descriptor().module_permission
    }

    pub fn label(self) -> &'static str {
        self.descriptor().label
    }

    pub fn title(self) -> &'static str {
        self.descriptor().title
    }

    /// The API may withhold a relation entirely if it cannot return a complete
    /// authorized collection.
    pub fn relation_kinds(self) -> &'static [CatalogRelationKind] {
        match self {
            Self::SalesOrders | Self::PurchaseOrders => &[CatalogRelationKind::OrderLines],
            Self::FleetVehicles => &[
                CatalogRelationKind::Inspections,
                CatalogRelationKind::ServiceRecords,
            ],
            Self::Subscriptions => &[CatalogRelationKind::SubscriptionLines],
            Self::StockTransfers => &[CatalogRelationKind::StockMoves],
            Self::StockLocations => &[CatalogRelationKind::StockQuants],
            _ => &[],
        }
    }

    fn descriptor(self) -> Descriptor {
        match self {
            Self::Products => Descriptor {
                resource: "products",
                permission: "product",
                module_permission: Some("module:inventory"),
                label: "Products",
                title: "Products",
                company_scope: CompanyScope::Organization,
                fields: PRODUCTS,
            },
            Self::Contacts => Descriptor {
                resource: "contacts",
                permission: "contact",
                module_permission: Some("module:crm"),
                label: "CRM",
                title: "Contacts",
                company_scope: CompanyScope::OptionalCompanyDetail,
                fields: CONTACTS,
            },
            Self::SalesOrders => Descriptor {
                resource: "sale-orders",
                permission: "sale_order",
                module_permission: Some("module:sales"),
                label: "Sales",
                title: "Sales orders",
                company_scope: CompanyScope::Company,
                fields: SALES,
            },
            Self::PurchaseOrders => Descriptor {
                resource: "purchase-orders",
                permission: "purchase_order",
                module_permission: Some("module:purchasing"),
                label: "Purchasing",
                title: "Purchase orders",
                company_scope: CompanyScope::Company,
                fields: PURCHASES,
            },
            Self::FleetVehicles => Descriptor {
                resource: "fleet-vehicles",
                permission: "fleet_vehicle",
                module_permission: Some("module:fleet"),
                label: "Fleet",
                title: "Fleet vehicles",
                company_scope: CompanyScope::Company,
                fields: FLEET,
            },
            Self::Subscriptions => Descriptor {
                resource: "subscriptions",
                permission: "subscription",
                module_permission: Some("module:subscriptions"),
                label: "Subscriptions",
                title: "Subscriptions",
                company_scope: CompanyScope::Company,
                fields: SUBSCRIPTIONS,
            },
            Self::StockTransfers => Descriptor {
                resource: "stock-pickings",
                permission: "stock_picking",
                module_permission: Some("module:inventory"),
                label: "Warehouse",
                title: "Stock transfers",
                company_scope: CompanyScope::Company,
                fields: STOCK_TRANSFERS,
            },
            Self::StockLocations => Descriptor {
                resource: "stock-locations",
                permission: "stock_location",
                module_permission: Some("module:inventory"),
                label: "Warehouse locations",
                title: "Warehouse locations",
                company_scope: CompanyScope::Company,
                fields: STOCK_LOCATIONS,
            },
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum CatalogField {
    Name,
    Code,
    CategoryId,
    SalePrice,
    StandardPrice,
    Active,
    ProductType,
    Barcode,
    CanBeExpensed,
    SaleOk,
    PurchaseOk,
    Email,
    Phone,
    City,
    Street,
    CountryCode,
    Website,
    IsCustomer,
    IsVendor,
    Reference,
    Origin,
    State,
    PartnerId,
    CurrencyId,
    CurrencyCode,
    OrderDate,
    PlannedDate,
    ValidityDate,
    Untaxed,
    Tax,
    Total,
    InvoiceStatus,
    ReceiptStatus,
    LicensePlate,
    DriverName,
    VehicleType,
    Odometer,
    ProductId,
    Quantity,
    UnitPrice,
    Subtotal,
    QuantityReceived,
    QuantityDelivered,
    QuantityInvoiced,
    Date,
    Outcome,
    Provider,
    ServiceTypeId,
    Cost,
    AccountingMoveId,
    Description,
    PlanId,
    NextInvoiceDate,
    StartDate,
    RecurringTotal,
    RecurringMrr,
    PaymentMode,
    IsTrial,
    Health,
    PickingCode,
    ScheduledDate,
    CompletedDate,
    SourceLocationId,
    DestinationLocationId,
    IsReturn,
    Usage,
    ParentLocationId,
    ReservedQuantity,
    AvailableQuantity,
    QuantityDone,
    Notes,
    PartnerReference,
    CompleteName,
}

/// Values retain identifiers and decimal text without a floating-point
/// conversion. An unavailable or field-masked projection is absent.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CatalogValue {
    Text(String),
    Decimal(String),
    Date(String),
    Status(String),
    Id(u64),
    Flag(bool),
}

#[derive(Clone, Debug)]
pub struct CatalogRecord {
    pub id: u64,
    values: BTreeMap<CatalogField, CatalogValue>,
}

impl CatalogRecord {
    pub fn value(&self, field: CatalogField) -> Option<&CatalogValue> {
        self.values.get(&field)
    }
}

#[derive(Clone, Debug)]
pub struct CatalogSnapshot {
    pub records: Vec<CatalogRecord>,
    /// Some list rows omitted the company needed to verify their visibility.
    pub scope_withheld: bool,
}

#[derive(Clone, Debug)]
pub struct CatalogDetail {
    pub record: CatalogRecord,
    pub relations: Vec<CatalogRelation>,
}

#[derive(Clone, Debug)]
pub struct CatalogRelation {
    pub kind: CatalogRelationKind,
    pub records: Vec<CatalogRecord>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CatalogRelationKind {
    OrderLines,
    Inspections,
    ServiceRecords,
    SubscriptionLines,
    StockMoves,
    StockQuants,
}

impl CatalogRelationKind {
    fn wire_key(self) -> &'static str {
        match self {
            Self::OrderLines | Self::SubscriptionLines => "lines",
            Self::Inspections => "inspections",
            Self::ServiceRecords => "service_records",
            Self::StockMoves => "moves",
            Self::StockQuants => "quants",
        }
    }

    fn parent_field(self) -> (&'static str, &'static str) {
        match self {
            Self::OrderLines => ("orderId", "order_id"),
            Self::Inspections | Self::ServiceRecords => ("vehicleId", "vehicle_id"),
            Self::SubscriptionLines => ("subscriptionId", "subscription_id"),
            Self::StockMoves => ("pickingId", "picking_id"),
            Self::StockQuants => ("locationId", "location_id"),
        }
    }

    fn fields(self, parent: CatalogKind) -> &'static [Field] {
        match self {
            Self::OrderLines if parent == CatalogKind::SalesOrders => SALE_LINES,
            Self::OrderLines => PURCHASE_LINES,
            Self::Inspections => INSPECTIONS,
            Self::ServiceRecords => SERVICE_RECORDS,
            Self::SubscriptionLines => SUBSCRIPTION_LINES,
            Self::StockMoves => STOCK_MOVES,
            Self::StockQuants => STOCK_QUANTS,
        }
    }
}

struct Descriptor {
    resource: &'static str,
    permission: &'static str,
    module_permission: Option<&'static str>,
    label: &'static str,
    title: &'static str,
    company_scope: CompanyScope,
    fields: &'static [Field],
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum CompanyScope {
    Organization,
    Company,
    OptionalCompanyDetail,
}

#[derive(Deserialize)]
struct DetailResponse {
    data: Value,
    #[serde(default)]
    relations: Value,
}

impl DesktopClient {
    pub async fn load_catalog(
        &self,
        kind: CatalogKind,
    ) -> Result<Scoped<CatalogSnapshot>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let org_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let descriptor = kind.descriptor();
        let path = format!("/api/query/{}", descriptor.resource);
        let parameters = [
            ("organizationId", org_id.to_string()),
            ("companyId", company_id.to_string()),
        ];
        let result = tokio::try_join!(
            self.get::<Data<Vec<Value>>>(&bearer, &path, &parameters),
            self.catalog_currency_codes(kind, &bearer, org_id, company_id),
        )
        .and_then(|(response, currencies)| {
            decode_list(response.data, &descriptor, org_id, company_id, &currencies)
        });
        self.finish_read(session.scope, result)
    }

    pub async fn load_catalog_detail(
        &self,
        kind: CatalogKind,
        id: u64,
    ) -> Result<Scoped<CatalogDetail>, ClientError> {
        if id == 0 {
            return Err(ClientError::InvalidRecordId);
        }

        let (bearer, session) = self.request_session()?;
        let org_id = session.organization_id;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let path = format!("/api/authoritative/{}/{id}", kind.resource());
        let parameters = [
            ("companyId", company_id.to_string()),
            ("includeRelations", "true".into()),
        ];
        let result = tokio::try_join!(
            self.get::<DetailResponse>(&bearer, &path, &parameters),
            self.catalog_currency_codes(kind, &bearer, org_id, company_id),
        )
        .and_then(|(response, currencies)| {
            decode_detail(response, kind, org_id, company_id, id, &currencies)
        });
        self.finish_read(session.scope, result)
    }

    async fn catalog_currency_codes(
        &self,
        kind: CatalogKind,
        bearer: &str,
        org_id: u64,
        company_id: u64,
    ) -> Result<HashMap<u64, String>, ClientError> {
        match kind {
            CatalogKind::SalesOrders
            | CatalogKind::PurchaseOrders
            | CatalogKind::FleetVehicles
            | CatalogKind::Subscriptions => self.currency_codes(bearer, org_id, company_id).await,
            _ => Ok(HashMap::new()),
        }
    }
}

fn decode_list(
    rows: Vec<Value>,
    descriptor: &Descriptor,
    org_id: u64,
    company_id: u64,
    currencies: &HashMap<u64, String>,
) -> Result<CatalogSnapshot, ClientError> {
    let mut snapshot = CatalogSnapshot {
        records: Vec::new(),
        scope_withheld: false,
    };
    let mut ids = HashSet::new();
    for row in rows {
        if row_id(&row, "organizationId", "organization_id")? != Some(org_id) {
            return Err(ClientError::InvalidResponse);
        }

        // Some list routes return organization-wide records. The native list
        // narrows company-owned collections to the current company.
        let projected_company = aliased(&row, "companyId", "company_id")?;
        if descriptor.company_scope != CompanyScope::Organization && projected_company.is_none() {
            snapshot.scope_withheld = true;
            continue;
        }
        let row_company_id = row_id(&row, "companyId", "company_id")?;
        if row_company_id.is_some_and(|id| id != company_id)
            || (descriptor.company_scope != CompanyScope::Organization && row_company_id.is_none())
        {
            continue;
        }

        let record = decode_record(&row, descriptor.fields, currencies)?;
        if !ids.insert(record.id) {
            return Err(ClientError::InvalidResponse);
        }
        snapshot.records.push(record);
    }
    Ok(snapshot)
}

fn decode_detail(
    response: DetailResponse,
    kind: CatalogKind,
    org_id: u64,
    company_id: u64,
    id: u64,
    currencies: &HashMap<u64, String>,
) -> Result<CatalogDetail, ClientError> {
    let descriptor = kind.descriptor();
    let record = decode_record(&response.data, descriptor.fields, currencies)?;
    if record.id != id
        || !detail_scope_matches(&response.data, descriptor.company_scope, org_id, company_id)?
    {
        return Err(ClientError::InvalidResponse);
    }

    let relations = kind
        .relation_kinds()
        .iter()
        .copied()
        .filter_map(|relation| {
            let rows = response.relations.get(relation.wire_key())?.as_array()?;
            // A partial or contradictory child collection is unavailable,
            // while independently authorized parent fields remain available.
            let records =
                decode_relation(rows, kind, relation, org_id, company_id, id, currencies).ok()?;
            Some(CatalogRelation {
                kind: relation,
                records,
            })
        })
        .collect();
    Ok(CatalogDetail { record, relations })
}

fn detail_scope_matches(
    row: &Value,
    scope: CompanyScope,
    org_id: u64,
    company_id: u64,
) -> Result<bool, ClientError> {
    if row_id(row, "organizationId", "organization_id")? != Some(org_id) {
        return Ok(false);
    }
    let row_company = row_id(row, "companyId", "company_id")?;
    Ok(match scope {
        CompanyScope::Organization => row_company.is_none_or(|id| id == company_id),
        CompanyScope::Company => row_company == Some(company_id),
        CompanyScope::OptionalCompanyDetail => {
            aliased(row, "companyId", "company_id")?.is_some()
                && row_company.is_none_or(|id| id == company_id)
        }
    })
}

fn decode_relation(
    rows: &[Value],
    parent: CatalogKind,
    relation: CatalogRelationKind,
    org_id: u64,
    company_id: u64,
    parent_id: u64,
    currencies: &HashMap<u64, String>,
) -> Result<Vec<CatalogRecord>, ClientError> {
    // Match the server's completeness contract for related records.
    const MAX_RELATION_ROWS: usize = 20;
    if rows.len() > MAX_RELATION_ROWS {
        return Err(ClientError::InvalidResponse);
    }

    let (parent_camel, parent_snake) = relation.parent_field();
    let mut ids = HashSet::new();
    rows.iter()
        .map(|row| {
            if !detail_scope_matches(row, CompanyScope::Company, org_id, company_id)?
                || row_id(row, parent_camel, parent_snake)? != Some(parent_id)
            {
                return Err(ClientError::InvalidResponse);
            }
            let record = decode_record(row, relation.fields(parent), currencies)?;
            if !ids.insert(record.id) {
                return Err(ClientError::InvalidResponse);
            }
            Ok(record)
        })
        .collect()
}

fn decode_record(
    row: &Value,
    fields: &[Field],
    currencies: &HashMap<u64, String>,
) -> Result<CatalogRecord, ClientError> {
    let id = row_id(row, "id", "id")?.ok_or(ClientError::InvalidResponse)?;
    let mut values = BTreeMap::new();
    for field in fields {
        if let Some(value) = field.decode(row)? {
            values.insert(field.key, value);
        }
    }
    if let Some(CatalogValue::Id(id)) = values.get(&CatalogField::CurrencyId)
        && let Some(code) = currencies.get(id)
    {
        values.insert(CatalogField::CurrencyCode, CatalogValue::Text(code.clone()));
    }
    Ok(CatalogRecord { id, values })
}

#[derive(Clone, Copy)]
enum FieldKind {
    Text,
    Decimal,
    Date,
    Status,
    Id,
    Flag,
}

struct Field {
    key: CatalogField,
    camel: &'static str,
    snake: &'static str,
    kind: FieldKind,
}

impl Field {
    fn decode(&self, record: &Value) -> Result<Option<CatalogValue>, ClientError> {
        if let FieldKind::Id = self.kind {
            return row_id(record, self.camel, self.snake).map(|id| id.map(CatalogValue::Id));
        }
        let Some(value) = aliased(record, self.camel, self.snake)?.and_then(unwrap_option) else {
            return Ok(None);
        };
        Ok(match self.kind {
            FieldKind::Text => value
                .as_str()
                .filter(|text| !text.trim().is_empty())
                .map(|text| CatalogValue::Text(text.into())),
            FieldKind::Decimal => decimal(value).map(CatalogValue::Decimal),
            FieldKind::Date => date(value).map(CatalogValue::Date),
            FieldKind::Status => status(value).map(|tag| CatalogValue::Status(tag.into())),
            FieldKind::Flag => value.as_bool().map(CatalogValue::Flag),
            FieldKind::Id => None,
        })
    }
}

const fn field(
    key: CatalogField,
    camel: &'static str,
    snake: &'static str,
    kind: FieldKind,
) -> Field {
    Field {
        key,
        camel,
        snake,
        kind,
    }
}

fn unwrap_option(value: &Value) -> Option<&Value> {
    if value.is_null() || value.get("none").is_some() || value.get("None").is_some() {
        return None;
    }
    if let Some(some) = value.get("some").or_else(|| value.get("Some")) {
        return match some.as_array() {
            Some(items) if items.len() == 1 => Some(&items[0]),
            Some(_) => None,
            None => Some(some),
        };
    }
    Some(value)
}

fn decimal(value: &Value) -> Option<String> {
    match value {
        Value::Number(number) => Some(number.to_string()),
        Value::String(number)
            if number.trim() == number
                && serde_json::from_str::<serde_json::Number>(number).is_ok() =>
        {
            Some(number.clone())
        }
        _ => None,
    }
}

fn date(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        if NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok_and(|date| date.to_string() == text) {
            return Some(text.into());
        }
        if let Ok(timestamp) = DateTime::parse_from_rfc3339(text) {
            return Some(timestamp.date_naive().to_string());
        }
    }
    let wire = value
        .get("microsSinceUnixEpoch")
        .or_else(|| value.get("__timestamp_micros_since_unix_epoch__"))
        .unwrap_or(value);
    wire.as_i64()
        .or_else(|| wire.as_str()?.parse().ok())
        .and_then(DateTime::from_timestamp_micros)
        .map(|timestamp| timestamp.date_naive().to_string())
}

fn status(value: &Value) -> Option<&str> {
    let tag = value
        .as_str()
        .or_else(|| value.get("tag").and_then(Value::as_str))
        .or_else(|| {
            let object = value.as_object()?;
            if object.len() == 1 {
                object.keys().next().map(String::as_str)
            } else {
                None
            }
        });
    tag.filter(|tag| !tag.trim().is_empty())
}

use CatalogField as F;
use FieldKind as K;

const PRODUCTS: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::Code, "defaultCode", "default_code", K::Text),
    field(F::CategoryId, "categId", "categ_id", K::Id),
    field(F::SalePrice, "listPrice", "list_price", K::Decimal),
    field(
        F::StandardPrice,
        "standardPrice",
        "standard_price",
        K::Decimal,
    ),
    field(F::Active, "active", "active", K::Flag),
    field(F::ProductType, "type", "type", K::Status),
    field(F::Barcode, "barcode", "barcode", K::Text),
    field(
        F::CanBeExpensed,
        "canBeExpensed",
        "can_be_expensed",
        K::Flag,
    ),
    field(F::SaleOk, "saleOk", "sale_ok", K::Flag),
    field(F::PurchaseOk, "purchaseOk", "purchase_ok", K::Flag),
];

const CONTACTS: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::Email, "email", "email", K::Text),
    field(F::Phone, "phone", "phone", K::Text),
    field(F::City, "city", "city", K::Text),
    field(F::Street, "street", "street", K::Text),
    field(F::CountryCode, "countryCode", "country_code", K::Text),
    field(F::Website, "website", "website", K::Text),
    field(F::IsCustomer, "isCustomer", "is_customer", K::Flag),
    field(F::IsVendor, "isVendor", "is_vendor", K::Flag),
];

const SALES: &[Field] = &[
    field(F::Reference, "reference", "reference", K::Text),
    field(F::Origin, "origin", "origin", K::Text),
    field(
        F::PartnerReference,
        "clientOrderRef",
        "client_order_ref",
        K::Text,
    ),
    field(F::Notes, "note", "note", K::Text),
    field(F::State, "state", "state", K::Status),
    field(F::PartnerId, "partnerId", "partner_id", K::Id),
    field(F::CurrencyId, "currencyId", "currency_id", K::Id),
    field(F::OrderDate, "dateOrder", "date_order", K::Date),
    field(F::ValidityDate, "validityDate", "validity_date", K::Date),
    field(F::Untaxed, "amountUntaxed", "amount_untaxed", K::Decimal),
    field(F::Tax, "amountTax", "amount_tax", K::Decimal),
    field(F::Total, "amountTotal", "amount_total", K::Decimal),
    field(
        F::InvoiceStatus,
        "invoiceStatus",
        "invoice_status",
        K::Status,
    ),
];

const PURCHASES: &[Field] = &[
    field(F::Reference, "name", "name", K::Text),
    field(F::Origin, "origin", "origin", K::Text),
    field(F::PartnerReference, "partnerRef", "partner_ref", K::Text),
    field(F::Notes, "notes", "notes", K::Text),
    field(F::State, "state", "state", K::Status),
    field(F::PartnerId, "partnerId", "partner_id", K::Id),
    field(F::CurrencyId, "currencyId", "currency_id", K::Id),
    field(F::OrderDate, "dateOrder", "date_order", K::Date),
    field(F::PlannedDate, "datePlanned", "date_planned", K::Date),
    field(F::Untaxed, "amountUntaxed", "amount_untaxed", K::Decimal),
    field(F::Tax, "amountTax", "amount_tax", K::Decimal),
    field(F::Total, "amountTotal", "amount_total", K::Decimal),
    field(
        F::InvoiceStatus,
        "invoiceStatus",
        "invoice_status",
        K::Status,
    ),
    field(
        F::ReceiptStatus,
        "receiptStatus",
        "receipt_status",
        K::Status,
    ),
];

const FLEET: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::LicensePlate, "licensePlate", "license_plate", K::Text),
    field(F::DriverName, "driverName", "driver_name", K::Text),
    field(F::State, "status", "status", K::Status),
    field(F::VehicleType, "vehicleType", "vehicle_type", K::Status),
    field(F::Odometer, "odometerKm", "odometer_km", K::Decimal),
];

const SALE_LINES: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::ProductId, "productId", "product_id", K::Id),
    field(F::Quantity, "productUomQty", "product_uom_qty", K::Decimal),
    field(F::UnitPrice, "priceUnit", "price_unit", K::Decimal),
    field(F::Subtotal, "priceSubtotal", "price_subtotal", K::Decimal),
    field(
        F::QuantityDelivered,
        "qtyDelivered",
        "qty_delivered",
        K::Decimal,
    ),
    field(
        F::QuantityInvoiced,
        "qtyInvoiced",
        "qty_invoiced",
        K::Decimal,
    ),
    field(
        F::InvoiceStatus,
        "invoiceStatus",
        "invoice_status",
        K::Status,
    ),
];

const PURCHASE_LINES: &[Field] = &[
    field(F::ProductId, "productId", "product_id", K::Id),
    field(F::Quantity, "productQty", "product_qty", K::Decimal),
    field(F::UnitPrice, "priceUnit", "price_unit", K::Decimal),
    field(F::Subtotal, "priceSubtotal", "price_subtotal", K::Decimal),
    field(F::CurrencyId, "currencyId", "currency_id", K::Id),
    field(
        F::QuantityReceived,
        "qtyReceived",
        "qty_received",
        K::Decimal,
    ),
    field(
        F::QuantityInvoiced,
        "qtyInvoiced",
        "qty_invoiced",
        K::Decimal,
    ),
    field(F::State, "state", "state", K::Status),
    field(F::PlannedDate, "datePlanned", "date_planned", K::Date),
];

const INSPECTIONS: &[Field] = &[
    field(F::Date, "inspectedAt", "inspected_at", K::Date),
    field(F::Outcome, "outcome", "outcome", K::Status),
    field(F::Odometer, "odometerKm", "odometer_km", K::Decimal),
    field(F::Notes, "notes", "notes", K::Text),
];

const SERVICE_RECORDS: &[Field] = &[
    field(F::Date, "servicedAt", "serviced_at", K::Date),
    field(F::Provider, "provider", "provider", K::Text),
    field(F::ServiceTypeId, "serviceTypeId", "service_type_id", K::Id),
    field(F::Odometer, "odometerKm", "odometer_km", K::Decimal),
    field(F::Cost, "costAmount", "cost_amount", K::Decimal),
    field(F::CurrencyId, "currencyId", "currency_id", K::Id),
    field(
        F::AccountingMoveId,
        "accountMoveId",
        "account_move_id",
        K::Id,
    ),
    field(F::Notes, "notes", "notes", K::Text),
];

const SUBSCRIPTIONS: &[Field] = &[
    field(F::Code, "code", "code", K::Text),
    field(F::Description, "description", "description", K::Text),
    field(F::State, "state", "state", K::Status),
    field(F::PlanId, "planId", "plan_id", K::Id),
    field(F::PartnerId, "partnerId", "partner_id", K::Id),
    field(F::CurrencyId, "currencyId", "currency_id", K::Id),
    field(
        F::NextInvoiceDate,
        "recurringNextDate",
        "recurring_next_date",
        K::Date,
    ),
    field(F::StartDate, "dateStart", "date_start", K::Date),
    field(
        F::RecurringTotal,
        "recurringTotal",
        "recurring_total",
        K::Decimal,
    ),
    field(F::RecurringMrr, "recurringMrr", "recurring_mrr", K::Decimal),
    field(F::PaymentMode, "paymentMode", "payment_mode", K::Status),
    field(F::Active, "isActive", "is_active", K::Flag),
    field(F::IsTrial, "isTrial", "is_trial", K::Flag),
    field(F::Health, "health", "health", K::Status),
];

const STOCK_TRANSFERS: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::Origin, "origin", "origin", K::Text),
    field(F::PartnerId, "partnerId", "partner_id", K::Id),
    field(F::State, "state", "state", K::Status),
    field(F::PickingCode, "pickingCode", "picking_code", K::Status),
    field(F::ScheduledDate, "scheduledDate", "scheduled_date", K::Date),
    field(F::CompletedDate, "dateDone", "date_done", K::Date),
    field(F::SourceLocationId, "locationId", "location_id", K::Id),
    field(
        F::DestinationLocationId,
        "locationDestId",
        "location_dest_id",
        K::Id,
    ),
    field(F::IsReturn, "isReturn", "is_return", K::Flag),
];

const STOCK_LOCATIONS: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::CompleteName, "completeName", "complete_name", K::Text),
    field(F::Usage, "usage", "usage", K::Status),
    field(F::ParentLocationId, "locationId", "location_id", K::Id),
];

const SUBSCRIPTION_LINES: &[Field] = &[
    field(F::Name, "name", "name", K::Text),
    field(F::ProductId, "productId", "product_id", K::Id),
    field(F::Quantity, "productUomQty", "product_uom_qty", K::Decimal),
    field(F::UnitPrice, "priceUnit", "price_unit", K::Decimal),
    field(F::Subtotal, "priceSubtotal", "price_subtotal", K::Decimal),
    field(F::CurrencyId, "currencyId", "currency_id", K::Id),
];

const STOCK_MOVES: &[Field] = &[
    field(F::Reference, "reference", "reference", K::Text),
    field(F::ProductId, "productId", "product_id", K::Id),
    field(F::State, "state", "state", K::Status),
    field(F::Quantity, "productUomQty", "product_uom_qty", K::Decimal),
    field(F::QuantityDone, "quantityDone", "quantity_done", K::Decimal),
    field(F::SourceLocationId, "locationId", "location_id", K::Id),
    field(
        F::DestinationLocationId,
        "locationDestId",
        "location_dest_id",
        K::Id,
    ),
];

const STOCK_QUANTS: &[Field] = &[
    field(F::ProductId, "productId", "product_id", K::Id),
    field(F::Quantity, "quantity", "quantity", K::Decimal),
    field(
        F::ReservedQuantity,
        "reservedQuantity",
        "reserved_quantity",
        K::Decimal,
    ),
    field(
        F::AvailableQuantity,
        "availableQuantity",
        "available_quantity",
        K::Decimal,
    ),
];
