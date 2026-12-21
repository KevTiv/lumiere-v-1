//! Confirmed scalar values are the baseline for subsequent ERP-owned cell edits.
use super::{changed, Book, Field, KEY};
use crate::{
    error::ApiError,
    routes::spreadsheet_writeback::{WritebackChange, WritebackEdit},
};
use deadpool_postgres::GenericClient;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

type Values = BTreeMap<String, String>;
#[derive(Serialize, Deserialize)]
pub(super) struct Column {
    pub sheet: String,
    pub match_header: String,
    pub value_header: String,
    pub field: Field,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Plan {
    column: Column,
    keys: Vec<String>,
    before: Values,
    changed_values: Values,
}

impl Column {
    pub fn from_book(book: &Value, value_header: String, field: Field) -> Result<Self, ApiError> {
        let sheet = book["sheetName"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(changed)?
            .to_owned();
        let match_header = book["rowKeyColumn"]
            .as_str()
            .ok_or_else(changed)?
            .to_owned();
        if value_header.is_empty()
            || value_header.len() > 255
            || value_header == match_header
            || book["mapping"].get(&value_header).is_some()
        {
            return Err(ApiError::BadRequest(
                "Choose an unmapped workbook column for ERP output.".into(),
            ));
        }
        Ok(Self {
            sheet,
            match_header,
            value_header,
            field,
        })
    }

    async fn baselines(
        &self,
        book: &Book,
        db: &impl GenericClient,
        keys: &[String],
    ) -> Result<Values, ApiError> {
        let scope = format!("{KEY} AND sheet_name=$4 AND match_header=$5 AND value_header=$6");
        let different = db
            .query_opt(
                &format!(
                    "SELECT 1 FROM lumiere_platform.sales_workbook_remote_cell
            WHERE {scope} AND source_field<>$7 LIMIT 1"
                ),
                &[
                    &book.org,
                    &book.company,
                    &book.id,
                    &self.sheet,
                    &self.match_header,
                    &self.value_header,
                    &self.field.name(),
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        if different.is_some() {
            return Err(ApiError::Conflict(
                "This column already contains values published for a different ERP field.".into(),
            ));
        }
        let sql = format!(
            "SELECT row_key,published_value FROM lumiere_platform.sales_workbook_remote_cell
            WHERE {scope} AND row_key=ANY($7::text[])"
        );
        let rows = db
            .query(
                &sql,
                &[
                    &book.org,
                    &book.company,
                    &book.id,
                    &self.sheet,
                    &self.match_header,
                    &self.value_header,
                    &keys,
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        Ok(rows
            .into_iter()
            .map(|r| (r.get("row_key"), r.get("published_value")))
            .collect())
    }

    pub async fn prepare(
        self,
        book: &Book,
        db: &impl GenericClient,
        edits: &mut [WritebackEdit],
    ) -> Result<Plan, ApiError> {
        let keys = edits.iter().map(|e| e.key.clone()).collect::<Vec<_>>();
        let before = self.baselines(book, db, &keys).await?;
        for edit in edits {
            edit.expected_previous = before.get(&edit.key).cloned();
        }
        Ok(Plan {
            column: self,
            keys,
            before,
            changed_values: Values::new(),
        })
    }
}

impl Plan {
    pub fn record_changes(&mut self, changes: &[WritebackChange]) {
        // Pre-existing matching values can remain in the file; only an actual edit
        // establishes new ownership. Previously owned unchanged values remain owned.
        self.changed_values = changes
            .iter()
            .filter(|c| c.previous != c.value)
            .map(|c| (c.key.clone(), c.value.clone()))
            .collect();
    }
    pub async fn recheck(&self, book: &Book, db: &impl GenericClient) -> Result<(), ApiError> {
        if self.before != self.column.baselines(book, db, &self.keys).await? {
            return Err(changed());
        }
        Ok(())
    }
    pub async fn record_publication(
        &self,
        book: &Book,
        db: &impl GenericClient,
    ) -> Result<(), ApiError> {
        if self.changed_values.is_empty() {
            return Ok(());
        }
        let (keys, values): (Vec<_>, Vec<_>) = self.changed_values.iter().unzip();
        db.execute("INSERT INTO lumiere_platform.sales_workbook_remote_cell
              (organization_id,company_id,workbook_id,sheet_name,match_header,value_header,source_field,row_key,published_value)
              SELECT $1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,cell.key,cell.value
              FROM unnest($8::text[], $9::text[]) AS cell(key,value)
              ON CONFLICT (organization_id,company_id,workbook_id,sheet_name,match_header,value_header,row_key)
              DO UPDATE SET published_value=EXCLUDED.published_value",
              &[
                  &book.org, &book.company, &book.id, &self.column.sheet, &self.column.match_header,
                  &self.column.value_header, &self.column.field.name(), &keys, &values,
              ]).await.map_err(ApiError::internal)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn editable_output_has_its_own_column_and_claims_only_changed_cells() {
        let book = json!({"sheetName":"Sales","rowKeyColumn":"Key","mapping":{"Units":"quantity"}});
        assert!(Column::from_book(&book, "Key".into(), Field::OrderId).is_err());
        assert!(Column::from_book(&book, "Units".into(), Field::OrderId).is_err());
        let column = Column::from_book(&book, "Result".into(), Field::ImportStatus).unwrap();
        let mut plan = Plan {
            column,
            keys: vec!["we-wrote".into(), "already-present".into()],
            before: Values::new(),
            changed_values: Values::new(),
        };
        plan.record_changes(&[
            WritebackChange {
                coordinate: "C2".into(),
                key: "we-wrote".into(),
                previous: "".into(),
                value: "created".into(),
            },
            WritebackChange {
                coordinate: "C3".into(),
                key: "already-present".into(),
                previous: "created".into(),
                value: "created".into(),
            },
        ]);
        assert_eq!(plan.changed_values.len(), 1);
        assert_eq!(plan.changed_values["we-wrote"], "created");
    }
}
