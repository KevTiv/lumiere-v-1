//! Canonical unbound WorkProgram v2. These bytes convey intent only. Admission,
//! the actor-confirmed month, and report observations are separate records.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_BYTES: usize = 65_536;
pub const SKILL: &str = "symbolic_expense_review";
pub const OPERATION: &str = "expense_posting_review_v1";
pub const RENDERER: &str = "private_expense_review_v1";
pub const INPUT: &str = "symbolic_expense_input_v1";
/// Release pins for the only admitted graph. Older drafts remain parseable
/// even if these pins change, but cannot be implicitly upgraded on execution.
pub const APPLICATION_CONTRACT: &str = "v0.3.197";
pub const GRAPH_HASH: &str = "a09fa181feecc73fe3062529387a39bff42e8c575c65eaa3ce7c62719abe7153";
const INVALID: &str = "invalid symbolic work program";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Block {
    Posting,
    CountAndTotal,
    Receipts,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignV1 {
    pub design: String,
    pub operation_id: String,
    pub catalog_version: u32,
    pub renderer: String,
    pub blocks: [Block; 3],
}

impl DesignV1 {
    pub fn new(blocks: [Block; 3]) -> Result<Self, &'static str> {
        if ![Block::Posting, Block::CountAndTotal, Block::Receipts]
            .iter()
            .all(|block| blocks.contains(block))
        {
            return Err(INVALID);
        }
        Ok(Self {
            design: "monthly_expense_review_v1".into(),
            operation_id: OPERATION.into(),
            catalog_version: 1,
            renderer: RENDERER.into(),
            blocks,
        })
    }

    pub fn digest(&self) -> Result<String, &'static str> {
        if self != &Self::new(self.blocks)? {
            return Err(INVALID);
        }
        let bytes = serde_json::to_vec(self).map_err(|_| INVALID)?;
        Ok(digest(b"lumiere:expense-design:v1\0", &bytes))
    }
}

fn digest(domain: &[u8], encoded: &[u8]) -> String {
    format!(
        "{:x}",
        Sha256::new()
            .chain_update(domain)
            .chain_update(encoded)
            .finalize()
    )
}

// JSON numbers cannot represent all native revision identifiers in browsers.
mod revision {
    use serde::{de::Error, Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(value)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
        let input = String::deserialize(deserializer)?;
        input
            .parse::<u64>()
            .ok()
            .filter(|value| *value != 0 && value.to_string() == input)
            .ok_or_else(|| D::Error::custom("expected a positive decimal revision"))
    }
}

/// No executable dependencies are admitted in the native pilot.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub enum Dependency {}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManifestV2 {
    pub schema_version: u32,
    pub program_key: String,
    #[serde(with = "revision")]
    pub version: u64,
    pub module: String,
    pub reviewed_skill_key: String,
    pub application_contract: String,
    pub graph_hash: String,
    pub input_schema_ref: String,
    pub output_schema_ref: String,
    pub code_artifacts: Vec<Dependency>,
    pub runtime_profiles: Vec<Dependency>,
    pub design: DesignV1,
    pub design_digest: String,
}

impl ManifestV2 {
    pub fn new(
        program_key: &str,
        version: u64,
        application_contract: &str,
        graph_hash: &str,
        design: DesignV1,
    ) -> Result<Self, &'static str> {
        let manifest = Self {
            schema_version: 2,
            program_key: program_key.into(),
            version,
            module: "reports".into(),
            reviewed_skill_key: SKILL.into(),
            application_contract: application_contract.into(),
            graph_hash: graph_hash.into(),
            input_schema_ref: INPUT.into(),
            output_schema_ref: RENDERER.into(),
            code_artifacts: vec![],
            runtime_profiles: vec![],
            design_digest: design.digest()?,
            design,
        };
        manifest.validate()?;
        Ok(manifest)
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        let key = self.program_key.as_bytes();
        let contract = &self.application_contract;
        if self.schema_version != 2
            || self.version == 0
            || key.is_empty()
            || key.len() > 128
            || key.first() == Some(&b'-')
            || key.last() == Some(&b'-')
            || !key
                .iter()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(b))
            || self.module != "reports"
            || self.reviewed_skill_key != SKILL
            || contract.is_empty()
            || contract.len() > 160
            || !contract
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-:@/".contains(&b))
            || ["latest", "main", "master", "dev", "head"]
                .contains(&contract.to_ascii_lowercase().as_str())
            || self.graph_hash.len() != 64
            || !self
                .graph_hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || self.input_schema_ref != INPUT
            || self.output_schema_ref != RENDERER
            || !self.code_artifacts.is_empty()
            || !self.runtime_profiles.is_empty()
            || self.design.digest()? != self.design_digest
        {
            return Err(INVALID);
        }
        Ok(())
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() > MAX_BYTES {
            return Err(INVALID);
        }
        // Decode the original first so serde rejects duplicate fields. Comparing
        // shapes also excludes positional array forms accepted by struct derives.
        let parsed: Self = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        parsed.validate()?;
        let original: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        if original != serde_json::to_value(&parsed).map_err(|_| INVALID)? {
            return Err(INVALID);
        }
        Ok(parsed)
    }

    pub fn canonical(&self) -> Result<String, &'static str> {
        self.validate()?;
        serde_json::to_string(self).map_err(|_| INVALID)
    }

    pub fn content_hash(&self) -> Result<String, &'static str> {
        Ok(digest(
            b"lumiere:work-program:v2\0",
            self.canonical()?.as_bytes(),
        ))
    }
}

#[cfg(test)]
mod tests;
