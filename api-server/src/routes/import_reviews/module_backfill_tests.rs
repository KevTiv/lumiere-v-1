use std::collections::BTreeMap;

use serde_json::json;

use super::super::model::ReviewItem;
use super::*;

#[test]
fn read_filters_require_valid_dates_and_import_identity() {
    let mut query = ReadQuery {
        company_id: 4097,
        before_id: None,
        record_id: None,
        task_id: Some("a".repeat(32)),
        from: Some("2022-06-13".into()),
        through: Some("2022-06-13".into()),
    };
    assert!(query.validate().is_ok());
    query.through = Some("2022-06-12".into());
    assert!(query.validate().is_err());
    query.through = Some("2022-02-29".into());
    assert!(query.validate().is_err());
    query.through = None;
    assert!(query.validate().is_ok());
    query.task_id = Some("invalid".into());
    assert!(query.validate().is_err());
}

#[test]
fn exact_record_reads_keep_task_scope_without_date_or_cursor_filters() {
    let mut query = ReadQuery {
        company_id: 4097,
        before_id: None,
        record_id: Some(i64::MAX),
        task_id: Some("a".repeat(32)),
        from: None,
        through: None,
    };
    assert!(query.validate().is_ok());
    query.before_id = Some(1);
    assert!(query.validate().is_err());
    query.before_id = None;
    query.from = Some("2022-06-13".into());
    assert!(query.validate().is_err());
    query.from = None;
    query.through = Some("2022-06-13".into());
    assert!(query.validate().is_err());
    query.through = None;
    query.record_id = Some(0);
    assert!(query.validate().is_err());
}

fn source(fields: &[(&str, &str, &str)]) -> ReviewItem {
    serde_json::from_value(json!({
        "key":"week-10","label":"Reported transaction","issue":"Review",
        "source":{"file":"source.csv","row":10,"sha256":"a".repeat(64)},
        "proposed": fields.iter().map(|(key,_,value)| (*key,*value)).collect::<BTreeMap<_,_>>(),
        "fields": fields.iter().map(|(key,label,value)| json!({
            "key":key,"label":label,"sourceValue":value,"kind":"text","required":true
        })).collect::<Vec<_>>()
    }))
    .unwrap()
}

#[test]
fn builds_sales_from_partially_confirmed_fields_and_preserves_source_values() {
    let row = source(&[
        ("customer_label", "Source customer label", "LEMIGO"),
        ("period_start", "Period start (YYYY-MM-DD)", "2022-06-13"),
        ("period_end", "Period end (YYYY-MM-DD)", "2022-06-18"),
        ("product_scope", "Product or summary scope", "Chicken"),
        ("quantity", "Recorded quantity (unit to confirm)", "1089"),
        ("source_unit", "Source quantity unit", "kg"),
        ("unit_price", "Recorded price per source unit (RWF)", "4000"),
        ("sales_total", "Recorded sales total (RWF)", "4356000"),
        ("payment_comment", "Source payment comment", "PAYEMENT CHEQ"),
    ]);
    let selected: Vec<_> = row
        .proposed
        .keys()
        .filter(|key| *key != "source_unit")
        .cloned()
        .collect();
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &selected,
        fully_confirmed: false,
    };
    let contacts = [json!({"id":42,"name":"LEMIGO HOTEL"})];
    let (start, end, result) = prepare(Module::Sales, review, &contacts, None).unwrap();
    assert_eq!(start.to_string(), "2022-06-13");
    assert_eq!(end.to_string(), "2022-06-18");
    let result = serde_json::to_value(result).unwrap();
    assert_eq!(result["customerId"], "42");
    assert_eq!(result["product"], "Chicken");
    assert_eq!(result["amount"], "4356000");
    assert_eq!(result["currency"], "RWF");
    assert!(result["unit"].is_null());
    assert_eq!(result["reportedPayment"], "PAYEMENT CHEQ");
}

#[test]
fn builds_dated_shop_sales_without_customer_or_payment() {
    let mut row = source(&[
        ("shop", "Shop", "KIMIRONKO"),
        ("sale_date", "Sale date", "2024-04-12"),
        ("product_label", "Product", "WHOLE CHICKENS"),
        ("sold_quantity", "Quantity", "8.125"),
        ("sale_unit_price", "Unit price", "4000"),
        ("sale_amount", "Recorded total", "32500"),
        ("currency_code", "Currency", "RWF"),
    ]);
    row.business_date = Some(super::super::history_period::BusinessDate {
        precision: super::super::history_period::DatePrecision::Day,
        from: Some("2024-04-12".into()),
        to_exclusive: Some("2024-04-13".into()),
        raw: None,
    });
    let prepare_row = |row: &ReviewItem| {
        let review = ReviewedFacts {
            original: row,
            values: &row.proposed,
            confirmed: &[],
            fully_confirmed: true,
        };
        prepare(Module::ShopSales, review, &[], None)
            .map(|(start, end, facts)| (start, end, serde_json::to_value(facts).unwrap()))
    };
    let (start, end, facts) = prepare_row(&row).unwrap();
    assert_eq!(start.to_string(), "2024-04-12");
    assert_eq!(start, end);
    assert_eq!(facts["kind"], "shop_sale");
    assert_eq!(facts["shop"], "KIMIRONKO");
    assert_eq!(facts["product"], "WHOLE CHICKENS");
    assert_eq!(facts["quantity"], "8.125");
    assert_eq!(facts["unitPrice"], "4000");
    assert_eq!(facts["amount"], "32500");
    assert!(facts.get("customerId").is_none());
    assert!(facts.get("reportedPayment").is_none());
    assert!(facts.get("productId").is_none());
    assert!(facts.get("sku").is_none());

    row.proposed
        .insert("sale_amount".into(), Some("32499".into()));
    assert!(prepare_row(&row).is_err());
    row.proposed
        .insert("sale_amount".into(), Some("32500".into()));
    row.proposed
        .insert("sale_date".into(), Some("2024-04-13".into()));
    assert!(prepare_row(&row).is_err());
}

#[test]
fn catalog_mapping_uses_scoped_exact_evidence_and_preserves_sku_text() {
    let catalog = Catalog::from_rows(
        497,
        &[
            json!({"id":10,"organizationId":497,"name":"Poulet entier","active":true}),
            json!({"id":20,"organizationId":497,"name":"Filet de poulet","defaultCode":"HIST-20"}),
            json!({"id":40,"organizationId":498,"name":"Poulet entier"}),
        ],
        &[
            json!({"id":11,"organizationId":497,"productTmplId":10,"name":"Poulet entier 1 kg","barcode":"0010","defaultCode":"0007-A"}),
            json!({"id":41,"organizationId":498,"productTmplId":10,"name":"Foreign variant","defaultCode":"0007-A"}),
            json!({"id":42,"organizationId":497,"productTmplId":40,"name":"Unscoped parent","defaultCode":"0007-A"}),
        ],
    );
    let row = source(&[
        ("internal_reference", "SKU", "0007-A"),
        ("barcode", "Barcode", "0010"),
    ]);
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    let mapping = catalog
        .resolve(&review, "Inkoko wose", None, None)
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_value(mapping).unwrap(),
        json!({
            "productId":"10","variantId":"11","canonicalProductName":"Poulet entier","sku":"0007-A"
        })
    );
    assert!(catalog
        .resolve(&review, "Filet de poulet", None, None)
        .is_err());
    assert!(catalog
        .resolve(&review, "Inkoko wose", Some("20"), None)
        .is_err());
    assert!(catalog
        .resolve(&review, "Inkoko wose", Some("10"), Some("41"))
        .is_err());
    assert!(catalog
        .resolve(&review, "Inkoko wose", Some("40"), None)
        .is_err());
    let unconfirmed = ReviewedFacts {
        fully_confirmed: false,
        ..review
    };
    assert!(catalog
        .resolve(&unconfirmed, "Poulet entier", None, None)
        .is_err());
    let empty = source(&[]);
    let no_ids = ReviewedFacts {
        original: &empty,
        values: &empty.proposed,
        ..review
    };
    let conflicting = catalog
        .resolve(&no_ids, "Filet de poulet", Some("10"), Some("11"))
        .unwrap_err();
    assert_eq!(
        serde_json::to_value(conflicting.candidates).unwrap(),
        json!([{"productId":"20","name":"Filet de poulet"}])
    );
    assert!(catalog
        .resolve(&no_ids, "Poulet entier 1 kg", Some("10"), None)
        .is_err());
    assert!(catalog
        .resolve(&no_ids, "Inkoko wose", Some("10"), Some("11"))
        .unwrap()
        .is_some());
    assert!(catalog
        .resolve(&no_ids, "Inkoko wose", None, None)
        .unwrap()
        .is_none());
    let mapping = catalog
        .resolve(&no_ids, "Filet  de POULET", None, None)
        .unwrap()
        .unwrap();
    let facts = serde_json::to_value(mapping).unwrap();
    assert_eq!(facts["productId"], "20");
    assert!(facts.get("sku").is_none());
    assert_eq!(catalog.small_catalog_candidates().len(), 2);
    let unavailable = Catalog::default();
    assert!(unavailable
        .resolve(&no_ids, "Poulet entier", None, None)
        .unwrap()
        .is_none());
    assert!(unavailable
        .resolve(&no_ids, "Poulet entier", Some("10"), None)
        .is_err());
    assert!(unavailable
        .resolve(&review, "Poulet entier", None, None)
        .is_err());
}

#[test]
fn duplicate_exact_catalog_codes_require_a_reviewed_choice() {
    let catalog = Catalog::from_rows(
        497,
        &[
            json!({"id":1,"organizationId":497,"name":"Chicken","defaultCode":"0008"}),
            json!({"id":2,"organizationId":497,"name":"Poulet","defaultCode":"0008"}),
        ],
        &[],
    );
    let row = source(&[("internal_reference", "SKU", "0008")]);
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    let held = catalog.resolve(&review, "Chicken", None, None).unwrap_err();
    assert_eq!(held.candidates.len(), 2);
    let selected = catalog
        .resolve(&review, "Chicken", Some("1"), None)
        .unwrap()
        .unwrap();
    assert_eq!(serde_json::to_value(selected).unwrap()["sku"], "0008");
    let mut corrected = row.proposed.clone();
    corrected.insert("internal_reference".into(), Some("8".into()));
    let review = ReviewedFacts {
        values: &corrected,
        ..review
    };
    assert!(catalog
        .resolve(&review, "Chicken", Some("1"), None)
        .is_err());
}

#[test]
fn similar_product_wording_requires_explicit_catalog_choice() {
    let catalog = Catalog::from_rows(
        497,
        &[
            json!({"id":10,"organizationId":497,"name":"Filet de poulet","active":true}),
            json!({"id":20,"organizationId":497,"name":"Poulet fillet","active":true}),
            json!({"id":30,"organizationId":497,"name":"Poulet filet"}),
            json!({"id":40,"organizationId":498,"name":"Filet-Poulet","active":true}),
        ],
        &[
            json!({"id":21,"organizationId":497,"productTmplId":20,"name":"Poulet fillet 2 kg","defaultCode":"0008"}),
        ],
    );
    let row = source(&[]);
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    let source_label = "Filet-Poulet";
    let hold = catalog
        .resolve(&review, source_label, None, None)
        .unwrap_err();
    assert_eq!(
        serde_json::to_value(hold.candidates).unwrap(),
        json!([
            {"productId":"10","name":"Filet de poulet","reason":"similar_wording"},
            {"productId":"20","name":"Poulet fillet","reason":"similar_wording"}
        ])
    );
    let selected = catalog
        .resolve(&review, source_label, Some("10"), None)
        .unwrap()
        .unwrap();
    assert_eq!(serde_json::to_value(selected).unwrap()["productId"], "10");
    assert!(catalog
        .resolve(&review, "Whole bird", None, None)
        .unwrap()
        .is_none());
    assert!(catalog
        .resolve(&review, "Poulet fillet 3 kg", None, None)
        .unwrap()
        .is_none());

    let identified = source(&[("internal_reference", "SKU", "0008")]);
    let review = ReviewedFacts {
        original: &identified,
        values: &identified.proposed,
        ..review
    };
    let exact_sku = catalog
        .resolve(&review, source_label, None, None)
        .unwrap()
        .unwrap();
    assert_eq!(serde_json::to_value(exact_sku).unwrap()["variantId"], "21");
    assert!(catalog
        .resolve(&review, "Filet de poulet", None, None)
        .is_err());
}

#[test]
fn contradictory_source_pack_size_holds_even_an_exact_catalog_identifier() {
    let catalog = Catalog::from_rows(
        497,
        &[json!({"id":10,"organizationId":497,"name":"Poulet","active":true})],
        &[
            json!({"id":11,"organizationId":497,"productTmplId":10,"name":"Poulet (2kg)","defaultCode":"0008"}),
        ],
    );
    let identified = source(&[
        ("product_label", "Product", "Whole bird 3 kg"),
        ("internal_reference", "SKU", "0008"),
    ]);
    let review = ReviewedFacts {
        original: &identified,
        values: &identified.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    assert_eq!(
        catalog
            .resolve(&review, "Whole bird 3 kg", None, None)
            .unwrap_err()
            .reason,
        "The source pack size conflicts with the catalog product or variant"
    );
    assert!(catalog
        .resolve(&review, "Poulet (2kg)", Some("10"), Some("11"))
        .is_err());

    let unidentified = source(&[]);
    let review = ReviewedFacts {
        original: &unidentified,
        values: &unidentified.proposed,
        ..review
    };
    assert!(catalog
        .resolve(&review, "Whole bird 3kg", Some("10"), Some("11"))
        .is_err());
    assert!(catalog
        .resolve(&review, "Whole bird 2 l", Some("10"), Some("11"))
        .is_err());
    assert!(catalog
        .resolve(&review, "Whole bird 2000 g", Some("10"), Some("11"))
        .unwrap()
        .is_some());

    let missing_pack = source(&[("internal_reference", "SKU", "0008")]);
    let review = ReviewedFacts {
        original: &missing_pack,
        values: &missing_pack.proposed,
        ..review
    };
    assert!(catalog
        .resolve(&review, "Whole bird", None, None)
        .unwrap()
        .is_some());
    assert!(catalog
        .resolve(&review, "Whole bird 2 kg / 3 kg", None, None)
        .unwrap()
        .is_some());
}

#[test]
fn wording_candidates_are_bounded_and_keep_stronger_matches_first() {
    let mut products =
        vec![json!({"id":2,"organizationId":497,"name":"Chicken-wings","active":true})];
    products.extend(
        (3..20)
            .map(|id| json!({"id":id,"organizationId":497,"name":"Chikcen wings","active":true})),
    );
    let catalog = Catalog::from_rows(497, &products, &[]);
    let row = source(&[]);
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    let hold = catalog
        .resolve(&review, "chicken wings", None, None)
        .unwrap_err();
    assert_eq!(hold.candidates.len(), 12);
    assert_eq!(
        serde_json::to_value(&hold.candidates[0]).unwrap()["productId"],
        "2"
    );
}

#[test]
fn only_confirmed_original_pos_line_identities_are_reusable() {
    let row = source(&[
        ("sale_line_issuer", "Issuer", "Kicukiro POS"),
        ("sale_line_reference", "Line reference", "0010"),
    ]);
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    assert_eq!(
        review.explicit_line_identity(),
        Ok((Some("Kicukiro POS"), Some("0010")))
    );
    let unconfirmed = ReviewedFacts {
        fully_confirmed: false,
        ..review
    };
    assert!(unconfirmed.explicit_line_identity().is_err());
    let mut revised = row.proposed.clone();
    revised.insert("sale_line_reference".into(), Some("10".into()));
    assert!(ReviewedFacts {
        values: &revised,
        ..review
    }
    .explicit_line_identity()
    .is_err());
}

#[test]
fn customer_lookup_excludes_vendors_and_merged_contacts() {
    let rows = backfill_customers(vec![
        json!({"id":1,"name":"Lemigo Hotel","is_customer":true,"merge_target_id":{"none":[]}}),
        json!({"id":2,"name":"Lemigo Vendor","is_customer":false}),
        json!({"id":3,"name":"Lemigo Duplicate","isCustomer":true,"mergeTargetId":{"some":[1]}}),
    ]);
    assert_eq!(
        customer(&rows, "Lemigo", None),
        Some(("1".into(), "Lemigo Hotel"))
    );
    assert!(customer(&rows, "Lemigo", Some("3")).is_none());
}

#[test]
fn ambiguous_customer_requires_a_scoped_selection() {
    let contacts = [
        json!({"id":1,"name":"Lemigo Hotel"}),
        json!({"id":2,"name":"Lemigo Catering"}),
    ];
    assert!(customer(&contacts, "LEMIGO", None).is_none());
    assert_eq!(
        customer(&contacts, "LEMIGO", Some("2")),
        Some(("2".into(), "Lemigo Catering"))
    );
    assert!(customer(&contacts, "LEMIGO", Some("9")).is_none());
}

#[test]
fn keeps_piece_count_and_weight_independent() {
    let row = source(&[
        ("count_date", "Count date", "2022-10-05"),
        ("product_label", "Source product label", "WHOLLCHICKEN"),
        ("pieces", "Recorded piece count", "839"),
        ("kilograms", "Recorded weight (kg)", "1531.200"),
    ]);
    let review = ReviewedFacts {
        original: &row,
        values: &row.proposed,
        confirmed: &[],
        fully_confirmed: true,
    };
    let (_, _, record) = prepare(Module::Warehouse, review, &[], None).unwrap();
    let record = serde_json::to_value(record).unwrap();
    assert_eq!(record["pieces"], "839");
    assert_eq!(record["kilograms"], "1531.200");
    assert!(record["location"].is_null());
}
