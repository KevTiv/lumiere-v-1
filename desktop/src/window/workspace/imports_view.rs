use gpui::{App, ClickEvent, Div, Window, div, prelude::*};
use lumiere_desktop_client::imports::{
    ImportAssessment, ImportAssessmentPurpose, ImportAssessmentStatus, ImportJob,
    ImportJobErrorPage,
};

use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewBuilder, ViewRow};

const MISSING: &str = "—";

pub(super) fn import_history_table<'a>(
    jobs: impl IntoIterator<Item = &'a ImportJob>,
    selected: Option<u64>,
    empty: &'static str,
    on_open: impl Fn(u64, &ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    use ColumnKind::{Money, Status, Text};
    let rows = jobs
        .into_iter()
        .map(|job| {
            ViewRow::new(
                job.id,
                [
                    format!("#{}", job.id),
                    file_name(job).to_owned(),
                    job.table_name.clone(),
                    status_label(&job.status).into(),
                    job.total_rows.to_string(),
                    job.imported_rows.to_string(),
                    job.error_rows.to_string(),
                ],
            )
        })
        .collect();
    ViewBuilder::new(
        "import-job-history",
        vec![
            Column::new("Import job", Text, 166.),
            Column::new("File", Text, 222.),
            Column::new("Table", Text, 148.),
            Column::new("Status", Status, 132.),
            Column::new("Total rows", Money, 92.),
            Column::new("Imported", Money, 88.),
            Column::new("Errors", Money, 76.),
        ],
    )
    .rows(rows)
    .selected(selected)
    .empty(empty)
    .build(on_open)
}

pub(super) fn import_job_summary(job: &ImportJob) -> Div {
    let mut detail = DetailBuilder::new()
        .columns(2)
        .field("Import job", format!("#{}", job.id))
        .field("Status", status_label(&job.status))
        .field("File", file_name(job).to_owned())
        .field("Table", job.table_name.clone())
        .field("Total rows", job.total_rows.to_string())
        .field("Imported", job.imported_rows.to_string())
        .field("Rows with errors", job.error_rows.to_string());
    if let Some(company_id) = job.company_id {
        detail = detail.field("Company ID", company_id.to_string());
    }
    detail.build()
}

pub(super) fn import_error_rows(page: &ImportJobErrorPage) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .children(page.errors.iter().map(|error| {
            let label = match &error.field_name {
                Some(field) => format!("Row {} · {field}", error.row_number),
                None => format!("Row {}", error.row_number),
            };
            DetailBuilder::new()
                .field(label, error.error_message.clone())
                .build()
        }))
}

pub(super) fn assessment_history_table(
    assessments: &[ImportAssessment],
    selected: Option<&str>,
    on_open: impl Fn(&str, &ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    use ColumnKind::{Date, Money, Status, Text};
    let mut keys = Vec::with_capacity(assessments.len());
    let mut current = None;
    let rows = assessments
        .iter()
        .enumerate()
        .map(|(index, assessment)| {
            let id = index as u64;
            if selected == Some(assessment.request_id.as_str()) {
                current = Some(id);
            }
            keys.push(assessment.request_id.clone());
            let file = match assessment.files.as_slice() {
                [] => MISSING.to_owned(),
                [file] => file.file_name.clone(),
                [first, rest @ ..] => format!("{} (+{})", first.file_name, rest.len()),
            };
            ViewRow::new(
                id,
                [
                    file,
                    assessment.created_at.clone(),
                    assessment_status(assessment.status).into(),
                    assessment_purpose(assessment.purpose).into(),
                    assessment.reviews.len().to_string(),
                ],
            )
        })
        .collect();
    ViewBuilder::new(
        "saved-import-assessments",
        vec![
            Column::new("Source files", Text, 260.),
            Column::new("Created", Date, 216.),
            Column::new("Status", Status, 158.),
            Column::new("Purpose", Text, 136.),
            Column::new("Reviews", Money, 90.),
        ],
    )
    .rows(rows)
    .selected(current)
    .empty("No saved assessments on this page")
    .build(move |index, event, window, cx| {
        if let Some(key) = keys.get(index as usize) {
            on_open(key, event, window, cx);
        }
    })
}

pub(super) fn assessment_detail(assessment: &ImportAssessment) -> Div {
    use ColumnKind::{Money, Text};
    let mut summary = DetailBuilder::new()
        .columns(2)
        .field("Status", assessment_status(assessment.status))
        .field("Purpose", assessment_purpose(assessment.purpose))
        .field("Created", assessment.created_at.clone())
        .field("Request ID", assessment.request_id.clone());
    if let Some(message) = &assessment.error {
        summary = summary.field("Assessment issue", message.clone());
    }
    let files = assessment
        .files
        .iter()
        .enumerate()
        .map(|(index, file)| {
            ViewRow::new(
                index as u64,
                [file.file_name.clone(), file.size.to_string()],
            )
        })
        .collect();
    let reviews = assessment
        .reviews
        .iter()
        .map(|review| {
            ViewRow::new(
                review.id,
                [
                    review.title.clone(),
                    review.target_entity.clone(),
                    review.total.to_string(),
                    review.pending.to_string(),
                    review.confirmed.to_string(),
                    review.excluded.to_string(),
                ],
            )
        })
        .collect();
    let heading = |text| {
        div()
            .text_sm()
            .font_weight(gpui::FontWeight::SEMIBOLD)
            .child(text)
    };
    div()
        .flex()
        .flex_col()
        .gap_3()
        .child(summary.build())
        .child(heading("Source files"))
        .child(
            ViewBuilder::new(
                "assessment-source-files",
                vec![
                    Column::new("File", Text, 352.),
                    Column::new("Bytes", Money, 114.),
                ],
            )
            .rows(files)
            .empty("No source files available")
            .build_read_only(),
        )
        .child(heading("Reviews"))
        .child(
            ViewBuilder::new(
                "assessment-reviews",
                vec![
                    Column::new("Review", Text, 175.),
                    Column::new("Target", Text, 117.),
                    Column::new("Total", Money, 65.),
                    Column::new("Pending", Money, 80.),
                    Column::new("Confirmed", Money, 88.),
                    Column::new("Excluded", Money, 81.),
                ],
            )
            .rows(reviews)
            .empty("No saved reviews")
            .build_read_only(),
        )
        .when(!assessment.warnings.is_empty(), |body| {
            body.child(heading("Warnings")).children(
                assessment
                    .warnings
                    .iter()
                    .map(|warning| div().text_sm().child(warning.clone())),
            )
        })
}

fn assessment_status(status: ImportAssessmentStatus) -> &'static str {
    match status {
        ImportAssessmentStatus::AwaitingDecision => "Awaiting decision",
        ImportAssessmentStatus::Saved => "Saved",
        ImportAssessmentStatus::NeedsReview => "Needs review",
        ImportAssessmentStatus::InspectionReady => "Inspection ready",
        ImportAssessmentStatus::Failed => "Failed",
    }
}

fn assessment_purpose(purpose: Option<ImportAssessmentPurpose>) -> &'static str {
    match purpose {
        Some(ImportAssessmentPurpose::PrepareImport) => "Prepare import",
        Some(ImportAssessmentPurpose::InspectOnly) => "Inspect only",
        Some(ImportAssessmentPurpose::Other) => "Other",
        None => MISSING,
    }
}

pub(super) fn matches_import_query(job: &ImportJob, query: &str) -> bool {
    query.is_empty()
        || query.trim_start_matches('#').parse::<u64>() == Ok(job.id)
        || job
            .file_name
            .as_ref()
            .is_some_and(|name| name.to_lowercase().contains(query))
        || job.table_name.to_lowercase().contains(query)
        || status_label(&job.status).to_lowercase().contains(query)
}

fn file_name(job: &ImportJob) -> &str {
    job.file_name
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(MISSING)
}

fn status_label(status: &str) -> &'static str {
    match status {
        "pending" => "Pending",
        "success" => "Success",
        "partial" => "Partial",
        "failed" => "Failed",
        "rolled_back" => "Rolled back",
        _ => "Status unavailable",
    }
}
