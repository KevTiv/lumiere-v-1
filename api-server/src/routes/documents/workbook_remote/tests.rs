use super::*;

#[test]
fn review_values_come_from_approved_rows_and_omit_missing_keys() {
    let book = json!({"rows":[{"rowKey":"SO-A","status":"created","orderId":"9007199254740993"},{"rowKey":"SO-B","status":"missing","orderId":"17"}]});
    let ids = updates(&book, Field::OrderId).unwrap();
    assert_eq!(ids.len(), 1);
    assert_eq!(ids[0].key, "SO-A");
    assert_eq!(ids[0].value, "9007199254740993");
    assert_eq!(
        updates(&book, Field::ImportStatus).unwrap()[0].value,
        "created"
    );
}
