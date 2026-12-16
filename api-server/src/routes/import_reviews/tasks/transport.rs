//! Compression applies only to the API's private preparation pipe. The JSON
//! model, logical fingerprints, persisted rows and public responses stay the same.
use super::{ApiError, Preparation};
use flate2::bufread::GzDecoder;
use std::io::Read;

// Mirrors the worker. Metadata is returned to clients in full on task read,
// while individual datasets have independent limits and are read separately.
const MAX_DECODED_BYTES: u64 = 48_000_000;
const MAX_MANIFEST_BYTES: usize = 7_500_000;

fn invalid() -> ApiError {
    ApiError::Internal("invalid import preparation output".into())
}

fn too_large() -> ApiError {
    ApiError::BadRequest(
        "prepared review exceeds the supported size; split this import into smaller groups".into(),
    )
}

fn inflate(input: &[u8], limit: u64) -> Result<Vec<u8>, ApiError> {
    let mut decoder = GzDecoder::new(input);
    let mut bytes = Vec::new();
    decoder
        .by_ref()
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid())?;
    if bytes.len() as u64 > limit {
        return Err(too_large());
    }
    // Reading through EOF verifies the checksum and length. A single gzip
    // member must consume the entire input, including its trailer.
    if !decoder.into_inner().is_empty() {
        return Err(invalid());
    }
    Ok(bytes)
}

pub(super) fn decode(output: &[u8]) -> Result<Preparation, ApiError> {
    // Older workers ignore the flag and return ordinary JSON.
    if !output.starts_with(&[0x1f, 0x8b]) {
        return serde_json::from_slice(output).map_err(|_| invalid());
    }
    let bytes = inflate(output, MAX_DECODED_BYTES)?;
    let result: Preparation = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    drop(bytes);
    let metadata = (
        &result.coverage,
        &result.warnings,
        &result.preparation_receipt,
    );
    if serde_json::to_vec(&metadata)
        .map_err(ApiError::internal)?
        .len()
        > MAX_MANIFEST_BYTES
    {
        return Err(too_large());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::{ensure, Result};
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn gzip(bytes: &[u8]) -> Result<Vec<u8>> {
        let mut writer = GzEncoder::new(Vec::new(), Compression::fast());
        writer.write_all(bytes)?;
        Ok(writer.finish()?)
    }

    #[test]
    fn plain_and_gzip_replies_preserve_reviews_and_reject_invalid_json() -> Result<()> {
        let json = br#"{"datasets":[],"warnings":["review"],"coverage":{"version":1}}"#;
        let plain = decode(json)?;
        let compressed = decode(&gzip(json)?)?;
        ensure!(plain.coverage == compressed.coverage);
        ensure!(plain.warnings == compressed.warnings);
        ensure!(decode(&gzip(b"{")?).is_err());
        ensure!(decode(b"bad output").is_err());
        Ok(())
    }

    #[test]
    fn large_shop_sales_worker_reply_passes_every_dataset_check() -> Result<()> {
        use super::super::{validate_preparation, Original, ProcessingMode, MAX_OUTPUT_BYTES};
        use base64::{engine::general_purpose::STANDARD, Engine};
        use serde_json::json;
        use sha2::{Digest, Sha256};
        use std::process::{Command, Stdio};

        let mut bytes = b"shop,sale_date,product_label,sold_quantity,sale_unit_price,sale_amount,currency_code,sale_line_issuer,sale_line_reference,source_unit,internal_reference,barcode\n".to_vec();
        for row in 1..=8_000 {
            writeln!(
                bytes,
                "KIMIRONKO,2024-04-12,Poulet entier,2,10,20,RWF,register-1,{row:05},piece,,"
            )?;
        }
        let source = Original {
            file_name: "register.csv".into(),
            sha256: hex::encode(Sha256::digest(&bytes)),
            bytes,
        };
        let request = json!({
            "mode":"prepare_import",
            "files":[{"fileName":source.file_name,"contentBase64":STANDARD.encode(&source.bytes)}],
            "productVocabulary":{"version":1,"organizationId":"100","companyId":"4097","revision":3,
                "entries":[{"term":"Poulet entier","productId":"41","label":"Whole chicken"}]}
        });

        let script = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/import-task-prepare.py"
        );
        let mut child = Command::new("python3")
            .args(["-B", "-I", script, "--accept-gzip"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow::anyhow!("missing worker stdin"))?;
        serde_json::to_writer(stdin, &request)?;
        let reply = child.wait_with_output()?;
        ensure!(reply.status.success());
        ensure!(reply.stdout.starts_with(&[0x1f, 0x8b]));
        ensure!(reply.stdout.len() as u64 <= MAX_OUTPUT_BYTES);
        let prepared = decode(&reply.stdout)?;
        validate_preparation(&prepared, &[source], ProcessingMode::PrepareImport)?;
        ensure!(prepared.datasets.len() == 8);
        ensure!(prepared.datasets.iter().all(|d| d.items.len() == 1_000));
        for (index, item) in prepared.datasets.iter().flat_map(|d| &d.items).enumerate() {
            ensure!(item.source.row as usize == index + 2);
            ensure!(item
                .product_vocabulary
                .as_ref()
                .is_some_and(|v| v.product_id == "41" && v.revision == 3));
        }
        ensure!(prepared
            .coverage
            .is_some_and(|v| v["shopSalesTotals"]
                == json!([{"amount":"160000","currency":"RWF","rows":8000}])));
        Ok(())
    }

    #[test]
    fn single_member_is_bounded_and_must_be_complete() -> Result<()> {
        let raw = vec![b'x'; 65_536];
        let packed = gzip(&raw)?;
        let limit = raw.len() as u64;
        ensure!(inflate(&packed, limit)? == raw);
        ensure!(matches!(
            inflate(&packed, limit - 1),
            Err(ApiError::BadRequest(_))
        ));
        ensure!(inflate(&packed[..packed.len() - 1], limit).is_err());
        ensure!(inflate(&[packed.as_slice(), b"extra"].concat(), limit).is_err());
        ensure!(inflate(&packed.repeat(2), limit * 2).is_err());
        let mut corrupt = packed;
        let checksum = corrupt.len() - 8;
        corrupt[checksum] ^= 0x10;
        ensure!(inflate(&corrupt, limit).is_err());
        Ok(())
    }
}
