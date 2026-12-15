use serde_json::Value;
use stdb_client::{StdbClient, StdbClientError};

use super::{
    core::{CategorySource, FeedError, Scope},
    generated_category::{SNAPSHOT_COLUMNS, TABLE},
    rows,
};
use crate::cold_tier::{commit_projection, projection_worker};

const MAX_SOURCE_ROWS: usize = 10_000;
const MAX_SOURCE_BYTES: usize = 4 * 1024 * 1024;

pub struct StdbCategorySource<'a> {
    pub client: &'a StdbClient,
    pub scope: &'a Scope,
}

fn invalid(error: impl std::fmt::Display) -> FeedError {
    FeedError::InvalidSource(error.to_string())
}

impl StdbCategorySource<'_> {
    /// Bound the response before deserializing and reject a truncated source
    /// even if company or soft-delete filtering leaves very few visible rows.
    async fn bounded_rows(&self, sql: &str) -> Result<Vec<Value>, FeedError> {
        let client = self
            .client
            .with_query_limits(MAX_SOURCE_ROWS + 1, MAX_SOURCE_BYTES)
            .map_err(invalid)?;
        let result = client
            .query_sql(&format!("{sql} LIMIT {}", MAX_SOURCE_ROWS + 1))
            .await
            .map_err(|error| {
                if matches!(
                    error.downcast_ref::<StdbClientError>(),
                    Some(StdbClientError::QueryByteLimit)
                ) {
                    FeedError::Reset
                } else {
                    invalid(error)
                }
            })?;
        if result.len() > MAX_SOURCE_ROWS {
            return Err(FeedError::Reset);
        }
        Ok(result)
    }
}

impl CategorySource for StdbCategorySource<'_> {
    async fn watermark(&self) -> Result<u64, FeedError> {
        let organization = super::core::parse_cursor(&self.scope.organization_id)?;
        let rows = self.client.query_sql(&format!("SELECT organization_id, next_sequence FROM organization_commit_cursor WHERE organization_id = {organization}")).await.map_err(invalid)?;
        match rows.as_slice() {
            [] => Ok(0),
            [row] if rows::number(&row["organizationId"])? == organization => {
                rows::number(&row["nextSequence"])?
                    .checked_sub(1)
                    .ok_or_else(|| invalid("invalid organization cursor"))
            }
            _ => Err(invalid("organization cursor cardinality/scope mismatch")),
        }
    }

    async fn snapshot_rows(&self) -> Result<Vec<Value>, FeedError> {
        let organization = super::core::parse_cursor(&self.scope.organization_id)?;
        let company = self
            .scope
            .company_id
            .as_deref()
            .ok_or_else(|| invalid("company scope required"))?;
        super::core::parse_cursor(company)?;
        // STDB does not accept SQL NULL comparisons on SATS Option columns.
        // Narrow by organization, then project only shared and selected-company
        // live rows. Apply the visible limit after these filters.
        let query = format!(
            "SELECT {SNAPSHOT_COLUMNS} FROM {TABLE} WHERE organization_id = {organization}"
        );
        let rows = self.bounded_rows(&query).await?;
        let mut output = Vec::new();
        let mut identities = std::collections::BTreeSet::new();
        for row in rows {
            if let Some(change) = rows::project(&row, self.scope)? {
                if change["operation"] == "delete" {
                    continue;
                }
                let row = change["row"].clone();
                if !identities.insert(row["id"].clone().to_string()) {
                    return Err(invalid("duplicate snapshot identity"));
                }
                output.push(row);
            }
        }
        Ok(output)
    }

    async fn commit_changes(&self, sequence: u64) -> Result<Vec<Value>, FeedError> {
        let organization = super::core::parse_cursor(&self.scope.organization_id)?;
        let commits = self.client.query_sql(&format!("SELECT * FROM organization_commit WHERE organization_id = {organization} AND sequence = {sequence}")).await.map_err(invalid)?;
        let commit = match commits.as_slice() {
            [] => return Err(FeedError::Reset),
            [row] => projection_worker::parse_commit(row).map_err(invalid)?,
            _ => return Err(invalid("duplicate organization commit")),
        };
        if commit.organization_id != organization || commit.sequence != sequence {
            return Err(invalid("foreign commit"));
        }
        if commit.row_change_count as usize > MAX_SOURCE_ROWS {
            return Err(FeedError::Reset);
        }
        let changes = self
            .bounded_rows(&format!(
                "SELECT * FROM organization_row_change WHERE organization_id = {organization} AND commit_sequence = {sequence}"
            ))
            .await?;
        let mut changes = changes
            .iter()
            .map(projection_worker::parse_change)
            .collect::<Result<Vec<_>, _>>()
            .map_err(invalid)?;
        changes.sort_by_key(|change| change.ordinal);
        if changes.len() != commit.row_change_count as usize {
            return Err(FeedError::Reset);
        }
        commit_projection::validate_replay(&commit, &changes).map_err(invalid)?;
        let mut output = Vec::new();
        for change in changes
            .into_iter()
            .filter(|change| change.table_name == TABLE)
        {
            // Physical category deletion is not a current domain workflow. Without
            // its previous company identity, a bare tombstone cannot prove visibility.
            if change.change_kind != "upsert" {
                return Err(FeedError::Reset);
            }
            let row: Value = serde_json::from_str(
                change
                    .row_json
                    .as_deref()
                    .ok_or_else(|| invalid("missing category row"))?,
            )
            .map_err(invalid)?;
            if let Some(change) = rows::project(&row, self.scope)? {
                output.push(change);
            }
        }
        Ok(output)
    }
}
