use lumiere_desktop_client::approvals::{
    ApprovalAction, ApprovalCheckpoint, ApprovalError, ApprovalPage, ApprovalReceipt,
    ApprovalStatus, ApprovalTask,
};

use super::*;
use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewRow};

type ApprovalStore = super::super::checkpoint::CheckpointStore<ApprovalCheckpoint>;

#[derive(Default)]
pub(super) struct ApprovalsWorkspace {
    inbox: Load<ApprovalPage>,
    loading_more: bool,
    checkpoint: Load<Option<ApprovalCheckpoint>>,
}

pub(super) struct ApprovalEditor {
    id: u64,
    task: Load<Scoped<ApprovalTask>>,
    principals: Vec<PrincipalChoice>,
    selected_principal: Option<usize>,
    input: Option<ApprovalInput>,
    draft_message: Option<(ApprovalAction, String)>,
    refresh_required: bool,
    error: Option<String>,
}

struct PrincipalChoice {
    label: String,
    identity: Option<String>,
    focus: FocusHandle,
}

struct ApprovalInput {
    action: ApprovalAction,
    form: Form,
    errors: Option<FormErrors>,
}

pub(crate) enum ApprovalsEvent {
    Inbox {
        append: bool,
        result: Result<ApprovalPage, ClientError>,
        checkpoint: Option<Result<Option<ApprovalCheckpoint>, String>>,
    },
    Detail {
        id: u64,
        result: Result<Scoped<ApprovalTask>, ClientError>,
    },
    Action {
        task_id: u64,
        action: ApprovalAction,
        result: Result<Option<ApprovalReceipt>, String>,
        checkpoint: Result<Option<ApprovalCheckpoint>, String>,
        refresh_required: bool,
    },
}

impl DesktopWindow {
    pub(super) fn load_approvals(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.read_approval_page(None, window, cx);
    }

    fn read_approval_page(
        &mut self,
        cursor: Option<String>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let append = cursor.is_some();
        if self.workspace.saving || (append && self.workspace.approvals.loading_more) {
            return;
        }
        self.workspace.approvals.loading_more = append;
        if !append {
            self.workspace.approvals.inbox = Load::Loading;
            self.workspace.approvals.checkpoint = Load::Loading;
        }
        let store =
            ApprovalStore::for_company("approval-checkpoints-v1", &service.environment, &session);
        self.run(cx, window, |send| async move {
            let read = service.client.read_approvals(cursor.as_deref());
            let (result, checkpoint) = tokio::join!(read, async {
                if append {
                    return None;
                }
                Some(match store {
                    Ok(store) => load_checkpoint(store, None).await,
                    Err(error) => Err(error),
                })
            });
            send_workspace(
                service,
                session,
                WorkspaceEvent::Approvals(ApprovalsEvent::Inbox {
                    append,
                    result: result.map(|scoped| scoped.data),
                    checkpoint,
                }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    fn open_approval(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        if self.workspace.approvals.loading_more || self.workspace.saving {
            return;
        }
        self.open_dialog(
            DialogBody::Approval(ApprovalEditor {
                id,
                task: Load::Loading,
                principals: Vec::new(),
                selected_principal: None,
                input: None,
                draft_message: None,
                refresh_required: false,
                error: None,
            }),
            window,
            cx,
        );
        self.load_approval_detail(id, window, cx);
    }

    fn load_approval_detail(&mut self, id: u64, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if let Some(editor) = self.approval_editor() {
            if let Some(input) = editor.input.take() {
                editor.draft_message = input
                    .form
                    .value("message", cx)
                    .map(|value| (input.action, value));
            }
            editor.task = Load::Loading;
            editor.error = None;
        }
        self.run(cx, window, |send| async move {
            let result = service.client.read_approval(id).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::Approvals(ApprovalsEvent::Detail { id, result }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    fn approval_editor(&mut self) -> Option<&mut ApprovalEditor> {
        match &mut self.workspace.dialog.as_mut()?.body {
            DialogBody::Approval(editor) => Some(editor),
            _ => None,
        }
    }

    pub(super) fn apply_approvals(
        &mut self,
        event: ApprovalsEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            ApprovalsEvent::Inbox {
                append,
                result,
                checkpoint,
            } => {
                self.workspace.approvals.loading_more = false;
                if let Some(checkpoint) = checkpoint {
                    self.workspace.approvals.checkpoint = Load::from_result(checkpoint);
                }
                if append && let Load::Ready(loaded) = &mut self.workspace.approvals.inbox {
                    match result {
                        Ok(page) => {
                            let mut seen: std::collections::HashSet<_> =
                                loaded.tasks.iter().map(|task| task.id).collect();
                            loaded
                                .tasks
                                .extend(page.tasks.into_iter().filter(|task| seen.insert(task.id)));
                            loaded.next_cursor = page.next_cursor;
                        }
                        Err(error) => {
                            self.workspace.notice = Some(error.to_string());
                        }
                    }
                } else {
                    self.workspace.approvals.inbox = Load::from_result(result);
                }
            }
            ApprovalsEvent::Detail { id, result } => {
                if let Some(editor) = self.approval_editor()
                    && editor.id == id
                {
                    editor.task = Load::from_result(result);
                    editor.principals.clear();
                    editor.selected_principal = None;
                    if let Load::Ready(task) = &editor.task {
                        editor.refresh_required = false;
                        if task.data.directly_eligible {
                            editor.principals.push(PrincipalChoice {
                                label: "Myself".into(),
                                identity: None,
                                focus: cx.focus_handle(),
                            });
                        }
                        editor
                            .principals
                            .extend(task.data.delegates.iter().map(|principal| PrincipalChoice {
                                label: principal.label.clone(),
                                identity: Some(principal.identity_hex.clone()),
                                focus: cx.focus_handle(),
                            }));
                        if task.data.directly_eligible || editor.principals.len() == 1 {
                            editor.selected_principal = Some(0);
                        }
                    }
                }
            }
            ApprovalsEvent::Action {
                task_id,
                action,
                result,
                checkpoint,
                refresh_required,
            } => {
                self.workspace.saving = false;
                self.workspace.approvals.checkpoint = Load::from_result(checkpoint);
                match result {
                    Ok(Some(receipt)) => {
                        self.workspace.notice = Some(receipt_message(action, &receipt));
                        self.close_dialog(window, cx);
                        self.load_approvals(window, cx);
                    }
                    Ok(None) => {
                        self.workspace.notice = Some(
                            "No matching approval result is available yet. Check again before acting."
                                .into(),
                        );
                    }
                    Err(message) => {
                        if let Some(editor) = self.approval_editor()
                            && editor.id == task_id
                        {
                            editor.refresh_required = refresh_required;
                            editor.error = Some(message);
                        } else {
                            self.workspace.notice = Some(message);
                        }
                    }
                }
            }
        }
        cx.notify();
    }

    fn choose_principal(&mut self, index: usize, cx: &mut Context<Self>) {
        if let Some(editor) = self.approval_editor()
            && index < editor.principals.len()
        {
            editor.selected_principal = Some(index);
            cx.notify();
        }
    }

    fn request_approval_action(
        &mut self,
        action: ApprovalAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.workspace.saving
            || !matches!(self.workspace.approvals.checkpoint, Load::Ready(None))
        {
            return;
        }
        if matches!(action, ApprovalAction::Reject | ApprovalAction::Comment) {
            let Some(editor) = self.approval_editor() else {
                return;
            };
            let Load::Ready(task) = &editor.task else {
                return;
            };
            if editor.refresh_required {
                return;
            }
            let mut field = match action {
                ApprovalAction::Reject => FormField::text("message", "Reason for rejection"),
                _ => FormField::text("message", "Evidence comment"),
            };
            if action == ApprovalAction::Comment || task.data.requires_rejection_reason {
                field = field.required();
            }
            if let Some((saved_action, value)) = &editor.draft_message
                && *saved_action == action
            {
                field = field.default_value(value.clone());
            }
            let form = FormBuilder::new().field(field).build(cx);
            let handles = form.focus_handles(cx);
            editor.input = Some(ApprovalInput {
                action,
                form,
                errors: None,
            });
            editor.error = None;
            if let Some(handle) = handles.first() {
                handle.focus(window);
            }
            cx.notify();
        } else {
            self.submit_approval(action, window, cx);
        }
    }

    fn submit_approval(&mut self, action: ApprovalAction, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving
            || !matches!(self.workspace.approvals.checkpoint, Load::Ready(None))
        {
            return;
        }
        let Some(editor) = self.approval_editor() else {
            return;
        };
        let Load::Ready(task) = &editor.task else {
            return;
        };
        if editor.refresh_required {
            return;
        }
        let message = if matches!(action, ApprovalAction::Reject | ApprovalAction::Comment) {
            let Some(input) = &mut editor.input else {
                return;
            };
            if input.action != action {
                return;
            }
            match input.form.values(cx) {
                Ok(values) => values
                    .get("message")
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned),
                Err(errors) => {
                    input.errors = Some(errors);
                    cx.notify();
                    return;
                }
            }
        } else {
            None
        };
        let principal = if action == ApprovalAction::Comment {
            None
        } else {
            let Some(principal) = editor
                .selected_principal
                .and_then(|index| editor.principals.get(index))
            else {
                return;
            };
            principal.identity.as_deref()
        };
        let key = Uuid::new_v4().to_string();
        let mut attempt = match service.client.prepare_approval(
            task,
            action,
            principal,
            message.as_deref(),
            key.clone(),
            key,
        ) {
            Ok(attempt) => attempt,
            Err(error) => {
                editor.refresh_required = needs_new_review(&error);
                editor.error = Some(error.to_string());
                cx.notify();
                return;
            }
        };
        let task_id = editor.id;
        let store = match ApprovalStore::for_company(
            "approval-checkpoints-v1",
            &service.environment,
            &session,
        ) {
            Ok(store) => store,
            Err(error) => {
                editor.error = Some(error);
                cx.notify();
                return;
            }
        };
        editor.error = None;
        self.workspace.notice = None;
        self.workspace.saving = true;
        self.run(cx, window, |send| async move {
            let checkpoint = attempt.checkpoint();
            let persist = store.clone();
            let to_store = checkpoint.clone();
            let persisted = tokio::task::spawn_blocking(move || persist.begin(&to_store))
                .await
                .unwrap_or_else(|_| Err("The approval could not be saved locally.".into()));
            let (result, clear, refresh_required) = match persisted {
                Ok(()) => {
                    let result = service.client.apply_approval(&mut attempt).await;
                    let clear = result.is_ok()
                        || !attempt.was_dispatched()
                        || matches!(result, Err(ApprovalError::Rejected(_)));
                    let refresh_required = result.as_ref().is_err_and(needs_new_review);
                    (
                        result
                            .map(|response| Some(response.data))
                            .map_err(|error| error.to_string()),
                        clear,
                        refresh_required,
                    )
                }
                Err(error) => (Err(error), false, false),
            };
            let checkpoint = load_checkpoint(store, clear.then_some(checkpoint)).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::Approvals(ApprovalsEvent::Action {
                    task_id,
                    action,
                    result,
                    checkpoint,
                    refresh_required,
                }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    fn check_approval(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving {
            return;
        }
        let Load::Ready(Some(checkpoint)) = &self.workspace.approvals.checkpoint else {
            return;
        };
        let checkpoint = checkpoint.clone();
        let store = match ApprovalStore::for_company(
            "approval-checkpoints-v1",
            &service.environment,
            &session,
        ) {
            Ok(store) => store,
            Err(error) => {
                self.workspace.notice = Some(error);
                cx.notify();
                return;
            }
        };
        self.workspace.saving = true;
        self.workspace.notice = None;
        self.run(cx, window, |send| async move {
            let task_id = checkpoint.task_id();
            let action = checkpoint.action();
            let result = match service
                .client
                .restore_approval_checkpoint(checkpoint.clone())
            {
                Ok(attempt) => service
                    .client
                    .check_approval(&attempt)
                    .await
                    .map(|response| response.data),
                Err(error) => Err(error),
            };
            let clear = matches!(result, Ok(Some(_)));
            let checkpoint = load_checkpoint(store, clear.then_some(checkpoint)).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::Approvals(ApprovalsEvent::Action {
                    task_id,
                    action,
                    result: result.map_err(|error| error.to_string()),
                    checkpoint,
                    refresh_required: false,
                }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    pub(super) fn render_approvals(&self, cx: &Context<Self>) -> Div {
        let mut page = div().flex().flex_col().gap_3();
        if let Load::Ready(Some(pending)) = &self.workspace.approvals.checkpoint {
            page = page.child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_2()
                    .items_center()
                    .child(format!(
                        "Approval request #{} is awaiting confirmation.",
                        pending.task_id()
                    ))
                    .child(
                        page_button("check-approval", "Check outcome", ButtonKind::Secondary)
                            .on_click(
                                cx.listener(|this, _, window, cx| this.check_approval(window, cx)),
                            ),
                    ),
            );
        }
        let Load::Ready(inbox) = &self.workspace.approvals.inbox else {
            return page.child(load_message(
                &self.workspace.approvals.inbox,
                "Loading approval tasks…",
                "Approval tasks unavailable",
            ));
        };
        let open = inbox
            .tasks
            .iter()
            .filter(|task| task.status == ApprovalStatus::Open)
            .count();
        let claimed = inbox
            .tasks
            .iter()
            .filter(|task| task.status == ApprovalStatus::Claimed)
            .count();
        page = page.child(div().text_sm().text_color(rgb(0x526071)).child(format!(
            "{open} open · {claimed} claimed · {} loaded",
            inbox.tasks.len()
        )));
        let rows = inbox
            .tasks
            .iter()
            .map(|task| {
                ViewRow::new(
                    task.id,
                    [
                        request_title(task),
                        task.subject.title.clone().unwrap_or_else(|| "—".into()),
                        status_label(&task.status).into(),
                        format!("#{}", task.id),
                    ],
                )
            })
            .collect();
        let host = cx.entity().downgrade();
        let table = ViewBuilder::new(
            "approvals-inbox",
            vec![
                Column::new("Source record", ColumnKind::Text, 230.),
                Column::new("Reference", ColumnKind::Text, 162.),
                Column::new("Status", ColumnKind::Status, 104.),
                Column::new("Request", ColumnKind::Text, 120.),
            ],
        )
        .rows(rows)
        .empty("No requests are waiting for approval in this company.")
        .build(move |id, _, window, cx| {
            let _ = host.update(cx, |this, cx| this.open_approval(id, window, cx));
        });
        page = page.child(table);
        if self.workspace.approvals.loading_more {
            page = page.child(div().text_sm().child("Loading more requests…"));
        } else if let Some(cursor) = inbox.next_cursor.clone() {
            page = page.child(
                page_button(
                    "more-approvals",
                    "Load more requests",
                    ButtonKind::Secondary,
                )
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.read_approval_page(Some(cursor.clone()), window, cx)
                })),
            );
        }
        page
    }

    pub(super) fn approval_dialog(
        &self,
        dialog: &Dialog,
        editor: &ApprovalEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.clear();
        let mut modal = ModalViewBuilder::new("Review assignment");
        let host = cx.entity().downgrade();
        let controls = &dialog.actions;
        let mut body = div().flex().flex_col().gap_3();
        if let Some(error) = &editor.error {
            body = body.child(
                div()
                    .text_sm()
                    .text_color(rgb(0x9d302e))
                    .child(error.clone()),
            );
        }
        if self.workspace.saving {
            return modal.body(body.child("Checking approval outcome…"));
        }
        if matches!(self.workspace.approvals.checkpoint, Load::Ready(Some(_))) {
            focus.push(controls[4].clone());
            return modal
                .body(body.child(
                    "A request is awaiting confirmation. Check its outcome before acting again.",
                ))
                .footer(modal_button(
                    "check-approval-outcome",
                    "Check outcome",
                    &controls[4],
                    ModalButtonStyle::Primary,
                    false,
                    move |window, cx| {
                        let _ = host.update(cx, |this, cx| this.check_approval(window, cx));
                    },
                ));
        }
        if let Load::Failed(message) = &self.workspace.approvals.checkpoint {
            body = body.child(ViewBuilder::message(
                "Saved approval unavailable",
                message.clone(),
            ));
        }
        let Load::Ready(scoped) = &editor.task else {
            body = body.child(load_message(
                &editor.task,
                "Loading approval request…",
                "Approval request unavailable",
            ));
            if matches!(editor.task, Load::Failed(_)) {
                let id = editor.id;
                focus.push(controls[4].clone());
                modal = modal.footer(modal_button(
                    "reload-approval-detail",
                    "Retry",
                    &controls[4],
                    ModalButtonStyle::Secondary,
                    false,
                    move |window, cx| {
                        let _ =
                            host.update(cx, |this, cx| this.load_approval_detail(id, window, cx));
                    },
                ));
            }
            return modal.body(body);
        };

        let task = &scoped.data;
        let title = request_title(task);
        let mut detail = DetailBuilder::new()
            .field("Source record", title.clone())
            .field("Status", status_label(&task.status))
            .field("Approval request", format!("#{}", task.id))
            .field("Task revision", task.revision.to_string())
            .field("Workflow revision", task.instance_revision.to_string());
        if let Some(reference) = task.subject.title.as_ref() {
            detail = detail.field("Reference", reference.clone());
        }
        if let Some(revision) = task.subject.revision_hash.as_ref() {
            detail = detail.field("Reviewed source revision", revision.clone());
        }
        body = body.child(detail.build());
        modal = modal.description(title);
        if !matches!(self.workspace.approvals.checkpoint, Load::Ready(None)) {
            return modal.body(body);
        }
        if editor.refresh_required {
            let id = editor.id;
            focus.push(controls[4].clone());
            return modal.body(body).footer(modal_button(
                "refresh-approval-review",
                "Review current request",
                &controls[4],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.load_approval_detail(id, window, cx));
                },
            ));
        }

        if let Some(input) = &editor.input {
            focus.extend(input.form.focus_handles(cx));
            focus.push(controls[0].clone());
            focus.push(controls[4].clone());
            let back = host.clone();
            let action = input.action;
            return modal
                .body(body.child(input.form.render(cx, input.errors.as_ref())))
                .footer(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_2()
                        .child(modal_button(
                            "back-to-approval",
                            "Back to review",
                            &controls[0],
                            ModalButtonStyle::Secondary,
                            false,
                            move |window, cx| {
                                let _ = back.update(cx, |this, cx| {
                                    if let Some(editor) = this.approval_editor() {
                                        editor.input = None;
                                        editor.error = None;
                                    }
                                    if let Some(dialog) = &this.workspace.dialog {
                                        dialog.state.focus_initial(window, None);
                                    }
                                    cx.notify();
                                });
                            },
                        ))
                        .child(modal_button(
                            "confirm-approval-action",
                            if action == ApprovalAction::Reject {
                                "Confirm rejection"
                            } else {
                                "Save comment"
                            },
                            &controls[4],
                            if action == ApprovalAction::Reject {
                                ModalButtonStyle::Destructive
                            } else {
                                ModalButtonStyle::Primary
                            },
                            false,
                            move |window, cx| {
                                let _ = host.update(cx, |this, cx| {
                                    this.submit_approval(action, window, cx)
                                });
                            },
                        )),
                );
        }

        body = body.child(div().text_sm().text_color(rgb(0x526071)).child(
            "Review the source record before deciding. Approval can execute the requested business action.",
        ));
        if let Some(route) = record_link::RecordRoute::for_approval_subject(&task.subject.model)
            && matches!(&self.screen, Screen::Workspace(session) if route.visible(session)
                && scoped.scope == session.scope && Some(task.company_id) == session.active_company_id)
        {
            let source = host.clone();
            let id = task.subject.id;
            let scope = scoped.scope;
            focus.push(controls[6].clone());
            body = body.child(div().child(modal_button(
                "open-approval-source",
                "Open source record",
                &controls[6],
                ModalButtonStyle::Secondary,
                false,
                move |window, cx| {
                    let _ = source.update(cx, |this, cx| {
                        if matches!(&this.screen, Screen::Workspace(session) if session.scope == scope) {
                            this.open_record_route(route, id, window, cx);
                        }
                    });
                },
            )));
        }
        let principal = editor
            .selected_principal
            .and_then(|index| editor.principals.get(index));
        if editor.principals.len() > usize::from(task.directly_eligible) {
            let choices = editor.principals.iter().enumerate().map(|(index, choice)| {
                let host = host.clone();
                focus.push(choice.focus.clone());
                modal_button(
                    ("approval-principal", index),
                    choice.label.clone(),
                    &choice.focus,
                    if editor.selected_principal == Some(index) {
                        ModalButtonStyle::Primary
                    } else {
                        ModalButtonStyle::Secondary
                    },
                    false,
                    move |_, cx| {
                        let _ = host.update(cx, |this, cx| this.choose_principal(index, cx));
                    },
                )
            });
            body = body.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child("Acting as")
                    .child(div().flex().flex_wrap().gap_2().children(choices)),
            );
        }
        if task.directly_eligible && editor.principals.len() == 1 {
            body = body.child(div().text_sm().child("Acting as yourself"));
        }
        let actions = principal
            .map(|p| task.actions_for(p.identity.as_deref()))
            .unwrap_or_default();
        let mut footer = div().flex().flex_wrap().gap_2();
        for (index, action, label, style) in [
            (
                0,
                ApprovalAction::Claim,
                "Claim",
                ModalButtonStyle::Secondary,
            ),
            (
                1,
                ApprovalAction::Approve,
                "Approve",
                ModalButtonStyle::Primary,
            ),
            (
                2,
                ApprovalAction::Reject,
                "Reject",
                ModalButtonStyle::Secondary,
            ),
            (
                3,
                ApprovalAction::Comment,
                "Comment",
                ModalButtonStyle::Secondary,
            ),
            (
                5,
                ApprovalAction::Complete,
                "Complete review",
                ModalButtonStyle::Primary,
            ),
        ] {
            let allowed = if action == ApprovalAction::Comment {
                task.actions_for(None).contains(&action)
            } else {
                actions.contains(&action)
            };
            if allowed {
                let host = host.clone();
                focus.push(controls[index].clone());
                footer = footer.child(modal_button(
                    ("approval-action", index),
                    label,
                    &controls[index],
                    style,
                    false,
                    move |window, cx| {
                        let _ = host.update(cx, |this, cx| {
                            this.request_approval_action(action, window, cx)
                        });
                    },
                ));
            }
        }
        if principal.is_none() && !editor.principals.is_empty() {
            body =
                body.child(div().text_sm().text_color(rgb(0x526071)).child(
                    "Select an eligible principal before claiming or deciding this request.",
                ));
        } else if focus.is_empty() {
            body = body.child(
                div()
                    .text_sm()
                    .text_color(rgb(0x526071))
                    .child("No actions are available for this request."),
            );
        }
        modal.body(body).footer(footer)
    }
}

fn needs_new_review(error: &ApprovalError) -> bool {
    matches!(
        error,
        ApprovalError::TaskChanged
            | ApprovalError::Ineligible
            | ApprovalError::Rejected(403 | 404 | 409)
            | ApprovalError::Client(
                ClientError::Denied | ClientError::Http(404) | ClientError::Stale
            )
    )
}

async fn load_checkpoint(
    store: ApprovalStore,
    clear: Option<ApprovalCheckpoint>,
) -> Result<Option<ApprovalCheckpoint>, String> {
    tokio::task::spawn_blocking(move || {
        if let Some(expected) = clear {
            store.clear(&expected)?;
        }
        store.load()
    })
    .await
    .unwrap_or_else(|_| Err("The saved approval could not be opened.".into()))
}

fn request_title(task: &ApprovalTask) -> String {
    format!("{} #{}", subject_kind(&task.subject.model), task.subject.id)
}

fn subject_kind(model: &str) -> &'static str {
    match model {
        "purchase_order" => "Purchase order",
        "sale_order" => "Sales order",
        "account_move" => "Accounting document",
        "account_payment" | "payment_transaction" => "Payment",
        "hr_expense_sheet" | "expense_sheet" => "Expense report",
        "ai_action_draft" => "AI draft",
        _ => "Business record",
    }
}

fn status_label(status: &ApprovalStatus) -> &'static str {
    match status {
        ApprovalStatus::Open => "Open",
        ApprovalStatus::Claimed => "Claimed",
        ApprovalStatus::Approved => "Approved",
        ApprovalStatus::Rejected => "Rejected",
        ApprovalStatus::Completed => "Completed",
        ApprovalStatus::Invalidated => "Invalidated",
        ApprovalStatus::Cancelled => "Cancelled",
    }
}

fn receipt_message(action: ApprovalAction, receipt: &ApprovalReceipt) -> String {
    match action {
        ApprovalAction::Comment => {
            format!("Comment saved on approval request #{}.", receipt.task_id)
        }
        _ => format!(
            "Approval request #{} · {}.",
            receipt.task_id,
            status_label(&receipt.status)
        ),
    }
}
