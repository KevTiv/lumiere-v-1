//! Compile an untrusted layout to a permutation of the three reviewed blocks.
//! The non-recursive v1 grammar has four slots and one predicate. No client
//! text, expression, field path or authority survives compilation.

use std::{fmt, marker::PhantomData};

use serde::{
    de::{value::MapAccessDeserializer, MapAccess, Visitor},
    Deserialize, Deserializer,
};

const MAX_PROPOSAL_BYTES: usize = 16 * 1024;

/// Only a complete, validated layout can reach the binder.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::reports) struct CompiledDesign {
    blocks: [Block; 3],
}

impl CompiledDesign {
    /// Public copy for the future intake adapter, only after it has persisted
    /// the request. This is independent of every private binding and outcome.
    pub(in crate::reports) fn intake_acknowledgement(&self) -> &'static str {
        "Request received. Open Reports in Lumière."
    }

    pub(super) fn blocks(&self) -> &[Block; 3] {
        &self.blocks
    }

    pub(in crate::reports) fn unbound_design(
        &self,
    ) -> Result<lumiere_policy_core::symbolic::DesignV1, CompileError> {
        lumiere_policy_core::symbolic::DesignV1::new(self.blocks)
            .map_err(|_| CompileError::InvalidBlock)
    }

    /// Recover layout only. The Reports owner must separately authorize the
    /// source and the pinned program revision before obtaining any facts.
    pub(super) fn restore(
        manifest: &lumiere_policy_core::symbolic::ManifestV2,
        expected_hash: &str,
    ) -> Result<Self, CompileError> {
        if manifest
            .content_hash()
            .map_err(|_| CompileError::InvalidProposal)?
            != expected_hash
        {
            return Err(CompileError::InvalidProposal);
        }
        Ok(Self {
            blocks: manifest.design.blocks,
        })
    }
}

pub(super) use lumiere_policy_core::symbolic::Block;

/// Never propagate the parser's diagnostics, which can contain client data.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::reports) enum CompileError {
    TooLarge,
    InvalidProposal,
    UnsupportedDesign,
    InvalidBlock,
    DuplicateBlock,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Proposal {
    schema_version: u8,
    design: String,
    blocks: [Object<ProposedBlock>; 3],
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
enum ProposedBlock {
    Fact {
        phrase: String,
        args: Vec<Slot>,
    },
    When {
        test: Object<Predicate>,
        then: Object<Clause>,
        otherwise: Object<Clause>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Predicate {
    op: String,
    slot: Slot,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Clause {
    phrase: String,
    args: Vec<Slot>,
}

/// Require a JSON string for every slot. Slot identity is stricter than
/// scalar type, so the three counts cannot substitute for one another.
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(try_from = "String")]
enum Slot {
    ExpenseCount,
    TotalMoney,
    MissingPostings,
    MissingReceipts,
}

impl TryFrom<String> for Slot {
    type Error = &'static str;

    fn try_from(id: String) -> Result<Self, Self::Error> {
        match id.as_str() {
            "y1" => Ok(Self::ExpenseCount),
            "y2" => Ok(Self::TotalMoney),
            "y3" => Ok(Self::MissingPostings),
            "y4" => Ok(Self::MissingReceipts),
            _ => Err("unknown slot"),
        }
    }
}

impl ProposedBlock {
    fn compile(self) -> Result<Block, CompileError> {
        use Slot::*;
        match self {
            Self::Fact { phrase, args } => match (phrase.as_str(), args.as_slice()) {
                ("expense_count_and_total", [ExpenseCount, TotalMoney]) => Ok(Block::CountAndTotal),
                ("missing_receipt_count", [MissingReceipts]) => Ok(Block::Receipts),
                _ => Err(CompileError::InvalidBlock),
            },
            Self::When {
                test: Object(test),
                then: Object(then),
                otherwise: Object(otherwise),
            } if test.op == "positive"
                && test.slot == MissingPostings
                && then.phrase == "missing_posting_count"
                && then.args == [MissingPostings]
                && otherwise.phrase == "no_missing_posting"
                && otherwise.args.is_empty() =>
            {
                Ok(Block::Posting)
            }
            Self::When { .. } => Err(CompileError::InvalidBlock),
        }
    }
}

/// Decode directly from the original bytes so duplicate keys are visible.
/// The fixed array rejects both extra blocks and omitted mandatory facts.
pub(in crate::reports) fn compile(bytes: &[u8]) -> Result<CompiledDesign, CompileError> {
    if bytes.len() > MAX_PROPOSAL_BYTES {
        return Err(CompileError::TooLarge);
    }
    let Object(proposal): Object<Proposal> =
        serde_json::from_slice(bytes).map_err(|_| CompileError::InvalidProposal)?;
    if proposal.schema_version != 1 || proposal.design != "monthly_expense_review_v1" {
        return Err(CompileError::UnsupportedDesign);
    }
    let [Object(a), Object(b), Object(c)] = proposal.blocks;
    let blocks = [a.compile()?, b.compile()?, c.compile()?];
    for required in [Block::Posting, Block::CountAndTotal, Block::Receipts] {
        if !blocks.contains(&required) {
            return Err(CompileError::DuplicateBlock);
        }
    }
    Ok(CompiledDesign { blocks })
}

/// Serde also accepts positional arrays for structs. Require named keys at
/// every object boundary while retaining the derived duplicate-field checks.
pub(crate) struct Object<T>(pub(crate) T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = Object<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reports::symbolic::fixtures::PROPOSAL;
    use serde_json::{json, Value};

    fn proposal() -> Value {
        serde_json::from_slice(PROPOSAL).unwrap()
    }

    fn rejects_at(path: &str, replacement: Value) {
        let mut input = proposal();
        *input.pointer_mut(path).unwrap() = replacement;
        assert!(
            compile(&serde_json::to_vec(&input).unwrap()).is_err(),
            "{path}"
        );
    }

    #[test]
    fn preserves_section_order_and_requires_each_section_once() {
        use Block::*;
        assert_eq!(
            compile(PROPOSAL).unwrap().blocks(),
            &[Posting, CountAndTotal, Receipts]
        );
        let mut input = proposal();
        input["blocks"].as_array_mut().unwrap().rotate_left(1);
        assert_eq!(
            compile(&serde_json::to_vec(&input).unwrap())
                .unwrap()
                .blocks(),
            &[CountAndTotal, Receipts, Posting]
        );
        rejects_at("/blocks/0", input["blocks"][0].clone());
        rejects_at("/blocks", json!([]));
        rejects_at("/blocks", json!(vec![&input["blocks"][0]; 25]));
    }

    #[test]
    fn checks_the_predicate_and_both_alternatives_before_binding() {
        rejects_at("/blocks/0/test/slot", json!("y4"));
        rejects_at("/blocks/0/test/op", json!("negative"));
        rejects_at("/blocks/0/then/phrase", json!("no_missing_posting"));
        rejects_at("/blocks/0/then/args", json!(["y4"]));
        rejects_at("/blocks/0/otherwise/phrase", json!("missing_posting_count"));
        rejects_at("/blocks/0/otherwise/args", json!(["y3"]));
        rejects_at("/blocks/0/otherwise", json!(null));
        rejects_at("/blocks/0/otherwise", proposal()["blocks"][0].clone());
        let nested = (0..32).fold(json!("y3"), |slot, _| json!({"op":"positive", "slot":slot}));
        rejects_at("/blocks/0/test", nested);
    }

    #[test]
    fn requires_exact_slot_types_order_arity_and_identity() {
        for args in [
            json!(["y2", "y1"]),
            json!(["y3", "y2"]),
            json!(["y1", "y4"]),
            json!(["y1"]),
            json!(["y1", "y2", "y3"]),
            json!([1, 2]),
            json!([{"y1": null}, "y2"]),
        ] {
            rejects_at("/blocks/1/args", args);
        }
        rejects_at("/blocks/2/args", json!(["y3"]));
        rejects_at("/blocks/2/args", json!(["report.missingReceiptCount"]));
        rejects_at("/blocks/2/phrase", json!("<script>"));
        rejects_at("/blocks/2/kind", json!("invoke"));
        rejects_at("/blocks/2/kind", json!(0));
        rejects_at("/blocks/2/kind", json!({"fact":null}));
    }

    #[test]
    fn rejects_positional_records_at_each_object_boundary() {
        let input = proposal();
        rejects_at("", json!([1, "monthly_expense_review_v1", input["blocks"]]));
        rejects_at("/blocks/0/test", json!(["positive", "y3"]));
        rejects_at("/blocks/0/otherwise", json!(["no_missing_posting", []]));
        rejects_at(
            "/blocks/2",
            json!(["fact", "missing_receipt_count", ["y4"]]),
        );
    }

    #[test]
    fn rejects_unknown_keys_and_duplicate_keys_before_normalization() {
        let input = proposal().to_string();
        for (key, extra) in [
            (r#""design":"#, r#""companyId":"private","#),
            (r#""blocks":"#, r#""locale":"unknown","#),
            (r#""schemaVersion":"#, r#""schemaVersion":1,"#),
            (r#""kind":"#, r#""kind":"when","#),
            (
                r#""otherwise":"#,
                r#""otherwise":{"phrase":"no_missing_posting","args":[]},"#,
            ),
            (r#""slot":"#, r#""sl\u006ft":"y3","#),
            (r#""phrase":"#, r#""url":"private","#),
            (r#""args":"#, r#""args":[],"#),
        ] {
            let bad = input.replacen(key, &format!("{extra}{key}"), 1);
            assert_ne!(bad, input);
            assert_eq!(compile(bad.as_bytes()), Err(CompileError::InvalidProposal));
        }
    }

    #[test]
    fn bounds_bytes_and_rejects_bad_versions_and_trailing_input() {
        let mut bytes = PROPOSAL.to_vec();
        bytes.resize(MAX_PROPOSAL_BYTES, b' ');
        assert!(compile(&bytes).is_ok());
        bytes.push(b' ');
        assert_eq!(compile(&bytes), Err(CompileError::TooLarge));
        rejects_at("/schemaVersion", json!(2));
        rejects_at("/schemaVersion", json!("1"));
        rejects_at("/schemaVersion", json!(1.0));
        rejects_at("/design", json!("monthly_expense_review_v2"));
        assert!(compile(&[PROPOSAL, b"{}"].concat()).is_err());
    }
}
