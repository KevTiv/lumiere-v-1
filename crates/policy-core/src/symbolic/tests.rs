use super::*;
use serde_json::json;

const GOLDEN: &[u8] = include_bytes!("expense-v2.json");

#[test]
fn canonical_cross_language_vector_and_full_width_revision() {
    let v2 = ManifestV2::parse(GOLDEN).unwrap();
    assert_eq!(v2.version, u64::MAX);
    assert_eq!(
        v2.canonical().unwrap(),
        std::str::from_utf8(GOLDEN).unwrap().trim_end()
    );
    assert_eq!(
        v2.content_hash().unwrap(),
        "1373ed95f7aa0bf766a6729b33f233f83e7b081c853f1d2f192e7266b3c5ce0e"
    );
    let mut reordered = v2.design.blocks;
    reordered.rotate_left(1);
    let alternative = ManifestV2::new(
        &v2.program_key,
        v2.version,
        &v2.application_contract,
        &v2.graph_hash,
        DesignV1::new(reordered).unwrap(),
    )
    .unwrap();
    assert_ne!(v2.design_digest, alternative.design_digest);
    assert_ne!(v2.content_hash(), alternative.content_hash());
}

#[test]
fn no_extra_authority_implicit_coercions_or_stale_pins() {
    for (field, value) in [
        ("schemaVersion", json!(1)),
        ("programKey", json!("private/customer")),
        ("version", json!("01")),
        ("version", json!(1)),
        ("version", json!("18446744073709551616")),
        ("applicationContract", json!("main")),
        ("actorId", json!("private")),
        ("reviewedSkillKey", json!("expense_evidence_review")),
        ("designDigest", json!("a".repeat(64))),
        ("codeArtifacts", json!([{"key":"custom"}])),
        ("runtimeProfiles", json!(["guest"])),
    ] {
        let mut bad: serde_json::Value = serde_json::from_slice(GOLDEN).unwrap();
        bad[field] = value;
        assert!(
            ManifestV2::parse(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "{field}"
        );
    }
    let wire = std::str::from_utf8(GOLDEN).unwrap();
    for modified in [
        wire.replacen('{', r#"{"schemaVersion":2,"#, 1),
        wire.replace("expense_posting_review_v1", "other_v1"),
        wire.replace("count_and_total", "posting"),
        wire.replace(
            "\"posting\",\"count_and_total\"",
            "\"count_and_total\",\"posting\"",
        ),
        wire.replace("\"renderer\":", r#""renderer":"unknown","renderer":"#),
        format!("{wire}{{}}"),
    ] {
        assert_ne!(modified, wire);
        assert!(ManifestV2::parse(modified.as_bytes()).is_err());
    }
    assert!(ManifestV2::parse(&vec![b' '; MAX_BYTES + 1]).is_err());
}
