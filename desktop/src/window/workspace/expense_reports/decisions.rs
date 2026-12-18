use lumiere_desktop_client::expense_reports::{ExpenseReportDecision, ExpenseReportDecisionError};

use super::*;

type DecisionStore =
    super::super::super::checkpoint::CheckpointStore<ExpenseReportDecisionCheckpoint>;

#[derive(Clone, Copy)]
enum DecisionKind {
    Approve,
    Refuse,
}

pub(super) enum DecisionEditor {
    Approve,
    Refuse {
        form: Form,
        errors: Option<FormErrors>,
    },
}

impl DecisionKind {
    fn permitted(self, report: &ExpenseReport) -> bool {
        match self {
            Self::Approve => report.can_approve,
            Self::Refuse => report.can_refuse,
        }
    }
}

impl DecisionEditor {
    pub(super) fn render_reason(
        &self,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<DesktopWindow>,
    ) -> Option<Div> {
        match self {
            Self::Approve => None,
            Self::Refuse { form, errors } => {
                focus.extend(form.focus_handles(cx));
                Some(form.render(cx, errors.as_ref()))
            }
        }
    }

    fn request(&mut self, cx: &Context<DesktopWindow>) -> Option<ExpenseReportDecision> {
        match self {
            Self::Approve => Some(ExpenseReportDecision::Approve),
            Self::Refuse { form, errors } => match form.values(cx) {
                Ok(values) => values
                    .get("reason")
                    .map(|reason| ExpenseReportDecision::Refuse {
                        reason: reason.trim().to_owned(),
                    }),
                Err(fields) => {
                    *errors = Some(fields);
                    None
                }
            },
        }
    }
}

impl DesktopWindow {
    pub(super) fn can_start_report_decision(&self) -> bool {
        matches!(self.workspace.expense_reports.pending, Load::Ready(None))
            && matches!(
                self.workspace.expense_reports.pending_decision,
                Load::Ready(None)
            )
    }

    pub(super) fn has_pending_report_decision(&self, id: u64) -> bool {
        matches!(&self.workspace.expense_reports.pending_decision,
            Load::Ready(Some(checkpoint)) if checkpoint.report_id() == id)
    }

    fn start_report_decision(
        &mut self,
        id: u64,
        kind: DecisionKind,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((_, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving || !self.can_start_report_decision() {
            return;
        }
        let Some(editor) = self.report_editor(id) else {
            return;
        };
        let Load::Ready(report) = &editor.report else {
            return;
        };
        if report.scope != session.scope || !kind.permitted(&report.data) {
            return;
        }
        let decision = match kind {
            DecisionKind::Approve => DecisionEditor::Approve,
            DecisionKind::Refuse => DecisionEditor::Refuse {
                form: FormBuilder::new()
                    .field(FormField::text("reason", "Reason for refusal").required())
                    .build(cx),
                errors: None,
            },
        };
        if let DecisionEditor::Refuse { form, .. } = &decision
            && let Some(field) = form.focus_handles(cx).first()
        {
            field.focus(window);
        }
        editor.error = None;
        editor.decision = Some(decision);
        cx.notify();
    }

    fn cancel_report_decision(&mut self, id: u64, cx: &mut Context<Self>) {
        if !self.workspace.saving
            && let Some(editor) = self.report_editor(id)
        {
            editor.decision = None;
            editor.error = None;
            cx.notify();
        }
    }

    fn confirm_report_decision(&mut self, id: u64, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving || !self.can_start_report_decision() {
            return;
        }
        let Some(editor) = self.report_editor(id) else {
            return;
        };
        let (Load::Ready(report), Some(input)) = (&editor.report, editor.decision.as_mut()) else {
            return;
        };
        let kind = match input {
            DecisionEditor::Approve => DecisionKind::Approve,
            DecisionEditor::Refuse { .. } => DecisionKind::Refuse,
        };
        if report.scope != session.scope || !kind.permitted(&report.data) {
            return;
        }
        let Some(decision) = input.request(cx) else {
            cx.notify();
            return;
        };
        editor.error = None;
        self.workspace.notice = None;
        self.workspace.saving = true;
        self.run(cx, window, |send| async move {
            let store = report_decision_store(&service, &session);
            let result = async {
                let store = store.clone()?;
                let attempt = service
                    .client
                    .prepare_expense_report_decision(id, session.scope, decision)
                    .await
                    .map_err(|error| error.to_string())?;
                let checkpoint = attempt.checkpoint();
                let writer = store.clone();
                let saved = checkpoint.clone();
                checkpoint_worker(tokio::task::spawn_blocking(move || writer.begin(&saved)))
                    .await?;
                if !matches!(
                    read_pending_report(report_store(&service, &session)).await,
                    Ok(None)
                ) {
                    clear_decision_checkpoint(store, checkpoint).await?;
                    return Err("Check the saved submission before deciding this report.".into());
                }
                let result = service.client.apply_expense_report_decision(attempt).await;
                if !matches!(result, Err(ExpenseReportDecisionError::Unconfirmed)) {
                    clear_decision_checkpoint(store, checkpoint).await?;
                }
                let mut effect = result.map_err(|error| error.to_string())?;
                refresh_effect_report(&service.client, &mut effect).await;
                Ok(Some(effect))
            }
            .await;
            send_report_decision_result(id, result, store, service, session, send).await;
        });
        cx.notify();
    }

    fn check_report_decision(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving {
            return;
        }
        let Load::Ready(Some(checkpoint)) = &self.workspace.expense_reports.pending_decision else {
            return;
        };
        let checkpoint = checkpoint.clone();
        let id = checkpoint.report_id();
        self.workspace.saving = true;
        self.run(cx, window, |send| async move {
            let store = report_decision_store(&service, &session);
            let result = async {
                let scoped = service
                    .client
                    .check_expense_report_decision(session.scope, &checkpoint)
                    .await
                    .map_err(|error| error.to_string())?;
                let Some(data) = scoped.data else {
                    return Ok(None);
                };
                clear_decision_checkpoint(store.clone()?, checkpoint).await?;
                let mut effect = Scoped {
                    data,
                    scope: scoped.scope,
                };
                refresh_effect_report(&service.client, &mut effect).await;
                Ok(Some(effect))
            }
            .await;
            send_report_decision_result(id, result, store, service, session, send).await;
        });
        cx.notify();
    }

    pub(super) fn apply_report_decision(
        &mut self,
        id: u64,
        result: Result<Option<Scoped<ExpenseReportDecisionEffect>>, String>,
        pending: Result<Option<ExpenseReportDecisionCheckpoint>, String>,
    ) {
        self.workspace.saving = false;
        self.workspace.expense_reports.pending_decision = Load::from_result(pending);
        let Scoped { data, scope } = match result {
            Ok(Some(scoped)) => scoped,
            outcome => {
                let message = outcome
                    .err()
                    .unwrap_or_else(|| "The decision is still unconfirmed.".into());
                if let Some(editor) = self.report_editor(id) {
                    editor.error = Some(message);
                } else {
                    self.workspace.notice = Some(message);
                }
                return;
            }
        };
        let (report, message, queued_task) = match data {
            ExpenseReportDecisionEffect::Approved(report) => {
                (report, format!("Expense report {id} approved."), None)
            }
            ExpenseReportDecisionEffect::Queued { report, task_id } => (
                report,
                format!("Approval for expense report {id} is queued as task #{task_id}."),
                Some(task_id),
            ),
            ExpenseReportDecisionEffect::Refused { report, .. } => {
                (report, format!("Expense report {id} refused."), None)
            }
        };
        if let Load::Ready(rows) = &mut self.workspace.expense_reports.rows
            && let Some(row) = rows.iter_mut().find(|row| row.id == id)
        {
            row.state.clone_from(&report.state);
            row.total_amount.clone_from(&report.total_amount);
            row.can_submit = report.can_submit;
            row.can_approve = report.can_approve;
            row.can_refuse = report.can_refuse;
        }
        if let Some(editor) = self.report_editor(id) {
            editor.report = Load::Ready(Scoped {
                data: report,
                scope,
            });
            editor.error = None;
            editor.decision = None;
            editor.decision_notice = Some(message);
            editor.queued_task = queued_task;
        } else {
            self.workspace.notice = Some(message);
        }
    }

    pub(super) fn report_decision_recovery(&self, cx: &Context<Self>) -> Option<Div> {
        match &self.workspace.expense_reports.pending_decision {
            Load::Ready(Some(checkpoint)) => Some(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_3()
                    .child(format!(
                        "Expense report {} has a saved decision to check.",
                        checkpoint.report_id()
                    ))
                    .when(!self.workspace.saving, |row| {
                        row.child(
                            page_button(
                                "check-report-decision",
                                "Check decision",
                                ButtonKind::Secondary,
                            )
                            .on_click(cx.listener(
                                |this, _, window, cx| this.check_report_decision(window, cx),
                            )),
                        )
                    }),
            ),
            Load::Failed(error) => Some(
                div()
                    .text_sm()
                    .text_color(rgb(0x9b2c25))
                    .child(error.clone()),
            ),
            _ => None,
        }
    }

    pub(super) fn report_decision_recovery_footer(
        &self,
        modal: ModalViewBuilder,
        dialog: &Dialog,
        editor: &ReportEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        if !self.workspace.saving {
            focus.push(dialog.actions[0].clone());
        }
        let host = cx.entity().downgrade();
        modal
            .description(
                editor
                    .error
                    .clone()
                    .unwrap_or_else(|| "Check the saved decision against this report.".into()),
            )
            .footer(modal_button(
                "check-open-report-decision",
                "Check decision",
                &dialog.actions[0],
                ModalButtonStyle::Secondary,
                self.workspace.saving,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.check_report_decision(window, cx));
                },
            ))
    }

    pub(super) fn report_decision_footer(
        &self,
        mut modal: ModalViewBuilder,
        dialog: &Dialog,
        editor: &ReportEditor,
        report: &ExpenseReport,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        if !self.can_start_report_decision() {
            return modal;
        }
        let mut footer = div().flex().gap_2();
        let id = editor.id;
        let host = cx.entity().downgrade();
        let saving = self.workspace.saving;
        if let Some(decision) = &editor.decision {
            let (confirmation, label, style) = match decision {
                DecisionEditor::Approve => (
                    "Approve this expense report? A workflow may queue it for approval.",
                    "Confirm approval",
                    ModalButtonStyle::Primary,
                ),
                DecisionEditor::Refuse { .. } => (
                    "Refusing the report returns its expenses to draft for correction.",
                    "Confirm refusal",
                    ModalButtonStyle::Destructive,
                ),
            };
            if editor.error.is_none() {
                modal = modal.description(confirmation);
            }
            if !saving {
                focus.extend(dialog.actions[..2].iter().cloned());
            }
            let cancel_host = host.clone();
            return modal.footer(
                footer
                    .child(modal_button(
                        "cancel-report-decision",
                        "Cancel",
                        &dialog.actions[0],
                        ModalButtonStyle::Secondary,
                        saving,
                        move |_, cx| {
                            let _ = cancel_host
                                .update(cx, |this, cx| this.cancel_report_decision(id, cx));
                        },
                    ))
                    .child(modal_button(
                        "confirm-report-decision",
                        if saving {
                            "Checking decision…"
                        } else {
                            label
                        },
                        &dialog.actions[1],
                        style,
                        saving,
                        move |window, cx| {
                            let _ = host.update(cx, |this, cx| {
                                this.confirm_report_decision(id, window, cx)
                            });
                        },
                    )),
            );
        }

        if report.can_approve && editor.queued_task.is_none() && !saving {
            focus.push(dialog.actions[0].clone());
            let host = host.clone();
            footer = footer.child(modal_button(
                "approve-expense-report",
                "Approve report",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| {
                        this.start_report_decision(id, DecisionKind::Approve, window, cx)
                    });
                },
            ));
        }
        if report.can_refuse && !saving {
            focus.push(dialog.actions[1].clone());
            footer = footer.child(modal_button(
                "refuse-expense-report",
                "Refuse report",
                &dialog.actions[1],
                ModalButtonStyle::Secondary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| {
                        this.start_report_decision(id, DecisionKind::Refuse, window, cx)
                    });
                },
            ));
        }
        modal.footer(footer)
    }
}

pub(super) fn report_decision_store(
    service: &SessionService,
    session: &SessionSnapshot,
) -> Result<DecisionStore, String> {
    DecisionStore::for_company(
        "expense-report-decision-checkpoints-v1",
        &service.environment,
        session,
    )
}

pub(super) async fn read_pending_decision(
    store: Result<DecisionStore, String>,
) -> Result<Option<ExpenseReportDecisionCheckpoint>, String> {
    let store = store?;
    checkpoint_worker(tokio::task::spawn_blocking(move || store.load())).await
}

async fn clear_decision_checkpoint(
    store: DecisionStore,
    checkpoint: ExpenseReportDecisionCheckpoint,
) -> Result<(), String> {
    checkpoint_worker(tokio::task::spawn_blocking(move || {
        store.clear(&checkpoint)
    }))
    .await
}

async fn refresh_effect_report(
    client: &DesktopClient,
    effect: &mut Scoped<ExpenseReportDecisionEffect>,
) {
    let report = match &mut effect.data {
        ExpenseReportDecisionEffect::Approved(report)
        | ExpenseReportDecisionEffect::Queued { report, .. }
        | ExpenseReportDecisionEffect::Refused { report, .. } => report,
    };
    refresh_report(client, effect.scope, report).await;
}

async fn send_report_decision_result(
    id: u64,
    result: Result<Option<Scoped<ExpenseReportDecisionEffect>>, String>,
    store: Result<DecisionStore, String>,
    service: SessionService,
    session: SessionSnapshot,
    send: mpsc::Sender<SessionEvent>,
) {
    let pending = read_pending_decision(store).await;
    send_workspace(
        service,
        session,
        WorkspaceEvent::ExpenseReports(ReportEvent::DecisionChecked {
            id,
            result,
            pending,
        }),
        send,
    )
    .await;
}
