use super::*;
use base64::Engine;

fn read_fixture_meta(path: &Path) -> Result<BlobMeta, ApiError> {
    serde_json::from_slice(&fs::read(path).map_err(ApiError::internal)?).map_err(ApiError::internal)
}

fn write_fixture_meta(path: &Path, meta: &BlobMeta) -> Result<(), ApiError> {
    fs::create_dir_all(path.parent().expect("fixture parent")).map_err(ApiError::internal)?;
    fs::write(path, serde_json::to_vec(meta).map_err(ApiError::internal)?)
        .map_err(ApiError::internal)
}

#[tokio::test]
async fn generated_pdf_is_completed_company_bound_and_checksum_pinned() {
    let root = std::env::temp_dir().join(format!("lumiere-generated-{}", rand::random::<u64>()));
    let store = DocumentBlobStoreConfig::Local { root: root.clone() };
    let bytes = b"%PDF-1.7\ngenerated quotation test\n%%EOF";
    let actor = "a".repeat(64);
    let generated = store_generated_pdf(&store, 7, 3, &actor, "quotation.pdf", bytes)
        .await
        .expect("store output");
    let read = read_completed_blob(&store, 7, 3, &generated.url)
        .await
        .expect("read immutable output");
    assert_eq!(read.bytes, bytes);
    assert_eq!(read.checksum, generated.checksum);
    assert_eq!(generated.size, bytes.len() as u64);
    assert!(read_completed_blob(&store, 7, 4, &generated.url)
        .await
        .is_err());
    assert!(read_completed_blob(&store, 8, 3, &generated.url)
        .await
        .is_err());
    assert!(
        store_generated_pdf(&store, 7, 3, &actor, "bad.pdf", b"not PDF")
            .await
            .is_err()
    );
    assert!(
        store_generated_pdf(&store, 7, 3, "invalid", "quotation.pdf", bytes)
            .await
            .is_err()
    );
    let next = store_generated_pdf(
        &store,
        7,
        3,
        &actor,
        "quotation.pdf",
        b"%PDF-1.7\nchanged\n%%EOF",
    )
    .await
    .expect("new output");
    assert_ne!(generated.url, next.url);
    assert_eq!(
        read_completed_blob(&store, 7, 3, &generated.url)
            .await
            .unwrap()
            .bytes,
        bytes
    );
    std::fs::remove_dir_all(root).expect("remove fixture");
}

struct BrandingFixture {
    root: PathBuf,
    store: DocumentBlobStoreConfig,
    url: String,
    pinned_url: String,
    bin: PathBuf,
    meta: PathBuf,
}

impl BrandingFixture {
    fn new(company_id: Option<u64>, completed: bool) -> Self {
        let root = std::env::temp_dir().join(format!(
            "lumiere-branding-test-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let object_id = "0123456789abcdef0123456789abcdef";
        let (bin, meta_path) = object_paths(&root, 7, object_id, "eu");
        let bytes = base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1kAAAAASUVORK5CYII=").expect("PNG fixture");
        let checksum = hex::encode(Sha256::digest(&bytes));
        let meta = BlobMeta {
            organization_id: 7,
            company_id,
            object_key: format!("org-7/eu/{object_id}"),
            file_name: "logo.png".into(),
            content_type: "image/png".into(),
            expected_size: bytes.len() as u64,
            expected_checksum: Some(checksum.clone()),
            residency: Some("eu".into()),
            source_url: None,
            created_by: Some("a".repeat(64)),
            purpose: BlobPurpose::Branding,
            generated_pdf: false,
            generated_by: None,
            completed,
            actual_size: Some(bytes.len() as u64),
            actual_checksum: Some(checksum.clone()),
            submission_id: None,
            registration: None,
            inspection: None,
        };
        write_fixture_meta(&meta_path, &meta).expect("fixture metadata");
        fs::write(&bin, bytes).expect("fixture PNG");
        Self {
            store: DocumentBlobStoreConfig::Local { root: root.clone() },
            root,
            url: format!("/api/documents/blobs/object/7/eu/{object_id}"),
            pinned_url: format!("/api/documents/blobs/object/7/eu/{object_id}?sha256={checksum}"),
            bin,
            meta: meta_path,
        }
    }
}

impl Drop for BrandingFixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn managed_blob_urls_reject_cross_org_and_unsafe_residency_segments() {
    let key = "org-7/eu/0123456789abcdef0123456789abcdef";
    assert_eq!(
        managed_blob_url(7, key).expect("valid managed blob key"),
        "/api/documents/blobs/object/7/eu/0123456789abcdef0123456789abcdef"
    );
    assert!(managed_blob_url(8, key).is_err());
    assert!(managed_blob_url(7, "org-7/../0123456789abcdef0123456789abcdef").is_err());
}

#[tokio::test]
async fn branding_allows_same_org_logo_without_relaxing_company_evidence_scope() {
    let organization_logo = BrandingFixture::new(None, true);
    assert!(read_completed_branding_blob(
        &organization_logo.store,
        7,
        3,
        &organization_logo.pinned_url
    )
    .await
    .is_ok());
    assert!(
        read_completed_blob(&organization_logo.store, 7, 3, &organization_logo.url)
            .await
            .is_err()
    );
    let company_logo = BrandingFixture::new(Some(3), true);
    assert!(
        read_completed_branding_blob(&company_logo.store, 7, 3, &company_logo.pinned_url)
            .await
            .is_ok()
    );
    assert!(
        read_completed_blob(&company_logo.store, 7, 3, &company_logo.url)
            .await
            .is_ok()
    );
    assert!(
        read_completed_branding_blob(&company_logo.store, 7, 4, &company_logo.pinned_url)
            .await
            .is_err()
    );
    assert!(
        read_completed_branding_blob(&company_logo.store, 8, 3, &company_logo.pinned_url)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn branding_requires_completed_integrity_checked_local_raster() {
    let fixture = BrandingFixture::new(Some(3), false);
    assert!(
        read_completed_branding_blob(&fixture.store, 7, 3, &fixture.pinned_url)
            .await
            .is_err()
    );
    let fixture = BrandingFixture::new(Some(3), true);
    fs::write(&fixture.bin, b"changed after completion").expect("corrupt fixture");
    assert!(
        read_completed_branding_blob(&fixture.store, 7, 3, &fixture.pinned_url)
            .await
            .is_err()
    );
    for url in [
        "https://example.test/logo.png",
        "data:image/png;base64,AA==",
        "/api/documents/blobs/object/7/../0123456789abcdef0123456789abcdef",
    ] {
        assert!(read_completed_branding_blob(&fixture.store, 7, 3, url)
            .await
            .is_err());
    }
    let fixture = BrandingFixture::new(Some(3), true);
    let mut meta = read_fixture_meta(&fixture.meta).expect("meta");
    meta.content_type = "image/svg+xml".into();
    write_fixture_meta(&fixture.meta, &meta).expect("change MIME");
    assert!(
        read_completed_branding_blob(&fixture.store, 7, 3, &fixture.pinned_url)
            .await
            .is_err()
    );
}

#[test]
fn raster_signature_and_decoded_pixel_caps_reject_disguised_or_oversized_images() {
    assert!(validate_branding_raster("image/png", b"<svg>bad</svg>").is_err());
    assert!(validate_branding_raster("image/jpeg", b"not a JPEG").is_err());
    let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    png.extend_from_slice(&3000_u32.to_be_bytes());
    png.extend_from_slice(&3000_u32.to_be_bytes());
    assert!(validate_branding_raster("image/png", &png).is_err());
    let mut jpeg = vec![0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 2, 0, 3, 1];
    assert_eq!(jpeg_dimensions(&jpeg, false), Some((3, 2)));
    jpeg[8] = 0xff;
    jpeg[9] = 0xff;
    assert!(validate_branding_raster("image/jpeg", &jpeg).is_err());
}

#[tokio::test]
async fn logo_hash_pin_rejects_mutation_even_when_completed_blob_metadata_is_replaced() {
    let fixture = BrandingFixture::new(Some(3), true);
    let original = read_fixture_meta(&fixture.meta)
        .expect("original metadata")
        .actual_checksum
        .expect("checksum");
    assert!(
        read_completed_branding_blob(&fixture.store, 7, 3, &fixture.url)
            .await
            .is_err(),
        "unversioned logo must be rejected"
    );
    let mut bytes = fs::read(&fixture.bin).expect("original bytes");
    bytes[32] ^= 1;
    fs::write(&fixture.bin, &bytes).expect("replace bytes");
    let mut meta = read_fixture_meta(&fixture.meta).expect("metadata");
    meta.actual_checksum = Some(hex::encode(Sha256::digest(&bytes)));
    write_fixture_meta(&fixture.meta, &meta).expect("replace completed metadata");
    assert!(read_completed_blob(&fixture.store, 7, 3, &fixture.url)
        .await
        .is_ok());
    assert!(
        read_completed_branding_blob(&fixture.store, 7, 3, &fixture.pinned_url)
            .await
            .is_err()
    );
    assert!(verify_pinned_download(&meta, &bytes, 7, &original).is_err());
    assert!(verify_pinned_download(
        &meta,
        &bytes,
        7,
        meta.actual_checksum.as_deref().expect("new checksum")
    )
    .is_ok());
    for invalid in [
        "",
        "NOT_A_HASH",
        &"A".repeat(64),
        &format!("{}&extra=1", original),
    ] {
        assert!(validate_pinned_checksum(invalid).is_err());
    }
}

#[tokio::test]
async fn branding_rejects_oversized_blob_before_image_decode() {
    let fixture = BrandingFixture::new(Some(3), true);
    fs::write(&fixture.bin, vec![0_u8; 2 * 1024 * 1024 + 1]).expect("oversized fixture");
    let error = read_completed_branding_blob(&fixture.store, 7, 3, &fixture.pinned_url)
        .await
        .err()
        .expect("size error");
    assert!(matches!(error, ApiError::Unprocessable(message) if message.contains("2 MiB")));
}
