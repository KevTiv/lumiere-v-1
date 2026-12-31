use gpui::{App, ClickEvent, Div, FontWeight, Window, div, prelude::*};
use lumiere_desktop_client::catalog::{
    CatalogDetail, CatalogField, CatalogKind, CatalogRecord, CatalogRelationKind, CatalogValue,
};

use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewBuilder, ViewRow};

use CatalogField as Field;
use ColumnKind::{Date, Money, Status, Text};

const MISSING: &str = "—";

struct FieldView {
    key: Field,
    label: &'static str,
    column: Option<(ColumnKind, f32)>,
}

impl FieldView {
    const fn column(key: Field, label: &'static str, kind: ColumnKind, width: f32) -> Self {
        Self {
            key,
            label,
            column: Some((kind, width)),
        }
    }

    const fn detail(key: Field, label: &'static str) -> Self {
        Self {
            key,
            label,
            column: None,
        }
    }
}

const PRODUCT_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Code, "SKU", Text, 124.),
    FieldView::column(Field::Name, "Name", Text, 228.),
    FieldView::column(Field::ProductType, "Type", Status, 124.),
    FieldView::column(Field::StandardPrice, "Cost", Money, 110.),
    FieldView::column(Field::SaleOk, "Can sell", Text, 90.),
    FieldView::column(Field::PurchaseOk, "Can buy", Text, 88.),
    FieldView::detail(Field::SalePrice, "Sales price"),
    FieldView::detail(Field::Active, "Active"),
    FieldView::detail(Field::Barcode, "Barcode"),
    FieldView::detail(Field::CategoryId, "Category ID"),
    FieldView::detail(Field::CanBeExpensed, "Can be expensed"),
];

const CONTACT_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Name, "Name", Text, 198.),
    FieldView::column(Field::Email, "Email", Text, 222.),
    FieldView::column(Field::Phone, "Phone", Text, 136.),
    FieldView::column(Field::City, "City", Text, 124.),
    FieldView::column(Field::CountryCode, "Country", Text, 100.),
    FieldView::detail(Field::Street, "Street"),
    FieldView::detail(Field::Website, "Website"),
    FieldView::detail(Field::IsCustomer, "Customer"),
    FieldView::detail(Field::IsVendor, "Vendor"),
];

const SALES_ORDER_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Reference, "Order #", Text, 134.),
    FieldView::column(Field::PartnerId, "Customer ID", Text, 118.),
    FieldView::column(Field::State, "Status", Status, 114.),
    FieldView::column(Field::Total, "Total", Money, 116.),
    FieldView::column(Field::CurrencyCode, "Currency", Text, 82.),
    FieldView::column(Field::OrderDate, "Order date", Date, 110.),
    FieldView::column(Field::InvoiceStatus, "Invoicing", Status, 122.),
    FieldView::detail(Field::Origin, "Origin"),
    FieldView::detail(Field::PartnerReference, "Customer reference"),
    FieldView::detail(Field::Notes, "Notes"),
    FieldView::detail(Field::ValidityDate, "Valid until"),
    FieldView::detail(Field::CurrencyId, "Currency ID"),
    FieldView::detail(Field::Untaxed, "Untaxed amount"),
    FieldView::detail(Field::Tax, "Tax"),
];

const PURCHASE_ORDER_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Reference, "Order #", Text, 132.),
    FieldView::column(Field::PartnerId, "Vendor ID", Text, 104.),
    FieldView::column(Field::State, "Status", Status, 114.),
    FieldView::column(Field::OrderDate, "Order date", Date, 110.),
    FieldView::column(Field::PlannedDate, "Expected arrival", Date, 123.),
    FieldView::column(Field::Total, "Total", Money, 116.),
    FieldView::column(Field::CurrencyCode, "Currency", Text, 82.),
    FieldView::column(Field::ReceiptStatus, "Receipt status", Status, 128.),
    FieldView::detail(Field::Origin, "Origin"),
    FieldView::detail(Field::PartnerReference, "Vendor reference"),
    FieldView::detail(Field::Notes, "Notes"),
    FieldView::detail(Field::CurrencyId, "Currency ID"),
    FieldView::detail(Field::Untaxed, "Untaxed amount"),
    FieldView::detail(Field::Tax, "Tax"),
    FieldView::detail(Field::InvoiceStatus, "Invoicing"),
];

const FLEET_VEHICLE_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Name, "Vehicle", Text, 196.),
    FieldView::column(Field::LicensePlate, "License plate", Text, 126.),
    FieldView::column(Field::DriverName, "Driver", Text, 154.),
    FieldView::column(Field::State, "Status", Status, 112.),
    FieldView::column(Field::Odometer, "Odometer (km)", Money, 120.),
    FieldView::column(Field::VehicleType, "Vehicle type", Text, 120.),
];

const SUBSCRIPTION_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Code, "Code", Text, 124.),
    FieldView::column(Field::PartnerId, "Customer ID", Text, 110.),
    FieldView::column(Field::PlanId, "Plan ID", Text, 96.),
    FieldView::column(Field::State, "Status", Status, 110.),
    FieldView::column(Field::Health, "Health", Status, 112.),
    FieldView::column(Field::RecurringMrr, "Monthly recurring", Money, 132.),
    FieldView::column(Field::CurrencyCode, "Currency", Text, 80.),
    FieldView::column(Field::NextInvoiceDate, "Next invoice", Date, 120.),
    FieldView::detail(Field::Description, "Description"),
    FieldView::detail(Field::StartDate, "Start date"),
    FieldView::detail(Field::RecurringTotal, "Recurring total"),
    FieldView::detail(Field::PaymentMode, "Payment mode"),
    FieldView::detail(Field::IsTrial, "Trial"),
    FieldView::detail(Field::CurrencyId, "Currency ID"),
];

const TRANSFER_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Name, "Reference", Text, 138.),
    FieldView::column(Field::PickingCode, "Operation", Status, 118.),
    FieldView::column(Field::SourceLocationId, "Source location ID", Text, 136.),
    FieldView::column(Field::DestinationLocationId, "Destination ID", Text, 132.),
    FieldView::column(Field::State, "Status", Status, 112.),
    FieldView::detail(Field::Origin, "Source document"),
    FieldView::detail(Field::PartnerId, "Contact ID"),
    FieldView::detail(Field::ScheduledDate, "Scheduled"),
    FieldView::detail(Field::CompletedDate, "Completed"),
    FieldView::detail(Field::IsReturn, "Return"),
];

const LOCATION_FIELDS: &[FieldView] = &[
    FieldView::column(Field::CompleteName, "Location", Text, 280.),
    FieldView::column(Field::Usage, "Type", Status, 125.),
    FieldView::detail(Field::Name, "Name"),
    FieldView::detail(Field::ParentLocationId, "Parent location ID"),
];

const SALES_LINE_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Name, "Description", Text, 176.),
    FieldView::column(Field::ProductId, "Product ID", Text, 100.),
    FieldView::column(Field::Quantity, "Ordered", Money, 88.),
    FieldView::column(Field::QuantityDelivered, "Delivered", Money, 88.),
    FieldView::column(Field::QuantityInvoiced, "Invoiced", Money, 88.),
    FieldView::column(Field::UnitPrice, "Unit price", Money, 106.),
    FieldView::column(Field::Subtotal, "Subtotal", Money, 106.),
    FieldView::column(Field::InvoiceStatus, "Invoicing", Status, 113.),
];

const PURCHASE_LINE_FIELDS: &[FieldView] = &[
    FieldView::column(Field::ProductId, "Product ID", Text, 100.),
    FieldView::column(Field::Quantity, "Ordered", Money, 88.),
    FieldView::column(Field::QuantityReceived, "Received", Money, 88.),
    FieldView::column(Field::QuantityInvoiced, "Invoiced", Money, 88.),
    FieldView::column(Field::UnitPrice, "Unit price", Money, 106.),
    FieldView::column(Field::Subtotal, "Subtotal", Money, 106.),
    FieldView::column(Field::State, "Status", Status, 114.),
    FieldView::column(Field::PlannedDate, "Expected arrival", Date, 123.),
];

const INSPECTION_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Date, "Date", Date, 108.),
    FieldView::column(Field::Outcome, "Outcome", Status, 121.),
    FieldView::column(Field::Odometer, "Odometer (km)", Money, 120.),
    FieldView::column(Field::Notes, "Notes", Text, 190.),
];

const SERVICE_RECORD_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Date, "Date", Date, 108.),
    FieldView::column(Field::Provider, "Provider", Text, 142.),
    FieldView::column(Field::ServiceTypeId, "Service type ID", Text, 110.),
    FieldView::column(Field::Odometer, "Odometer (km)", Money, 120.),
    FieldView::column(Field::Cost, "Cost", Money, 100.),
    FieldView::column(Field::CurrencyCode, "Currency", Text, 82.),
    FieldView::column(Field::AccountingMoveId, "Journal entry ID", Text, 120.),
    FieldView::column(Field::Notes, "Notes", Text, 190.),
];

const SUBSCRIPTION_LINE_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Name, "Description", Text, 176.),
    FieldView::column(Field::ProductId, "Product ID", Text, 100.),
    FieldView::column(Field::Quantity, "Quantity", Money, 88.),
    FieldView::column(Field::UnitPrice, "Unit price", Money, 106.),
    FieldView::column(Field::Subtotal, "Subtotal", Money, 106.),
];

const STOCK_MOVE_FIELDS: &[FieldView] = &[
    FieldView::column(Field::Reference, "Reference", Text, 123.),
    FieldView::column(Field::ProductId, "Product ID", Text, 100.),
    FieldView::column(Field::SourceLocationId, "Source location ID", Text, 136.),
    FieldView::column(Field::DestinationLocationId, "Destination ID", Text, 132.),
    FieldView::column(Field::Quantity, "Demand", Money, 88.),
    FieldView::column(Field::QuantityDone, "Done", Money, 88.),
    FieldView::column(Field::State, "Status", Status, 112.),
];

const STOCK_QUANT_FIELDS: &[FieldView] = &[
    FieldView::column(Field::ProductId, "Product ID", Text, 100.),
    FieldView::column(Field::Quantity, "On hand", Money, 100.),
    FieldView::column(Field::ReservedQuantity, "Reserved", Money, 100.),
    FieldView::column(Field::AvailableQuantity, "Available", Money, 100.),
];

struct RecordView {
    id: &'static str,
    empty: &'static str,
    fields: &'static [FieldView],
}

fn records_view(kind: CatalogKind) -> RecordView {
    let (empty, fields) = match kind {
        CatalogKind::Products => ("No products found", PRODUCT_FIELDS),
        CatalogKind::Contacts => ("No contacts found", CONTACT_FIELDS),
        CatalogKind::SalesOrders => ("No sales orders found", SALES_ORDER_FIELDS),
        CatalogKind::PurchaseOrders => ("No purchase orders found", PURCHASE_ORDER_FIELDS),
        CatalogKind::FleetVehicles => ("No vehicles found", FLEET_VEHICLE_FIELDS),
        CatalogKind::Subscriptions => ("No subscriptions found", SUBSCRIPTION_FIELDS),
        CatalogKind::StockTransfers => ("No transfers found", TRANSFER_FIELDS),
        CatalogKind::StockLocations => ("No locations found", LOCATION_FIELDS),
    };
    RecordView {
        id: kind.resource(),
        empty,
        fields,
    }
}

pub(super) fn catalog_table(
    kind: CatalogKind,
    rows: &[CatalogRecord],
    selected: Option<u64>,
    on_row: impl Fn(u64, &ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    table(records_view(kind), rows)
        .selected(selected)
        .build(on_row)
}

pub(super) fn matches_query(kind: CatalogKind, record: &CatalogRecord, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    query.is_empty()
        || query.parse::<u64>() == Ok(record.id)
        || records_view(kind).fields.iter().any(|field| {
            field.column.is_some()
                && display_value(record, field.key)
                    .is_some_and(|value| value.to_lowercase().contains(&query))
        })
}

pub(super) fn catalog_detail(kind: CatalogKind, detail: &CatalogDetail) -> Div {
    let fields = records_view(kind).fields;
    let properties = fields.iter().fold(
        DetailBuilder::new()
            .columns(2)
            .field("Record ID", detail.record.id.to_string()),
        |properties, field| properties.field(field.label, value(&detail.record, field.key)),
    );
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(properties.build())
        .children(kind.relation_kinds().iter().copied().map(|relation| {
            let (title, view) = relation_view(kind, relation);
            let section = detail.relations.iter().find(|item| item.kind == relation);
            div()
                .w_full()
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(title),
                )
                .child(match section {
                    Some(section) => table(view, &section.records).build_read_only(),
                    None => ViewBuilder::message("Related records unavailable", ""),
                })
        }))
}

fn relation_view(kind: CatalogKind, relation: CatalogRelationKind) -> (&'static str, RecordView) {
    use CatalogRelationKind::*;
    let (title, id, empty, fields) = match relation {
        OrderLines => (
            "Order lines",
            "related-order-lines",
            "No order lines",
            if kind == CatalogKind::PurchaseOrders {
                PURCHASE_LINE_FIELDS
            } else {
                SALES_LINE_FIELDS
            },
        ),
        Inspections => (
            "Inspections",
            "related-inspections",
            "No inspections",
            INSPECTION_FIELDS,
        ),
        ServiceRecords => (
            "Service history",
            "related-service-records",
            "No service records",
            SERVICE_RECORD_FIELDS,
        ),
        SubscriptionLines => (
            "Subscription lines",
            "related-subscription-lines",
            "No subscription lines",
            SUBSCRIPTION_LINE_FIELDS,
        ),
        StockMoves => (
            "Stock moves",
            "related-stock-moves",
            "No stock moves",
            STOCK_MOVE_FIELDS,
        ),
        StockQuants => (
            "Stock on hand",
            "related-stock-quants",
            "No stock on hand",
            STOCK_QUANT_FIELDS,
        ),
    };
    (title, RecordView { id, empty, fields })
}

fn table(view: RecordView, rows: &[CatalogRecord]) -> ViewBuilder {
    let (keys, columns): (Vec<_>, Vec<_>) = view
        .fields
        .iter()
        .filter_map(|field| {
            let (kind, width) = field.column?;
            Some((field.key, Column::new(field.label, kind, width)))
        })
        .unzip();
    let rows = rows
        .iter()
        .map(|record| ViewRow::new(record.id, keys.iter().map(|key| value(record, *key))))
        .collect();
    ViewBuilder::new(view.id, columns)
        .rows(rows)
        .empty(view.empty)
}

fn value(record: &CatalogRecord, key: Field) -> String {
    display_value(record, key).unwrap_or_else(|| MISSING.into())
}

fn display_value(record: &CatalogRecord, key: Field) -> Option<String> {
    let field = record.value(key).or_else(|| {
        (key == Field::CompleteName)
            .then(|| record.value(Field::Name))
            .flatten()
    });
    match field? {
        CatalogValue::Text(text) | CatalogValue::Decimal(text) | CatalogValue::Date(text) => {
            (!text.trim().is_empty()).then(|| text.clone())
        }
        CatalogValue::Status(status) => {
            (!status.trim().is_empty()).then(|| display_status(key, status).to_owned())
        }
        CatalogValue::Id(id) => Some(id.to_string()),
        CatalogValue::Flag(flag) => Some(if *flag { "Yes" } else { "No" }.into()),
    }
}

fn display_status(field: Field, status: &str) -> &str {
    let labels: &[(&str, &str)] = match field {
        Field::ProductType => &[
            ("product", "Storable"),
            ("consu", "Consumable"),
            ("service", "Service"),
        ],
        Field::State => &[
            ("draft", "Draft"),
            ("sent", "Sent"),
            ("toapprove", "To approve"),
            ("approved", "Approved"),
            ("sale", "Sales order"),
            ("purchase", "Purchase order"),
            ("done", "Done"),
            ("cancel", "Cancelled"),
            ("cancelled", "Cancelled"),
            ("active", "Active"),
            ("idle", "Idle"),
            ("maintenance", "Maintenance"),
            ("offline", "Offline"),
            ("paused", "Paused"),
            ("closed", "Closed"),
            ("assigned", "Ready"),
            ("waiting", "Waiting"),
            ("confirmed", "Confirmed"),
            ("partiallyavailable", "Partially available"),
        ],
        Field::Usage => &[
            ("internal", "Internal"),
            ("customer", "Customer"),
            ("supplier", "Supplier"),
            ("inventory", "Inventory"),
            ("transit", "Transit"),
        ],
        Field::PickingCode => &[
            ("incoming", "Receipt"),
            ("outgoing", "Delivery"),
            ("internal", "Internal transfer"),
        ],
        _ => &[],
    };
    labels
        .iter()
        .find_map(|(code, label)| code.eq_ignore_ascii_case(status).then_some(*label))
        .unwrap_or(status)
}
