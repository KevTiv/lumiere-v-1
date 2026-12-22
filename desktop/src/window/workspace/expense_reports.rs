use chrono::{DateTime, Utc};
use lumiere_desktop_client::{
    DesktopClient,
    expense_reports::{
        ExpenseReport, ExpenseReportDecisionCheckpoint, ExpenseReportDecisionEffect,
        ExpenseReportError, ExpenseReportSubmission,
    },
};
use serde::{Deserialize, Serialize};

use super::*;
use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewRow};

mod decisions;
use decisions::{DecisionEditor, read_pending_decision, report_decision_store};

type ReportStore = super::super::checkpoint::CheckpointStore<ReportCheckpoint>;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct ReportCheckpoint {
    id: u64,
    request: String,
}

#[derive(Default)]
pub(super) struct ReportWorkspace {
    rows: Load<Vec<ExpenseReport>>,
    pending: Load<Option<ReportCheckpoint>>,
    pending_decision: Load<Option<ExpenseReportDecisionCheckpoint>>,
    can_retry: bool,
}

pub(super) struct ReportEditor {
    id: u64,
    report: Load<Scoped<ExpenseReport>>,
    confirming: bool,
    error: Option<String>,
    decision: Option<DecisionEditor>,
    decision_notice: Option<String>,
    queued_task: Option<u64>,
}

pub(crate) enum ReportEvent {
    List {
        rows: Result<Vec<ExpenseReport>, ClientError>,
        pending: Result<Option<ReportCheckpoint>, String>,
        pending_decision: Result<Option<ExpenseReportDecisionCheckpoint>, String>,
        detail: Option<(u64, Result<Scoped<ExpenseReport>, ClientError>)>,
    },
    Detail(u64, Result<Scoped<ExpenseReport>, ClientError>),
    Checked {
        id: u64,
        result: Result<ReportOutcome, String>,
        pending: Result<Option<ReportCheckpoint>, String>,
    },
    DecisionChecked {
        id: u64,
        result: Result<Option<Scoped<ExpenseReportDecisionEffect>>, String>,
        pending: Result<Option<ExpenseReportDecisionCheckpoint>, String>,
    },
}

pub(crate) enum ReportOutcome {
    Confirmed(Scoped<ExpenseReport>),
    Draft(bool),
    Changed(Scoped<ExpenseReport>),
}

impl DesktopWindow {
    pub(super) fn load_expense_reports(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.load_report_page(None, window, cx);
    }

    fn load_report_page(&mut self, id: Option<u64>, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.workspace.expense_reports.rows = Load::Loading;
        self.workspace.expense_reports.pending = Load::Loading;
        self.workspace.expense_reports.pending_decision = Load::Loading;
        self.workspace.expense_reports.can_retry = false;
        self.run(cx, window, |send| async move {
            let store = report_store(&service, &session);
            let (result, pending, pending_decision, detail) = tokio::join!(
                service.client.read_expense_reports(EXPENSE_ROWS),
                read_pending_report(store),
                read_pending_decision(report_decision_store(&service, &session)),
                async {
                    match id {
                        Some(id) => Some((id, service.client.read_expense_report(id).await)),
                        None => None,
                    }
                },
            );
            send_workspace(
                service,
                session,
                WorkspaceEvent::ExpenseReports(ReportEvent::List {
                    rows: result.map(|v| v.data),
                    pending,
                    pending_decision,
                    detail,
                }),
                send,
            )
            .await;
        });
    }

    pub(super) fn show_linked_expense_report(
        &mut self,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.close_dialog(window, cx);
        self.prepare_page(Page::ExpenseReports);
        self.open_dialog(
            DialogBody::ExpenseReport(ReportEditor::loading(id)),
            window,
            cx,
        );
        self.load_report_page(Some(id), window, cx);
    }

    fn open_expense_report(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        if self.workspace.saving || self.workspace.dialog.is_some() {
            return;
        }
        self.open_dialog(
            DialogBody::ExpenseReport(ReportEditor::loading(id)),
            window,
            cx,
        );
        self.read_expense_report(id, window, cx);
    }

    fn read_expense_report(&mut self, id: u64, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.run(cx, window, |send| async move {
            let result = service.client.read_expense_report(id).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::ExpenseReports(ReportEvent::Detail(id, result)),
                send,
            )
            .await;
        });
    }

    fn report_editor(&mut self, id: u64) -> Option<&mut ReportEditor> {
        match &mut self.workspace.dialog.as_mut()?.body {
            DialogBody::ExpenseReport(editor) if editor.id == id => Some(editor),
            _ => None,
        }
    }

    fn submit_report(&mut self, id: u64, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving
            || !can_submit_report(&session)
            || !matches!(self.workspace.expense_reports.pending, Load::Ready(None))
            || !matches!(
                self.workspace.expense_reports.pending_decision,
                Load::Ready(None)
            )
        {
            return;
        }
        let Some(editor) = self.report_editor(id) else {
            return;
        };
        let Load::Ready(report) = &editor.report else {
            return;
        };
        if !report.data.can_submit || report.scope != session.scope || editor.error.is_some() {
            return;
        }
        if !editor.confirming {
            editor.confirming = true;
            cx.notify();
            return;
        }
        let checkpoint = ReportCheckpoint {
            id,
            request: Uuid::new_v4().to_string(),
        };
        self.dispatch_report(checkpoint, true, service, session, window, cx);
    }

    fn retry_report_submission(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving
            || !self.workspace.expense_reports.can_retry
            || !can_submit_report(&session)
            || !matches!(
                self.workspace.expense_reports.pending_decision,
                Load::Ready(None)
            )
        {
            return;
        }
        let Load::Ready(Some(checkpoint)) = &self.workspace.expense_reports.pending else {
            return;
        };
        self.dispatch_report(checkpoint.clone(), false, service, session, window, cx);
    }

    fn dispatch_report(
        &mut self,
        checkpoint: ReportCheckpoint,
        begin: bool,
        service: SessionService,
        session: SessionSnapshot,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let id = checkpoint.id;
        let scope = session.scope;
        let (checkpoint, previous) = if begin {
            (checkpoint, None)
        } else {
            (
                ReportCheckpoint {
                    id,
                    request: Uuid::new_v4().to_string(),
                },
                Some(checkpoint),
            )
        };
        self.workspace.saving = true;
        self.workspace.expense_reports.can_retry = false;
        self.run(cx, window, |send| async move {
            let store = report_store(&service, &session);
            let result = async {
                let store = store.clone()?;
                let written = checkpoint.clone();
                let writer = store.clone();
                checkpoint_worker(tokio::task::spawn_blocking(move || match previous {
                    Some(previous) => writer.replace(&previous, &written),
                    None => writer.begin(&written),
                }))
                .await?;
                if !matches!(
                    read_pending_decision(report_decision_store(&service, &session)).await,
                    Ok(None)
                ) {
                    if begin {
                        clear_report_checkpoint(store, checkpoint).await?;
                    }
                    return Err("Check the saved report decision before submitting.".into());
                }
                let outcome = service.client.submit_expense_report(id, scope).await;
                if !matches!(outcome, Err(ExpenseReportError::Unconfirmed)) {
                    clear_report_checkpoint(store, checkpoint).await?;
                }
                outcome
                    .map(ReportOutcome::Confirmed)
                    .map_err(|error| error.to_string())
            }
            .await;
            let pending = read_pending_report(store).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::ExpenseReports(ReportEvent::Checked {
                    id,
                    result,
                    pending,
                }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    fn check_report_submission(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving {
            return;
        }
        let Load::Ready(Some(checkpoint)) = &self.workspace.expense_reports.pending else {
            return;
        };
        let checkpoint = checkpoint.clone();
        let id = checkpoint.id;
        self.workspace.saving = true;
        self.workspace.expense_reports.can_retry = false;
        self.run(cx, window, |send| async move {
            let store = report_store(&service, &session);
            let result = async {
                let scoped = service
                    .client
                    .check_expense_report_submission(id, session.scope)
                    .await
                    .map_err(|error| error.to_string())?;
                if !matches!(scoped.data, ExpenseReportSubmission::Draft(_)) {
                    clear_report_checkpoint(store.clone()?, checkpoint).await?;
                }
                let scope = scoped.scope;
                Ok(match scoped.data {
                    ExpenseReportSubmission::Confirmed(data) => {
                        ReportOutcome::Confirmed(Scoped { data, scope })
                    }
                    ExpenseReportSubmission::Draft(data) => ReportOutcome::Draft(data.can_submit),
                    ExpenseReportSubmission::Changed(data) => {
                        ReportOutcome::Changed(Scoped { data, scope })
                    }
                })
            }
            .await;
            let pending = read_pending_report(store).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::ExpenseReports(ReportEvent::Checked {
                    id,
                    result,
                    pending,
                }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    pub(super) fn apply_expense_reports(&mut self, event: ReportEvent, cx: &mut Context<Self>) {
        match event {
            ReportEvent::List {
                rows,
                pending,
                pending_decision,
                detail,
            } => {
                self.workspace.expense_reports.rows = Load::from_result(rows);
                self.workspace.expense_reports.pending = Load::from_result(pending);
                self.workspace.expense_reports.pending_decision =
                    Load::from_result(pending_decision);
                if let Some((id, result)) = detail {
                    self.apply_report_detail(id, result);
                }
            }
            ReportEvent::Detail(id, result) => self.apply_report_detail(id, result),
            ReportEvent::DecisionChecked {
                id,
                result,
                pending,
            } => {
                self.apply_report_decision(id, result, pending);
            }
            ReportEvent::Checked {
                id,
                result,
                pending,
            } => {
                self.workspace.saving = false;
                self.workspace.expense_reports.pending = Load::from_result(pending);
                self.workspace.expense_reports.can_retry =
                    matches!(result, Ok(ReportOutcome::Draft(true)));
                if let Ok(ReportOutcome::Confirmed(confirmed) | ReportOutcome::Changed(confirmed)) =
                    &result
                {
                    if let Load::Ready(rows) = &mut self.workspace.expense_reports.rows
                        && let Some(row) = rows.iter_mut().find(|row| row.id == id)
                    {
                        row.state.clone_from(&confirmed.data.state);
                        row.total_amount.clone_from(&confirmed.data.total_amount);
                        row.can_submit = confirmed.data.can_submit;
                        row.can_approve = confirmed.data.can_approve;
                        row.can_refuse = confirmed.data.can_refuse;
                    }
                    self.workspace.notice = Some(
                        if matches!(result, Ok(ReportOutcome::Confirmed(_))) {
                            format!("Expense report {id} submitted.")
                        } else {
                            format!(
                                "Expense report {id} is {}. Submission could not be confirmed for this account.",
                                report_state(&confirmed.data)
                            )
                        },
                    );
                }
                let message = match &result {
                    Ok(ReportOutcome::Confirmed(_) | ReportOutcome::Changed(_)) => None,
                    Ok(ReportOutcome::Draft(true)) => Some("The report is still a draft. You can retry this submission.".into()),
                    Ok(ReportOutcome::Draft(false)) => Some("The report is still a draft. Submission is unavailable under the current access.".into()),
                    Err(error) => Some(error.clone()),
                };
                if let Some(editor) = self.report_editor(id) {
                    editor.confirming = false;
                    editor.error = message;
                    if let Ok(
                        ReportOutcome::Confirmed(mut report) | ReportOutcome::Changed(mut report),
                    ) = result
                    {
                        if let Load::Ready(previous) = &editor.report
                            && report.data.currency_code.is_none()
                            && report.data.currency_id == previous.data.currency_id
                        {
                            report
                                .data
                                .currency_code
                                .clone_from(&previous.data.currency_code);
                        }
                        editor.report = Load::Ready(report);
                    }
                } else if let Some(message) = message {
                    self.workspace.notice = Some(message);
                }
            }
        }
        cx.notify();
    }

    fn apply_report_detail(&mut self, id: u64, result: Result<Scoped<ExpenseReport>, ClientError>) {
        if let Some(editor) = self.report_editor(id) {
            editor.report = Load::from_result(result);
            editor.confirming = false;
            editor.error = None;
        }
    }

    pub(super) fn render_expense_reports(&self, cx: &Context<Self>) -> Div {
        let recovery = match &self.workspace.expense_reports.pending {
            Load::Ready(Some(checkpoint)) => Some(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_3()
                    .child(format!(
                        "Expense report {} has a saved submission to check.",
                        checkpoint.id
                    ))
                    .when(!self.workspace.saving, |row| {
                        row.child(
                            page_button(
                                "check-report-submission",
                                "Check submission",
                                ButtonKind::Secondary,
                            )
                            .on_click(cx.listener(
                                |this, _, window, cx| this.check_report_submission(window, cx),
                            )),
                        )
                    })
                    .when(
                        self.workspace.expense_reports.can_retry
                            && !self.workspace.saving
                            && matches!(
                                self.workspace.expense_reports.pending_decision,
                                Load::Ready(None)
                            ),
                        |row| {
                            row.child(
                                page_button(
                                    "retry-report-submission",
                                    "Retry submission",
                                    ButtonKind::Primary,
                                )
                                .on_click(cx.listener(
                                    |this, _, window, cx| this.retry_report_submission(window, cx),
                                )),
                            )
                        },
                    ),
            ),
            Load::Failed(error) => Some(
                div()
                    .text_sm()
                    .text_color(rgb(0x9b2c25))
                    .child(error.clone()),
            ),
            _ => None,
        };
        let body = div()
            .flex()
            .flex_col()
            .gap_3()
            .children(recovery)
            .children(self.report_decision_recovery(cx));
        let rows = &self.workspace.expense_reports.rows;
        let Load::Ready(rows) = rows else {
            return body.child(load_message(
                rows,
                "Loading expense reports",
                "Expense reports unavailable",
            ));
        };
        let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::ExpenseReport(editor)) => Some(editor.id),
            _ => None,
        };
        let host = cx.entity().downgrade();
        body.child(
            ViewBuilder::new(
                "expense-reports",
                vec![
                    Column::new("Report", ColumnKind::Text, 248.),
                    Column::new("Accounting date", ColumnKind::Date, 144.),
                    Column::new("Status", ColumnKind::Status, 125.),
                    Column::new("Total", ColumnKind::Money, 130.),
                ],
            )
            .rows(
                rows.iter()
                    .map(|row| {
                        ViewRow::new(
                            row.id,
                            [
                                report_name(row),
                                report_date(row),
                                report_state(row),
                                report_total(row),
                            ],
                        )
                    })
                    .collect(),
            )
            .empty("No expense reports in this company")
            .selected(selected)
            .build(move |id, _, window, cx| {
                let _ = host.update(cx, |this, cx| this.open_expense_report(id, window, cx));
            }),
        )
    }

    pub(super) fn expense_report_dialog(
        &self,
        dialog: &Dialog,
        editor: &ReportEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.clear();
        let Load::Ready(report) = &editor.report else {
            return ModalViewBuilder::new("Expense report").body(load_message(
                &editor.report,
                "Loading expense report",
                "Expense report unavailable",
            ));
        };
        let row = &report.data;
        let details = DetailBuilder::new()
            .columns(2)
            .field("Status", report_state(row))
            .field("Total", report_total(row))
            .field("Accounting date", report_date(row))
            .field(
                "Employee ID",
                row.employee_id
                    .map_or_else(|| "—".into(), |id| id.to_string()),
            )
            .field("Notes", row.notes.clone().unwrap_or_else(|| "—".into()))
            .build();
        let body = div()
            .flex()
            .flex_col()
            .gap_4()
            .child(details)
            .child(report_lines(row))
            .children(
                editor
                    .decision_notice
                    .as_ref()
                    .map(|message| div().text_sm().child(message.clone())),
            )
            .children(
                editor
                    .decision
                    .as_ref()
                    .filter(|_| self.can_start_report_decision() && !self.workspace.saving)
                    .and_then(|decision| decision.render_reason(focus, cx)),
            );
        let mut modal = ModalViewBuilder::new(report_name(row)).body(body);
        let id = editor.id;
        let host = cx.entity().downgrade();
        if self.has_pending_report_decision(id) {
            return self.report_decision_recovery_footer(modal, dialog, editor, focus, cx);
        }
        if matches!(&self.workspace.expense_reports.pending, Load::Ready(Some(pending)) if pending.id == id)
        {
            if !self.workspace.saving {
                focus.push(dialog.actions[0].clone());
            }
            let retry = self.workspace.expense_reports.can_retry
                && matches!(
                    self.workspace.expense_reports.pending_decision,
                    Load::Ready(None)
                );
            return modal
                .description(
                    editor.error.clone().unwrap_or_else(|| {
                        "Check the saved submission against this report.".into()
                    }),
                )
                .footer(modal_button(
                    "check-open-report-submission",
                    if self.workspace.saving {
                        "Working…"
                    } else if retry {
                        "Retry submission"
                    } else {
                        "Check submission"
                    },
                    &dialog.actions[0],
                    ModalButtonStyle::Secondary,
                    self.workspace.saving,
                    move |window, cx| {
                        let _ = host.update(cx, |this, cx| {
                            if retry {
                                this.retry_report_submission(window, cx);
                            } else {
                                this.check_report_submission(window, cx);
                            }
                        });
                    },
                ));
        }
        if let Some(error) = &editor.error {
            if editor.decision.is_some() && self.can_start_report_decision() {
                modal = modal.description(error.clone());
                return self.report_decision_footer(modal, dialog, editor, row, focus, cx);
            }
            focus.push(dialog.actions[0].clone());
            return modal.description(error.clone()).footer(modal_button(
                "check-expense-report",
                "Check report status",
                &dialog.actions[0],
                ModalButtonStyle::Secondary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| {
                        if let Some(editor) = this.report_editor(id) {
                            editor.report = Load::Loading;
                        }
                        this.read_expense_report(id, window, cx);
                        cx.notify();
                    });
                },
            ));
        }
        if row.can_submit
            && matches!(self.workspace.expense_reports.pending, Load::Ready(None))
            && matches!(
                self.workspace.expense_reports.pending_decision,
                Load::Ready(None)
            )
            && matches!(&self.screen, Screen::Workspace(session) if can_submit_report(session))
        {
            if !self.workspace.saving {
                focus.push(dialog.actions[0].clone());
            }
            if editor.confirming {
                modal = modal.description("Submit this expense report for finance review?");
            }
            modal = modal.footer(modal_button(
                "submit-expense-report",
                if self.workspace.saving {
                    "Submitting report…"
                } else if editor.confirming {
                    "Confirm submission"
                } else {
                    "Submit for review"
                },
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                self.workspace.saving,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.submit_report(id, window, cx));
                },
            ));
            return modal;
        }
        self.report_decision_footer(modal, dialog, editor, row, focus, cx)
    }
}

impl ReportEditor {
    fn loading(id: u64) -> Self {
        Self {
            id,
            report: Load::Loading,
            confirming: false,
            error: None,
            decision: None,
            decision_notice: None,
            queued_task: None,
        }
    }
}

fn report_store(
    service: &SessionService,
    session: &SessionSnapshot,
) -> Result<ReportStore, String> {
    ReportStore::for_company(
        "expense-report-checkpoints-v1",
        &service.environment,
        session,
    )
}

async fn read_pending_report(
    store: Result<ReportStore, String>,
) -> Result<Option<ReportCheckpoint>, String> {
    let store = store?;
    checkpoint_worker(tokio::task::spawn_blocking(move || store.load())).await
}

async fn clear_report_checkpoint(
    store: ReportStore,
    checkpoint: ReportCheckpoint,
) -> Result<(), String> {
    checkpoint_worker(tokio::task::spawn_blocking(move || {
        store.clear(&checkpoint)
    }))
    .await
}

async fn checkpoint_worker<T>(
    task: tokio::task::JoinHandle<Result<T, String>>,
) -> Result<T, String> {
    task.await
        .map_err(|_| "The report checkpoint could not be accessed.")?
}

fn can_submit_report(session: &SessionSnapshot) -> bool {
    allows_in_module(
        session.is_superuser,
        &session.role_permissions,
        &grants(session),
        "hr_expense_sheet",
        "update",
        Some("expenses"),
    )
}

fn report_date(report: &ExpenseReport) -> String {
    date_text(report.accounting_date_micros)
}

fn date_text(micros: Option<i64>) -> String {
    micros
        .and_then(DateTime::<Utc>::from_timestamp_micros)
        .map_or_else(|| "—".into(), |date| date.format("%Y-%m-%d").to_string())
}

fn report_name(report: &ExpenseReport) -> String {
    report
        .name
        .clone()
        .unwrap_or_else(|| format!("Expense report {}", report.id))
}

fn report_state(report: &ExpenseReport) -> String {
    report.state.clone().unwrap_or_else(|| "—".into())
}

fn report_total(report: &ExpenseReport) -> String {
    amount_text(
        report.total_amount.as_deref(),
        report.currency_code.as_deref(),
    )
}

fn amount_text(amount: Option<&str>, currency: Option<&str>) -> String {
    match (amount, currency) {
        (Some(amount), Some(currency)) => format!("{amount} {currency}"),
        (Some(amount), None) => amount.into(),
        _ => "—".into(),
    }
}

fn report_lines(report: &ExpenseReport) -> Div {
    let rows = div().flex().flex_col().gap_2().child(
        div()
            .text_sm()
            .font_weight(gpui::FontWeight::SEMIBOLD)
            .child("Expenses in this report"),
    );
    let Some(lines) = &report.lines else {
        return rows.child(ViewBuilder::message("Report expenses unavailable", ""));
    };
    rows.child(
        ViewBuilder::new(
            "expense-report-lines",
            vec![
                Column::new("Expense", ColumnKind::Text, 175.),
                Column::new("Date", ColumnKind::Date, 100.),
                Column::new("Status", ColumnKind::Status, 108.),
                Column::new("Amount", ColumnKind::Money, 130.),
                Column::new("Receipt", ColumnKind::Text, 90.),
            ],
        )
        .rows(
            lines
                .iter()
                .map(|line| {
                    ViewRow::new(
                        line.id,
                        [
                            line.name
                                .clone()
                                .unwrap_or_else(|| format!("Expense {}", line.id)),
                            date_text(line.date_micros),
                            line.state.clone().unwrap_or_else(|| "—".into()),
                            amount_text(
                                line.total_amount.as_deref(),
                                line.currency_code.as_deref(),
                            ),
                            match line.has_receipt {
                                Some(true) => "Attached",
                                Some(false) => "Missing",
                                None => "—",
                            }
                            .into(),
                        ],
                    )
                })
                .collect(),
        )
        .empty("No expenses in this report")
        .build_read_only(),
    )
}

async fn refresh_report(
    client: &DesktopClient,
    scope: lumiere_desktop_client::Scope,
    report: &mut ExpenseReport,
) {
    if client.is_current(scope)
        && let Ok(refreshed) = client.read_expense_report(report.id).await
        && refreshed.scope == scope
    {
        *report = refreshed.data;
    }
}
