use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde::{Deserialize, de::DeserializeOwned};
use tokio::time::timeout;

use crate::wire::{Data, deserialize_id, deserialize_optional_id};
use crate::{ClientError, DesktopClient};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReferenceRow {
    #[serde(deserialize_with = "deserialize_id")]
    id: u64,
    #[serde(
        default,
        alias = "organization_id",
        deserialize_with = "deserialize_optional_id"
    )]
    organization_id: Option<u64>,
    #[serde(
        default,
        alias = "company_id",
        deserialize_with = "deserialize_optional_id"
    )]
    company_id: Option<u64>,
    pub(crate) code: Option<String>,
    pub(crate) name: Option<String>,
}

impl DesktopClient {
    pub(crate) async fn account_references(
        &self,
        bearer: &str,
        organization_id: u64,
        company_id: u64,
    ) -> Result<HashMap<u64, ReferenceRow>, ClientError> {
        let parameters = [
            ("organizationId", organization_id.to_string()),
            ("companyId", company_id.to_string()),
        ];
        let rows = self
            .reference_rows::<ReferenceRow>(bearer, "/api/query/account-accounts", &parameters)
            .await?;
        Ok(unique_references(rows.into_iter().filter(|row| {
            row.organization_id == Some(organization_id) && row.company_id == Some(company_id)
        })))
    }

    pub(crate) async fn currency_codes(
        &self,
        bearer: &str,
        organization_id: u64,
        company_id: u64,
    ) -> Result<HashMap<u64, String>, ClientError> {
        // This is the web's authenticated tenant-wide currency catalog.
        // Its positive IDs exclude the pre-tenant code-only catalog.
        let rows = self
            .reference_rows::<ReferenceRow>(bearer, "/api/bootstrap/currencies", &[])
            .await?;
        let currencies = unique_references(rows.into_iter().filter(|row| {
            row.organization_id.is_none_or(|id| id == organization_id)
                && row.company_id.is_none_or(|id| id == company_id)
                && row.code.as_deref().is_some_and(|code| {
                    code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_alphabetic())
                })
        }));
        Ok(currencies
            .into_iter()
            .filter_map(|(id, row)| row.code.map(|code| (id, code)))
            .collect())
    }

    pub(crate) async fn reference_rows<T: DeserializeOwned>(
        &self,
        bearer: &str,
        path: &str,
        parameters: &[(&str, String)],
    ) -> Result<Vec<T>, ClientError> {
        let result = timeout(
            Duration::from_secs(3),
            self.get::<Data<Vec<T>>>(bearer, path, parameters),
        )
        .await;
        match result {
            Ok(Ok(response)) => Ok(response.data),
            Ok(Err(ClientError::Unauthenticated)) => Err(ClientError::Unauthenticated),
            _ => Ok(Vec::new()),
        }
    }
}

fn unique_references(references: impl Iterator<Item = ReferenceRow>) -> HashMap<u64, ReferenceRow> {
    let mut duplicates = HashSet::new();
    let mut rows = HashMap::new();
    for reference in references {
        let id = reference.id;
        if duplicates.contains(&id) {
            continue;
        }
        if rows.insert(id, reference).is_some() {
            duplicates.insert(id);
            rows.remove(&id);
        }
    }
    rows
}
