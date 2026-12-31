use std::collections::HashSet;

use serde::{Deserialize, Deserializer, de::Error};
use serde_json::Value;

use crate::ClientError;

#[derive(Clone, Debug)]
pub struct Company {
    pub id: u64,
    pub name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompanyRow {
    #[serde(deserialize_with = "deserialize_id")]
    id: u64,
    #[serde(alias = "organization_id", deserialize_with = "deserialize_id")]
    organization_id: u64,
    name: Option<String>,
    #[serde(default, alias = "is_parent")]
    is_parent: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub name: String,
    pub email: String,
    pub language: String,
    pub timezone: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Data<T> {
    pub data: T,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionAccess {
    identity_hex: String,
    organization_id: Option<u64>,
    field_access: Option<FieldAccess>,
}

impl SessionAccess {
    pub(crate) fn verified(self) -> Result<(String, u64, FieldAccess), ClientError> {
        let organization_id = self.organization_id.ok_or(ClientError::NoOrganization)?;
        let access = self.field_access.ok_or(ClientError::Denied)?;
        let identity_hex = self.identity_hex.to_ascii_lowercase();
        if organization_id == 0
            || identity_hex.len() != 64
            || !identity_hex.bytes().all(|byte| byte.is_ascii_hexdigit())
            || access.organization_id != organization_id
            || !access.identity_hex.eq_ignore_ascii_case(&identity_hex)
        {
            return Err(ClientError::InvalidResponse);
        }
        Ok((identity_hex, organization_id, access))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FieldAccess {
    organization_id: u64,
    identity_hex: String,
    pub role_name: String,
    pub role_ids: Vec<u64>,
    pub role_permissions: Vec<String>,
    pub org_permissions: Vec<Permission>,
    pub field_permissions: Vec<FieldRule>,
    pub is_superuser: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Permission {
    pub resource: String,
    pub action: String,
    pub allow: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldRule {
    pub resource: String,
    pub action: String,
    pub allowed_fields: Vec<String>,
    pub subject_user_hex: Option<String>,
    pub subject_role_id: Option<u64>,
}

pub(crate) fn allowed_companies(
    mut companies: Vec<CompanyRow>,
    memberships: &[Value],
    org: u64,
    organization_wide: bool,
) -> Result<Vec<Company>, ClientError> {
    let [membership] = memberships else {
        return Err(ClientError::Denied);
    };
    if row_id(membership, "organizationId", "organization_id")? != Some(org)
        || aliased(membership, "isActive", "is_active")?
            .is_some_and(|active| active.as_bool() != Some(true))
    {
        return Err(ClientError::InvalidResponse);
    }

    let mut ids = HashSet::new();
    if companies
        .iter()
        .any(|company| company.organization_id != org || !ids.insert(company.id))
    {
        return Err(ClientError::InvalidResponse);
    }
    companies.sort_by_key(|row| (row.is_parent != Some(true), row.id));

    if !organization_wide {
        // A missing projection withholds the company information. An explicit
        // null membership follows the server's parent-first default.
        let Some(company) = aliased(membership, "companyId", "company_id")? else {
            return Ok(Vec::new());
        };
        match option_id(company)? {
            Some(id) => companies.retain(|row| row.id == id),
            None => {
                if companies.len() > 1 && companies.iter().any(|row| row.is_parent.is_none()) {
                    return Ok(Vec::new());
                }
                companies.truncate(1);
            }
        }
    }

    Ok(companies
        .into_iter()
        .map(|row| Company {
            id: row.id,
            name: row.name,
        })
        .collect())
}

pub(crate) fn read_scope_matches(row: &Value, org: u64, company: u64) -> bool {
    if row_id(row, "organizationId", "organization_id") != Ok(Some(org))
        || row_id(row, "id", "id").ok().flatten().is_none()
    {
        return false;
    }
    // Company scope is enforced on the API. A projection may hide that field.
    match row_id(row, "companyId", "company_id") {
        Ok(Some(id)) => id == company,
        Ok(None) => true,
        Err(_) => false,
    }
}

pub(crate) fn deserialize_id<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    decode_id(&Value::deserialize(deserializer)?)
        .ok_or_else(|| D::Error::custom("expected a positive u64"))
}

pub(crate) fn deserialize_optional_id<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u64>, D::Error> {
    option_id(&Value::deserialize(deserializer)?).map_err(D::Error::custom)
}

pub(crate) fn row_id(row: &Value, camel: &str, snake: &str) -> Result<Option<u64>, ClientError> {
    match aliased(row, camel, snake)? {
        Some(value) => option_id(value),
        None => Ok(None),
    }
}

pub(crate) fn identity_value(value: &Value) -> Option<String> {
    normalized_identity(value.get("__identity__").unwrap_or(value).as_str()?)
}

pub(crate) fn normalized_identity(value: &str) -> Option<String> {
    let value = value
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    (value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| value.to_ascii_lowercase())
}

pub(crate) fn aliased<'a>(
    row: &'a Value,
    camel: &str,
    snake: &str,
) -> Result<Option<&'a Value>, ClientError> {
    match (row.get(camel), row.get(snake)) {
        (Some(camel), Some(snake)) if camel != snake => Err(ClientError::InvalidResponse),
        (camel, snake) => Ok(camel.or(snake)),
    }
}

fn decode_id(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|id| *id > 0)
}

// SQL wire modes encode a nullable u64 as null, a scalar or a tagged option.
pub(crate) fn option_id(value: &Value) -> Result<Option<u64>, ClientError> {
    if value.is_null() {
        return Ok(None);
    }
    if let Some(object) = value.as_object() {
        if object.len() != 1 {
            return Err(ClientError::InvalidResponse);
        }
        if object.contains_key("none") || object.contains_key("None") {
            return Ok(None);
        }
        if let Some(inner) = object.get("some").or_else(|| object.get("Some")) {
            let item = match inner.as_array() {
                Some(items) => {
                    let [item] = items.as_slice() else {
                        return Err(ClientError::InvalidResponse);
                    };
                    item
                }
                None => inner,
            };
            return decode_id(item)
                .map(Some)
                .ok_or(ClientError::InvalidResponse);
        }
    }
    decode_id(value)
        .map(Some)
        .ok_or(ClientError::InvalidResponse)
}
