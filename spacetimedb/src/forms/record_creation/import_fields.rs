//! Resolve workbook columns once against the shared Sales creation form.

use super::{
    effective_validation, form, form_config, form_config_field, form_role_config,
    insert_new_record_fields, validate_custom_field_value, validate_type, CreationOption,
    FieldType, FieldValidation, RecordCustomFieldEntry, MAX_CUSTOM_FIELD_ENTRIES,
};
use serde_json::Value;
use spacetimedb::ReducerContext;
use std::collections::HashSet;

pub(crate) struct SalesImportField {
    column: usize,
    key: String,
    field_type: FieldType,
    validation: FieldValidation,
    options: Vec<CreationOption>,
}

impl SalesImportField {
    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    pub(crate) fn parse_row(
        &self,
        row: &[String],
    ) -> Result<Option<RecordCustomFieldEntry>, String> {
        let raw = row.get(self.column).map(String::as_str).unwrap_or("");
        let value = self.parse_value(raw)?;
        let value_json = value.to_string();
        validate_type(&self.key, &self.field_type, &value, &self.options)?;
        validate_custom_field_value(&self.key, &self.field_type, &self.validation, &value_json)?;
        Ok((!value.is_null()).then(|| RecordCustomFieldEntry {
            field_key: self.key.clone(),
            value_json,
        }))
    }

    fn parse_value(&self, raw: &str) -> Result<Value, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(Value::Null);
        }
        match self.field_type {
            FieldType::Number | FieldType::Rating | FieldType::Slider => trimmed
                .parse::<serde_json::Number>()
                .map(Value::Number)
                .map_err(|_| format!("{} requires a number", self.key)),
            FieldType::Checkbox | FieldType::Switch => {
                match trimmed.to_ascii_lowercase().as_str() {
                    "true" | "1" => Ok(Value::Bool(true)),
                    "false" | "0" => Ok(Value::Bool(false)),
                    _ => Err(format!("{} requires true or false", self.key)),
                }
            }
            FieldType::Date | FieldType::Time | FieldType::DateTime => {
                Ok(Value::String(trimmed.into()))
            }
            _ => Ok(Value::String(raw.into())),
        }
    }
}

pub(crate) fn is_custom_import_column(header: &str) -> bool {
    header
        .trim()
        .get(.."custom:".len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("custom:"))
}

pub(crate) fn sales_import_fields(
    ctx: &ReducerContext,
    organization_id: u64,
    headers: &[String],
) -> Result<Vec<SalesImportField>, String> {
    let columns: Vec<_> = headers
        .iter()
        .enumerate()
        .filter(|(_, key)| is_custom_import_column(key))
        .collect();
    if columns.is_empty() {
        return Ok(Vec::new());
    }
    let keys: HashSet<_> = columns.iter().map(|(_, key)| key.as_str()).collect();
    if keys.len() != columns.len()
        || keys.len() > MAX_CUSTOM_FIELD_ENTRIES
        || keys
            .iter()
            .any(|key| !key.starts_with("custom:") || key.trim() != *key)
    {
        return Err("invalid or duplicate Sales custom-field columns".into());
    }
    let (module_id, form_id) = form("sale_order")?;
    let mut configurations = ctx
        .db
        .form_config()
        .form_config_by_organization()
        .filter(&organization_id)
        .filter(|config| {
            config.module_id == module_id && config.form_id == form_id && config.is_active
        });
    let config = configurations
        .next()
        .ok_or("publish the Sales order form before importing shared custom fields")?;
    if configurations.next().is_some() {
        return Err("the active Sales order form is ambiguous".into());
    }
    let roles: HashSet<_> =
        crate::core::permissions::effective_roles(ctx, organization_id, ctx.sender())?
            .iter()
            .map(|role| role.id.to_string())
            .collect();
    let policies: Vec<(Vec<String>, Vec<String>)> = ctx
        .db
        .form_role_config()
        .form_role_config_by_organization()
        .filter(&organization_id)
        .filter(|policy| {
            policy.configuration_id == config.id
                && policy.is_active
                && roles.contains(&policy.role_id)
        })
        .map(|policy| {
            Ok((
                serde_json::from_str(&policy.enabled_fields_json)
                    .map_err(|_| "invalid Sales form role policy")?,
                serde_json::from_str(&policy.required_fields_json)
                    .map_err(|_| "invalid Sales form role policy")?,
            ))
        })
        .collect::<Result<_, String>>()?;
    let fields: Vec<_> = ctx
        .db
        .form_config_field()
        .form_config_field_by_organization()
        .filter(&organization_id)
        .filter(|field| {
            field.configuration_id == config.id
                && field.is_enabled
                && field.field_id.starts_with("custom:")
        })
        .collect();
    let validation_for = |field: &super::super::FormConfigField| {
        effective_validation(
            &field.validation_json,
            policies
                .iter()
                .any(|(_, required)| required.contains(&field.field_id)),
        )
    };
    for field in &fields {
        if !keys.contains(field.field_id.as_str()) && validation_for(field)?.required {
            return Err(format!("{} requires a mapped column", field.field_id));
        }
    }
    columns
        .into_iter()
        .map(|(column, key)| {
            let mut matching = fields.iter().filter(|field| &field.field_id == key);
            let field = matching
                .next()
                .ok_or_else(|| format!("{key} is unavailable on the shared Sales order form"))?;
            if matching.next().is_some()
                || policies.iter().any(|(enabled, _)| !enabled.contains(key))
                || !matches!(field.visibility_json.trim(), "" | "{}")
            {
                return Err(format!("{key} is unavailable for this Sales import"));
            }
            if !matches!(
                field.field_type,
                FieldType::Text
                    | FieldType::Textarea
                    | FieldType::Email
                    | FieldType::Tel
                    | FieldType::Url
                    | FieldType::Number
                    | FieldType::Rating
                    | FieldType::Slider
                    | FieldType::Select
                    | FieldType::Radio
                    | FieldType::Checkbox
                    | FieldType::Switch
                    | FieldType::Date
                    | FieldType::Time
                    | FieldType::DateTime
            ) {
                return Err(format!("{key} has an unsupported Sales import type"));
            }
            let validation = validation_for(field)?;
            if validation
                .pattern
                .as_deref()
                .is_some_and(|pattern| !pattern.is_empty() && pattern != "email")
            {
                return Err(format!("{key} has an unsupported validation pattern"));
            }
            Ok(SalesImportField {
                column,
                key: key.clone(),
                field_type: field.field_type.clone(),
                validation,
                options: serde_json::from_str(&field.options_json)
                    .map_err(|_| "invalid shared Sales field options")?,
            })
        })
        .collect()
}

/// The tracked import captures these values with the order and exact job row.
pub(crate) fn persist_sales_import_fields(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    record_id: u64,
    entries: &[RecordCustomFieldEntry],
) {
    insert_new_record_fields(
        ctx,
        organization_id,
        company_id,
        "sale_order",
        record_id,
        entries,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(field_type: FieldType, raw: &str) -> Result<Option<String>, String> {
        SalesImportField {
            column: 0,
            key: "custom:field".into(),
            field_type,
            validation: FieldValidation::default(),
            options: vec![CreationOption {
                value: "Market".into(),
                disabled: false,
            }],
        }
        .parse_row(&[raw.into()])
        .map(|entry| entry.map(|entry| entry.value_json))
    }

    #[test]
    fn sales_import_retains_text_and_distinguishes_empty_from_zero() -> Result<(), String> {
        assert_eq!(parse(FieldType::Text, " 0017 ")?, Some("\" 0017 \"".into()));
        assert_eq!(parse(FieldType::Number, " 0 ")?, Some("0".into()));
        assert_eq!(parse(FieldType::Number, "")?, None);
        assert_eq!(parse(FieldType::Checkbox, "false")?, Some("false".into()));
        assert!(parse(FieldType::Number, "N/A").is_err());
        assert!(parse(FieldType::Date, "2026-02-31").is_err());
        assert!(parse(FieldType::Select, "Other").is_err());
        assert_eq!(
            parse(FieldType::Select, "Market")?,
            Some("\"Market\"".into())
        );
        Ok(())
    }
}
