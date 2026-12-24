use super::*;

fn sample() -> CoverageRow {
    CoverageRow {
        record: 1,
        batch: 24,
        item: 33,
        revision: 2,
        product: "12".into(),
        day: "2024-04-24".into(),
        facts: json!({"kind":"shop_sale","productId":"12","product":"private label","note":"private note"}),
    }
}

fn coverage() -> Coverage {
    let mut result = Coverage::default();
    result
        .append(
            "a".repeat(64),
            "41".into(),
            Detail {
                source_row: 4902,
                checksum: "b".repeat(64),
                row: sample(),
            },
        )
        .unwrap();
    result
}

#[test]
fn export_proves_readback_without_raw_cells() {
    let mut receipt =
        json!({"targetId":"41","readback":coverage_digest("41",&[sample()]).unwrap()});
    coverage().attach(&mut receipt, &["a".repeat(64)]).unwrap();
    assert_eq!(receipt["recordIds"], json!(["1"]));
    assert_eq!(receipt["coverageReferences"][0]["row"], 4902);
    assert!(!receipt.to_string().contains("private"));
    assert!(groups(json!(["a".repeat(64), "a".repeat(64)])).is_err());
    assert!(groups(json!(["not a digest"])).is_err());
}

#[test]
fn stale_or_unapproved_coverage_is_never_exported_as_verified() {
    let mut receipt = json!({"targetId":"41","readback":"a".repeat(64)});
    assert!(coverage().attach(&mut receipt, &["a".repeat(64)]).is_err());
    receipt["readback"] = json!(coverage_digest("41", &[sample()]).unwrap());
    assert!(coverage().attach(&mut receipt, &["b".repeat(64)]).is_err());
    receipt["targetId"] = json!("42");
    assert!(coverage().attach(&mut receipt, &["a".repeat(64)]).is_err());
    assert!(receipt.get("recordIds").is_none());
}

#[test]
fn export_accepts_full_legacy_batches_and_rejects_overflow() {
    for receipts in [514, 515, 600, 1_024] {
        assert!(check_size(128, receipts, 1_024).is_ok());
    }
    assert!(check_size(1, 1_025, 0).is_err());
    assert!(check_size(129, 1, 0).is_err());
    assert!(check_size(1, 1, 1_025).is_err());
}
