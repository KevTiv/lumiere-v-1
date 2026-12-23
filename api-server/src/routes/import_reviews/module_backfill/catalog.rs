//! Resolve Shop Sales product evidence against the actor's native catalog.
mod sku;

use super::super::product_vocabulary::{self, term_key, valid_text};
use lumiere_policy_core::catalog_sku::{self, unit_key, usable};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
};

use serde::Serialize;
use serde_json::Value;
use stdb_auth::has_resource_field_read_permission;

use crate::{error::ApiError, query_exec::row_u64, trusted_context::TrustedOperationContext};

use super::{decimal, Module, ReviewedFacts};

const MAX_CANDIDATES: usize = 12;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct Key {
    product: u64,
    variant: Option<u64>,
}

impl Key {
    fn includes(self, key: Self) -> bool {
        self.product == key.product
            && self
                .variant
                .is_none_or(|variant| key.variant == Some(variant))
    }
}

struct Entry {
    active: bool,
    category: Option<u64>,
    uom: Option<u64>,
    name: String,
    normalized_name: String,
    wording: Vec<String>,
    pack: Option<PackSize>,
    sku: Option<String>,
    barcode: Option<String>,
}

#[derive(Default)]
pub(in crate::routes::import_reviews) struct Catalog {
    pub(super) available: bool,
    entries: BTreeMap<Key, Entry>,
    units: BTreeMap<u64, String>,
    occupied: BTreeSet<String>,
    vocabulary_keys: OnceLock<BTreeMap<String, Option<u64>>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Mapping<'a> {
    product_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant_id: Option<String>,
    canonical_product_name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    sku: Option<&'a str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Candidate<'a> {
    product_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant_id: Option<String>,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    sku: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

#[derive(Debug)]
pub(super) struct Hold<'a> {
    pub(super) reason: &'static str,
    pub(super) candidates: Vec<Candidate<'a>>,
}

pub(super) fn valid_selection(
    module: Module,
    product: Option<&str>,
    variant: Option<&str>,
) -> bool {
    match (product, variant) {
        (None, None) => true,
        (Some(product), variant) if matches!(module, Module::ShopSales) => {
            parse_id(product).is_some() && variant.is_none_or(|id| parse_id(id).is_some())
        }
        _ => false,
    }
}

pub(super) fn parse_id(value: &str) -> Option<u64> {
    let id = value.parse::<u64>().ok()?;
    (id > 0 && id.to_string() == value).then_some(id)
}

fn normalized_name(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn wording_tokens(label: &str) -> Vec<String> {
    if label.len() > 160 {
        return Vec::new();
    }
    let mut tokens: Vec<_> = label
        .split(|c: char| !c.is_alphanumeric())
        .filter(|token| {
            !matches!(
                *token,
                "" | "the" | "of" | "de" | "du" | "des" | "la" | "le" | "les" | "d" | "l"
            )
        })
        .map(str::to_owned)
        .collect();
    tokens.sort_unstable();
    tokens
}

/// A contradiction vetoes a match. These words never establish an identity.
fn cut(label: &str) -> Option<&'static str> {
    label
        .split(|c: char| !c.is_alphabetic())
        .find_map(|word| match word {
            "wing" | "wings" | "aile" | "ailes" => Some("wing"),
            "breast" | "breasts" | "poitrine" | "poitrines" => Some("breast"),
            "whole" | "entier" | "entière" | "entiers" | "entières" => Some("whole"),
            _ => None,
        })
}

fn one_word_edit(left: &str, right: &str) -> bool {
    if ![left, right]
        .iter()
        .all(|word| word.chars().count() >= 5 && word.chars().all(char::is_alphabetic))
    {
        return false;
    }

    let mut left = left.chars();
    let mut right = right.chars();
    loop {
        // Keep both tails at the first differing character. Equal tails
        // after advancing one or both sides indicate a single edit.
        let left_tail = left.as_str();
        let right_tail = right.as_str();
        match (left.next(), right.next()) {
            (Some(l), Some(r)) if l == r => continue,
            (Some(l), Some(r)) => {
                return left.as_str() == right.as_str()
                    || left.as_str() == right_tail
                    || right.as_str() == left_tail
                    || (left.next() == Some(r)
                        && right.next() == Some(l)
                        && left.as_str() == right.as_str());
            }
            (Some(_), None) => return left.as_str().is_empty(),
            (None, Some(_)) => return right.as_str().is_empty(),
            (None, None) => return false,
        }
    }
}

fn differs_by_one_word_edit(left: &[String], right: &[String]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut differences = left.iter().zip(right).filter(|(left, right)| left != right);
    differences
        .next()
        .is_some_and(|(left, right)| differences.next().is_none() && one_word_edit(left, right))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PackSize {
    Grams(i128),
    Milliliters(i128),
}

fn explicit_pack_size(label: &str) -> Option<PackSize> {
    let words: Vec<_> = label
        .split_whitespace()
        .map(|word| word.trim_matches(['(', ')', '[', ']', ',', ';']))
        .collect();
    let looks_numeric = |word: &str| {
        word.as_bytes().first().is_some_and(u8::is_ascii_digit)
            && word
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b',' | b'.'))
    };
    let mut pack = None;
    for (index, &word) in words.iter().enumerate() {
        let (quantity, unit) = word.find(char::is_alphabetic).map_or_else(
            || (word, words.get(index + 1).copied().unwrap_or_default()),
            |unit_start| word.split_at(unit_start),
        );
        // Avoid interpreting a grouped number, range or multipack as a
        // single pack. A lone separator with three trailing digits can be
        // either a decimal or thousands separator in a source label.
        if quantity
            .split_once([',', '.'])
            .is_some_and(|(whole, rest)| {
                rest.len() == 3 && !whole.trim_start_matches('0').is_empty()
            })
            || matches!(&words[..index], [.., previous] if looks_numeric(previous))
            || matches!(&words[..index], [.., previous, "-" | "–" | "x" | "×" | "to" | "à"] if looks_numeric(previous))
        {
            continue;
        }
        let Some(quantity) = decimal(&quantity.replace(',', ".")).filter(|quantity| *quantity > 0)
        else {
            continue;
        };
        let size = match unit.trim_end_matches('.') {
            "kg" => PackSize::Grams(quantity * 1000),
            "g" => PackSize::Grams(quantity),
            "l" => PackSize::Milliliters(quantity * 1000),
            "cl" => PackSize::Milliliters(quantity * 10),
            "ml" => PackSize::Milliliters(quantity),
            _ => continue,
        };
        if pack.is_some_and(|earlier| earlier != size) {
            return None;
        }
        pack = Some(size);
    }
    pack
}

fn identifier(value: &str) -> Option<&str> {
    let value = value.trim();
    usable(value).then_some(value)
}

fn source_sku<'a>(row: &ReviewedFacts<'a>) -> Result<Option<&'a str>, &'static str> {
    let mut found: Option<&str> = None;
    for key in ["internal_reference", "default_code", "code", "sku"] {
        if let Some(value) = source_identifier(row, key)? {
            if found.is_some_and(|sku| sku.to_uppercase() != value.to_uppercase()) {
                return Err("The supplied SKU columns disagree");
            }
            found = Some(value);
        }
    }
    Ok(found)
}

fn supplied_id(row: &ReviewedFacts<'_>, key: &str) -> Result<Option<u64>, &'static str> {
    let Some(value) = source_identifier(row, key)? else {
        return Ok(None);
    };
    // Keep the original text, including leading zeroes, in the source evidence.
    value
        .bytes()
        .all(|c| c.is_ascii_digit())
        .then(|| value.parse::<u64>().ok())
        .flatten()
        .filter(|n| *n > 0)
        .map(Some)
        .ok_or("Confirm a valid catalog ID")
}

fn source_identifier<'a>(
    row: &ReviewedFacts<'a>,
    key: &str,
) -> Result<Option<&'a str>, &'static str> {
    let present =
        |value: &str| !value.trim().is_empty() && !value.trim().eq_ignore_ascii_case("unknown");
    if row
        .original
        .fields
        .iter()
        .any(|field| field.key == key && field.source_value.as_deref().is_some_and(present))
        || row
            .values
            .get(key)
            .and_then(Option::as_deref)
            .is_some_and(present)
    {
        let value = row
            .value(&[key], &[])
            .and_then(identifier)
            .ok_or("Confirm a valid source identifier before mapping the sale")?;
        for original in row
            .original
            .fields
            .iter()
            .filter(|field| field.key == key)
            .filter_map(|field| field.source_value.as_deref())
            .map(str::trim)
            .filter(|s| present(s))
        {
            let same = match key {
                "internal_reference" | "default_code" | "code" | "sku" => {
                    original.to_uppercase() == value.to_uppercase()
                }
                _ => original == value,
            };
            if !same {
                return Err("The approved identifier differs from the original source");
            }
        }
        return Ok(Some(value));
    }
    Ok(None)
}

impl Entry {
    fn vocabulary_keys(&self) -> impl Iterator<Item = String> + '_ {
        std::iter::once(&self.name)
            .chain(&self.sku)
            .chain(&self.barcode)
            .map(|value| term_key(value))
    }
}

fn sku_fields(row: &Value) -> impl Iterator<Item = &str> {
    ["defaultCode", "default_code", "code"]
        .into_iter()
        .filter_map(|field| row[field].as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
}

fn row_entry(row: &Value, active: bool) -> Option<Entry> {
    let name = row["name"].as_str()?.trim();
    if name.is_empty() {
        return None;
    }
    let normalized_name = normalized_name(name);
    let mut codes = sku_fields(row);
    let first = codes.next();
    let consistent = first.is_none_or(|value| {
        usable(value) && codes.all(|other| other.to_uppercase() == value.to_uppercase())
    });
    let identifier_present = row["barcode"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty());
    Some(Entry {
        active: active
            && consistent
            && usable(name)
            && (!identifier_present || row["barcode"].as_str().is_some_and(usable)),
        category: row_u64(row, "categId", "categ_id").ok().flatten(),
        uom: row_u64(row, "uomId", "uom_id").ok().flatten(),
        name: name.to_owned(),
        wording: wording_tokens(&normalized_name),
        pack: explicit_pack_size(&normalized_name),
        normalized_name,
        sku: first.and_then(identifier).map(str::to_owned),
        barcode: row["barcode"]
            .as_str()
            .and_then(identifier)
            .map(str::to_owned),
    })
}

impl Catalog {
    pub(in crate::routes::import_reviews) async fn load(
        context: &TrustedOperationContext,
        company: u64,
    ) -> Result<Self, ApiError> {
        context.require_company_scope(&[company])?;
        let access = Some(context.field_access());
        let fields = ["id", "organization_id", "name", "default_code", "barcode"];
        if fields.iter().any(|field| {
            !has_resource_field_read_permission(access, "products", field)
                || !has_resource_field_read_permission(access, "product_variant", field)
        }) || !has_resource_field_read_permission(access, "product_variant", "product_tmpl_id")
            || !has_resource_field_read_permission(access, "product_variant", "is_active")
            || ["active", "code", "categ_id", "uom_id"]
                .iter()
                .any(|field| !has_resource_field_read_permission(access, "products", field))
            || ["id", "organization_id", "name", "symbol", "is_active"]
                .iter()
                .any(|field| !has_resource_field_read_permission(access, "uoms", field))
        {
            return Err(ApiError::Forbidden(
                "Product catalog read access is required to map Shop Sales".into(),
            ));
        }
        let org = context.organization_id();
        let columns = fields.join(", ");
        // Both native tables are shared by companies in the organization and have no company_id.
        // Use the actor's client and reject truncated snapshots, which cannot prove uniqueness.
        let client = context
            .client()
            .with_query_limits(50_000, 16 * 1024 * 1024)
            .map_err(ApiError::internal)?;
        let product_sql =
            format!("SELECT {columns}, active, code, categ_id, uom_id FROM product WHERE organization_id = {org}");
        let variant_sql = format!(
            "SELECT {columns}, product_tmpl_id, is_active FROM product_variant WHERE organization_id = {org}"
        );
        let unit_sql = format!("SELECT id, organization_id, name, symbol, is_active FROM uom WHERE organization_id = {org}");
        let (products, variants, units) = tokio::try_join!(
            client.query_sql(&product_sql),
            client.query_sql(&variant_sql),
            client.query_sql(&unit_sql)
        )
        .map_err(ApiError::unavailable)?;
        let mut catalog = Self::from_rows(org, &products, &variants);
        catalog.units = units
            .iter()
            .filter_map(|row| {
                if row_u64(row, "organizationId", "organization_id") != Ok(Some(org))
                    || row
                        .get("isActive")
                        .or_else(|| row.get("is_active"))?
                        .as_bool()
                        != Some(true)
                {
                    return None;
                }
                let id = row_u64(row, "id", "id")
                    .ok()
                    .flatten()
                    .filter(|id| *id > 0)?;
                let unit = row["symbol"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| row["name"].as_str())?
                    .trim();
                usable(unit).then(|| (id, unit.to_owned()))
            })
            .collect();
        Ok(catalog)
    }

    pub(in crate::routes::import_reviews) fn from_rows(
        organization: u64,
        products: &[Value],
        variants: &[Value],
    ) -> Self {
        let mut entries = BTreeMap::new();
        let scoped_id = |row: &Value| {
            if row_u64(row, "organizationId", "organization_id") != Ok(Some(organization)) {
                return None;
            }
            row_u64(row, "id", "id").ok().flatten().filter(|id| *id > 0)
        };
        for row in products {
            if let Some((product, entry)) =
                scoped_id(row).zip(row_entry(row, row["active"].as_bool() == Some(true)))
            {
                entries.insert(
                    Key {
                        product,
                        variant: None,
                    },
                    entry,
                );
            }
        }
        for row in variants {
            let Some(product) = row_u64(row, "productTmplId", "product_tmpl_id")
                .ok()
                .flatten()
            else {
                continue;
            };
            if let Some(parent) = entries.get(&Key {
                product,
                variant: None,
            }) {
                if let Some((variant, entry)) = scoped_id(row).zip(row_entry(
                    row,
                    parent.active
                        && row
                            .get("isActive")
                            .or_else(|| row.get("is_active"))
                            .and_then(Value::as_bool)
                            == Some(true),
                )) {
                    entries.insert(
                        Key {
                            product,
                            variant: Some(variant),
                        },
                        entry,
                    );
                }
            }
        }
        Self {
            available: true,
            entries,
            occupied: products
                .iter()
                .chain(variants)
                .filter(|row| scoped_id(row).is_some())
                .flat_map(sku_fields)
                .map(str::to_uppercase)
                .collect(),
            units: BTreeMap::new(),
            vocabulary_keys: OnceLock::new(),
        }
    }

    /// The dictionary only names whole products. Never shadow an existing
    /// catalog name, SKU or barcode, even if another variant shares it.
    pub(in crate::routes::import_reviews) fn vocabulary_entry(
        &self,
        term: &str,
        product_id: &str,
    ) -> Option<product_vocabulary::Entry> {
        let product = parse_id(product_id)?;
        let target = self.entries.get(&Key {
            product,
            variant: None,
        })?;
        if !target.active || !valid_text(&target.name) {
            return None;
        }
        let keys = self.vocabulary_keys.get_or_init(|| {
            let mut keys = BTreeMap::new();
            for (key, entry) in &self.entries {
                for value in entry.vocabulary_keys() {
                    keys.entry(value)
                        .and_modify(|id| {
                            if *id != Some(key.product) {
                                *id = None;
                            }
                        })
                        .or_insert(Some(key.product));
                }
            }
            keys
        });
        if keys.contains_key(&term_key(term))
            || target
                .vocabulary_keys()
                .any(|key| keys.get(&key) != Some(&Some(product)))
        {
            return None;
        }
        Some(product_vocabulary::Entry {
            term: term.to_owned(),
            product_id: product_id.to_owned(),
            label: target.name.clone(),
            sku: target.sku.clone(),
            barcode: target.barcode.clone(),
        })
    }

    /// The first assignment of a missing code must not invalidate an
    /// otherwise unchanged, explicitly approved word-to-product mapping.
    pub(in crate::routes::import_reviews) fn retains_alias(
        &self,
        entry: &product_vocabulary::Entry,
    ) -> bool {
        let Some(mut current) = self.vocabulary_entry(&entry.term, &entry.product_id) else {
            return false;
        };
        if entry.sku.is_none() {
            current.sku = None;
        }
        current == *entry
    }

    pub(super) fn resolve(
        &self,
        row: &ReviewedFacts<'_>,
        product_label: &str,
        product_id: Option<&str>,
        variant_id: Option<&str>,
    ) -> Result<Option<Mapping<'_>>, Hold<'_>> {
        let source_product = supplied_id(row, "product_id").map_err(|why| self.hold(why, &[]))?;
        let source_variant = supplied_id(row, "variant_id").map_err(|why| self.hold(why, &[]))?;
        let product = product_id.and_then(parse_id).or(source_product);
        let variant = variant_id.and_then(parse_id).or(source_variant);
        if product_id.is_some_and(|s| parse_id(s).is_none())
            || variant_id.is_some_and(|s| parse_id(s).is_none())
            || source_product.is_some_and(|id| Some(id) != product)
            || source_variant.is_some_and(|id| Some(id) != variant)
            || (variant.is_some() && product.is_none())
        {
            return Err(self.hold("Resolve conflicting product or variant IDs", &[]));
        }
        let selection = product.map(|product| Key { product, variant });
        let label = normalized_name(product_label);
        let mut names: Vec<_> = self
            .entries
            .iter()
            .filter_map(|(key, entry)| (entry.normalized_name == label).then_some(*key))
            .collect();
        if names.iter().any(|key| self.entries[key].active) {
            names.retain(|key| self.entries[key].active);
        }
        let (sku, barcode) = source_sku(row)
            .and_then(|sku| source_identifier(row, "barcode").map(|barcode| (sku, barcode)))
            .map_err(|reason| self.hold(reason, &names))?;
        if !self.available && (selection.is_some() || sku.is_some() || barcode.is_some()) {
            return Err(self.hold(
                "Product catalog unavailable. Retry before mapping this sale",
                &[],
            ));
        }
        if selection.is_some_and(|key| !self.entries.get(&key).is_some_and(|e| e.active)) {
            return Err(self.hold(
                "Choose a product and variant available in this catalog",
                &names,
            ));
        }

        let candidates = if sku.is_some() || barcode.is_some() {
            let identified: Vec<_> = self
                .entries
                .iter()
                .filter_map(|(key, entry)| {
                    (entry.active
                        && sku.is_none_or(|sku| {
                            entry
                                .sku
                                .as_deref()
                                .is_some_and(|stored| stored.to_uppercase() == sku.to_uppercase())
                        })
                        && barcode.is_none_or(|barcode| entry.barcode.as_deref() == Some(barcode)))
                    .then_some(*key)
                })
                .collect();
            if identified.len() > 1 && selection.is_none() {
                return Err(self.hold(
                    "Choose the exact catalog product or variant for this sale",
                    &identified,
                ));
            }
            let matches: Vec<_> = identified
                .iter()
                .copied()
                .filter(|&key| {
                    selection.is_none_or(|selected| selected.includes(key))
                        && (names.is_empty() || names.iter().any(|name| name.includes(key)))
                })
                .collect();
            if matches.is_empty() {
                return Err(self.hold(
                    "The source SKU or barcode does not agree with one catalog product",
                    if names.is_empty() {
                        &identified
                    } else {
                        &names
                    },
                ));
            }
            matches
        } else if let Some(selection) = selection {
            if !names.is_empty() && !names.iter().any(|name| name.includes(selection)) {
                return Err(self.hold(
                    "The selected product or variant conflicts with the confirmed product label",
                    &names,
                ));
            }
            vec![selection]
        } else {
            names
                .iter()
                .copied()
                .filter(|key| {
                    key.variant.is_none()
                        || !names.contains(&Key {
                            product: key.product,
                            variant: None,
                        })
                })
                .collect()
        };

        match candidates.as_slice() {
            [] => {
                let suggestions = self.suggest_wording(&label);
                if suggestions.is_empty() {
                    Ok(None)
                } else {
                    Err(Hold {
                        reason: "Confirm a catalog product or variant for this source wording",
                        candidates: suggestions,
                    })
                }
            }
            [key] => {
                let target = &self.entries[key];
                let parent = &self.entries[&Key {
                    product: key.product,
                    variant: None,
                }];
                if !target.active || catalog_sku::reserved(&label) {
                    return Err(self.hold("Choose an active operational catalog product", &[]));
                }
                if let Some(expected) = cut(&target.normalized_name) {
                    let source_cut = row
                        .original
                        .fields
                        .iter()
                        .find(|f| f.key == "product_label")
                        .and_then(|f| f.source_value.as_deref())
                        .and_then(|s| cut(&normalized_name(s)));
                    if [source_cut, cut(&label)]
                        .into_iter()
                        .flatten()
                        .any(|actual| actual != expected)
                    {
                        return Err(
                            self.hold("The supplied cut conflicts with the catalog product", &[])
                        );
                    }
                }
                if let Some(unit) = row.value(&["source_unit", "unit", "uom"], &[]) {
                    if parent.uom.is_some_and(|id| {
                        self.units
                            .get(&id)
                            .is_none_or(|current| unit_key(current) != unit_key(unit))
                    }) {
                        return Err(
                            self.hold("The source sale unit conflicts with the catalog", &[])
                        );
                    }
                }
                if let Some(catalog_pack) = self.entries[key].pack {
                    let original_pack = row
                        .original
                        .fields
                        .iter()
                        .find(|field| field.key == "product_label")
                        .and_then(|field| field.source_value.as_deref())
                        .and_then(|label| explicit_pack_size(&normalized_name(label)));
                    if [original_pack, explicit_pack_size(&label)]
                        .into_iter()
                        .flatten()
                        .any(|source_pack| source_pack != catalog_pack)
                    {
                        return Err(self.hold(
                            "The source pack size conflicts with the catalog product or variant",
                            &[],
                        ));
                    }
                }
                Ok(Some(self.mapping(*key)))
            }
            _ => Err(self.hold(
                "Choose the exact catalog product or variant for this sale",
                &candidates,
            )),
        }
    }

    fn mapping(&self, key: Key) -> Mapping<'_> {
        Mapping {
            product_id: key.product.to_string(),
            variant_id: key.variant.map(|variant| variant.to_string()),
            canonical_product_name: &self.entries[&Key {
                product: key.product,
                variant: None,
            }]
                .name,
            sku: self.entries[&key].sku.as_deref(),
        }
    }

    fn hold(&self, reason: &'static str, keys: &[Key]) -> Hold<'_> {
        let candidates = keys
            .iter()
            .filter(|key| self.entries[*key].active)
            .take(MAX_CANDIDATES)
            .map(|key| self.candidate(key, None))
            .collect();
        Hold { reason, candidates }
    }

    fn suggest_wording(&self, label: &str) -> Vec<Candidate<'_>> {
        let tokens = wording_tokens(label);
        if !tokens
            .iter()
            .any(|token| token.chars().count() >= 4 && token.chars().all(char::is_alphabetic))
        {
            return Vec::new();
        }
        let mut same_words = Vec::new();
        let mut possible_typos = Vec::new();
        for (key, entry) in self.entries.iter().filter(|(_, entry)| entry.active) {
            if entry.wording == tokens {
                same_words.push(key);
                if same_words.len() == MAX_CANDIDATES {
                    break;
                }
            } else if possible_typos.len() < MAX_CANDIDATES
                && differs_by_one_word_edit(&tokens, &entry.wording)
            {
                possible_typos.push(key);
            }
        }
        same_words
            .into_iter()
            .chain(possible_typos)
            .take(MAX_CANDIDATES)
            .map(|key| self.candidate(key, Some("similar_wording")))
            .collect()
    }

    pub(super) fn small_catalog_candidates(&self) -> Vec<Candidate<'_>> {
        let active: Vec<_> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.active)
            .take(MAX_CANDIDATES + 1)
            .map(|(key, _)| key)
            .collect();
        if active.len() > MAX_CANDIDATES {
            return Vec::new();
        }
        active
            .into_iter()
            .map(|key| self.candidate(key, None))
            .collect()
    }

    fn candidate(&self, key: &Key, reason: Option<&'static str>) -> Candidate<'_> {
        let entry = &self.entries[key];
        Candidate {
            product_id: key.product.to_string(),
            variant_id: key.variant.map(|variant| variant.to_string()),
            name: &entry.name,
            sku: entry.sku.as_deref(),
            reason,
        }
    }
}
