use std::{fs::File, io::Read, path::PathBuf, sync::Arc};

use gpui::PathPromptOptions;
use lumiere_desktop_client::expenses::{
    MAX_RECEIPT_BYTES, ReceiptMetadata, validate_expense_receipt,
};

use super::*;

pub(crate) struct SelectedReceipt {
    metadata: ReceiptMetadata,
    data: Arc<[u8]>,
}

impl SelectedReceipt {
    fn read(path: PathBuf) -> Result<Self, String> {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Choose a receipt with a valid file name.")?;
        let metadata = path
            .metadata()
            .map_err(|_| "The receipt could not be opened.")?;
        if !metadata.is_file() {
            return Err("Choose a regular file for the receipt.".into());
        }
        if metadata.len() > MAX_RECEIPT_BYTES as u64 {
            return Err("The file is larger than the receipt upload limit.".into());
        }
        let file = File::open(&path).map_err(|_| "The receipt could not be opened.")?;
        if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
            return Err("Choose a regular file for the receipt.".into());
        }
        let mut bytes = Vec::new();
        file.take(MAX_RECEIPT_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "The receipt could not be read.")?;
        let metadata = validate_expense_receipt(name, &bytes).map_err(|error| error.to_string())?;
        Ok(Self {
            metadata,
            data: bytes.into(),
        })
    }
}

fn receipt_label(metadata: &ReceiptMetadata) -> String {
    format!(
        "{} · {} · {} bytes",
        metadata.file_name, metadata.mime_type, metadata.file_size
    )
}

impl DesktopWindow {
    fn pick_receipt(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
        on_finish: impl FnOnce(
            &mut Self,
            Result<Option<SelectedReceipt>, String>,
            &mut Window,
            &mut Context<Self>,
        ) + 'static,
    ) {
        let picker = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("Choose receipt".into()),
        });
        let runtime = self.runtime.clone();
        cx.spawn_in(window, async move |this, cx| {
            let result = match picker.await {
                Ok(Ok(Some(paths))) => match paths.into_iter().next() {
                    Some(path) => runtime
                        .spawn_blocking(move || SelectedReceipt::read(path))
                        .await
                        .map_err(|_| "The receipt could not be read.".to_owned())
                        .and_then(|selected| selected.map(Some)),
                    None => Ok(None),
                },
                Ok(Ok(None)) => Ok(None),
                _ => Err("The file picker could not be opened.".into()),
            };
            let _ = cx.update(|window, cx| {
                let _ = this.update(cx, |this, cx| on_finish(this, result, window, cx));
            });
        })
        .detach();
    }

    fn choose_expense_receipt(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Some(Dialog {
            body: DialogBody::NewExpense(editor),
            ..
        }) = &mut self.workspace.dialog
        else {
            return;
        };
        if editor.receipt_loading || self.workspace.saving {
            return;
        }
        editor.receipt_loading = true;
        editor.error = None;
        let editor_id = editor.editor_id;
        self.pick_receipt(window, cx, move |this, selected, _, cx| {
            let editor = match &mut this.workspace.dialog {
                Some(Dialog {
                    body: DialogBody::NewExpense(editor),
                    ..
                }) if editor.editor_id == editor_id => Some(editor),
                _ => this
                    .workspace
                    .expense_draft
                    .as_mut()
                    .filter(|editor| editor.editor_id == editor_id),
            };
            if let Some(editor) = editor {
                editor.receipt_loading = false;
                if service.client.is_current(session.scope) {
                    match selected {
                        Ok(Some(receipt)) => editor.receipt = Some(receipt),
                        Ok(None) => {}
                        Err(error) => editor.error = Some(error),
                    }
                }
                cx.notify();
            }
        });
        cx.notify();
    }

    fn remove_expense_receipt(&mut self, cx: &mut Context<Self>) {
        if let Some(Dialog {
            body: DialogBody::NewExpense(editor),
            ..
        }) = &mut self.workspace.dialog
            && !editor.receipt_loading
            && !self.workspace.saving
        {
            editor.receipt = None;
            editor.error = None;
            cx.notify();
        }
    }

    pub(super) fn discard_expense_form(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(Dialog {
            body: DialogBody::NewExpense(editor),
            ..
        }) = &mut self.workspace.dialog
        {
            editor.form = None;
        }
        self.workspace.expense_draft = None;
        self.close_dialog(window, cx);
    }

    pub(super) fn show_expense(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        let Load::Ready(rows) = &self.workspace.expenses else {
            return;
        };
        if let Some(row) = rows.iter().find(|row| row.id == id).cloned() {
            self.open_dialog(DialogBody::Expense(row), window, cx);
        }
    }

    pub(super) fn new_expense(
        &mut self,
        _: &ClickEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if !can_create_expense(&session) || !matches!(self.workspace.checkpoint, Load::Ready(None))
        {
            return;
        }
        if let Some(editor) = self.workspace.expense_draft.take() {
            self.open_dialog(DialogBody::NewExpense(editor), window, cx);
            return;
        }
        self.open_dialog(
            DialogBody::NewExpense(ExpenseEditor {
                options: Load::Loading,
                form: None,
                errors: None,
                error: None,
                receipt: None,
                receipt_loading: false,
                editor_id: Uuid::new_v4(),
            }),
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let options = service.client.load_expense_options().await;
            send_workspace(service, session, WorkspaceEvent::Options(options), send).await;
        });
    }

    pub(super) fn submit_expense(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Some(Dialog {
            body: DialogBody::NewExpense(editor),
            ..
        }) = &mut self.workspace.dialog
        else {
            return;
        };
        if self.workspace.saving
            || editor.receipt_loading
            || !matches!(self.workspace.checkpoint, Load::Ready(None))
        {
            return;
        }
        let (Load::Ready(options), Some(form)) = (&editor.options, &editor.form) else {
            return;
        };
        let values = match form.values(cx) {
            Ok(values) => values,
            Err(errors) => {
                editor.errors = Some(errors);
                cx.notify();
                return;
            }
        };
        let id = |field| {
            values
                .get(field)
                .and_then(|value| value.parse::<u64>().ok())
        };
        let (Some(employee_id), Some(pricelist_id)) = (id("employee"), id("pricelist")) else {
            editor.error = Some("Choose an employee and price list.".into());
            cx.notify();
            return;
        };
        let value = |field| values.get(field).unwrap_or_default().to_owned();
        let input = StandardExpenseInput {
            request_id: Uuid::new_v4().to_string(),
            employee_id,
            pricelist_id,
            name: value("name"),
            date: value("date"),
            unit_amount: value("amount"),
            quantity: value("quantity"),
        };
        let mut attempt = match service.client.prepare_standard_expense(options, input) {
            Ok(attempt) => attempt,
            Err(error) => {
                editor.error = Some(error.to_string());
                cx.notify();
                return;
            }
        };
        let receipt = editor
            .receipt
            .as_ref()
            .map(|selected| selected.data.clone());
        if let Some(selected) = &editor.receipt
            && let Err(error) = attempt.attach_receipt(selected.metadata.clone())
        {
            editor.error = Some(error.to_string());
            cx.notify();
            return;
        }
        let store = match expense_draft_store(&service.environment, &session) {
            Ok(store) => store,
            Err(error) => {
                editor.error = Some(error);
                cx.notify();
                return;
            }
        };
        editor.error = None;
        editor.errors = None;
        self.workspace.saving = true;
        self.run(cx, window, |send| async move {
            let draft_store = store.clone();
            let mut checkpoint = attempt.checkpoint();
            let original = checkpoint.clone();
            let persisted = tokio::task::spawn_blocking(move || draft_store.begin(&original))
                .await
                .unwrap_or_else(|_| Err("The expense could not be saved locally.".into()));
            let (result, clear) = match persisted {
                Ok(()) => {
                    let result = match receipt.as_deref() {
                        Some(bytes) => {
                            service
                                .client
                                .save_standard_expense_with_receipt(
                                    &mut attempt,
                                    Some(bytes),
                                    save_receipt_progress(&store, &mut checkpoint),
                                )
                                .await
                        }
                        None => service.client.save_standard_expense(&mut attempt).await,
                    };
                    let clear = result.is_ok()
                        || (receipt.is_none()
                            && (!attempt.was_dispatched()
                                || matches!(result, Err(ExpenseError::Rejected(_)))));
                    (
                        result
                            .map(|saved| Some(saved.data))
                            .map_err(|error| error.to_string()),
                        clear,
                    )
                }
                Err(error) => (Err(error), false),
            };
            let completion = ExpenseCompletion {
                result,
                clear,
                receipt_file_required: false,
            };
            finish_expense(service, session, store, checkpoint, completion, send).await;
        });
        cx.notify();
    }

    pub(super) fn resolve_expense(&mut self, retry: bool, window: &Window, cx: &mut Context<Self>) {
        self.resolve_expense_with_receipt(retry, None, window, cx);
    }

    fn reattach_expense_receipt(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Load::Ready(Some(checkpoint)) = &self.workspace.checkpoint else {
            return;
        };
        let Some(expected) = checkpoint.receipt().cloned() else {
            return;
        };
        if self.workspace.saving
            || !self.workspace.can_retry_checkpoint
            || !can_create_expense(&session)
        {
            return;
        }
        self.workspace.saving = true;
        self.pick_receipt(window, cx, move |this, selected, window, cx| {
            if !this
                .workspace_session()
                .is_some_and(|(_, active)| active.scope == session.scope)
            {
                return;
            }
            this.workspace.saving = false;
            if !service.client.is_current(session.scope) {
                this.workspace.notice = Some("Your session changed. Check saved expense to continue.".into());
                cx.notify();
                return;
            }
            match selected {
                Ok(Some(selected)) if selected.metadata == expected => {
                    this.resolve_expense_with_receipt(true, Some(selected.data), window, cx);
                }
                Ok(Some(_)) => this.workspace.notice = Some(
                    "This file differs from the original receipt. Choose the original file to continue.".into(),
                ),
                Ok(None) => {}
                Err(error) => this.workspace.notice = Some(error),
            }
            cx.notify();
        });
        cx.notify();
    }

    fn resolve_expense_with_receipt(
        &mut self,
        retry: bool,
        receipt: Option<Arc<[u8]>>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Load::Ready(Some(checkpoint)) = &self.workspace.checkpoint else {
            return;
        };
        if self.workspace.saving
            || (retry && (!self.workspace.can_retry_checkpoint || !can_create_expense(&session)))
        {
            return;
        }
        let mut checkpoint = checkpoint.clone();
        let store = match expense_draft_store(&service.environment, &session) {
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
            let result = if retry && checkpoint.receipt().is_some() {
                service
                    .client
                    .retry_standard_expense_with_receipt(
                        checkpoint.clone(),
                        receipt.as_deref(),
                        save_receipt_progress(&store, &mut checkpoint),
                    )
                    .await
                    .map(|saved| Some(saved.data))
            } else if retry {
                service
                    .client
                    .retry_standard_expense(checkpoint.clone())
                    .await
                    .map(|saved| Some(saved.data))
            } else {
                match service.client.restore_standard_expense(checkpoint.clone()) {
                    Ok(attempt) => service
                        .client
                        .check_standard_expense(&attempt)
                        .await
                        .map(|saved| saved.data),
                    Err(error) => Err(error),
                }
            };
            let completion = ExpenseCompletion {
                clear: matches!(result, Ok(Some(_))),
                receipt_file_required: matches!(result, Err(ExpenseError::ReceiptFileRequired)),
                result: result.map_err(|error| error.to_string()),
            };
            finish_expense(service, session, store, checkpoint, completion, send).await;
        });
        cx.notify();
    }

    pub(super) fn render_expenses(&self, can_create: bool, cx: &Context<Self>) -> Div {
        let mut body = div().flex().flex_col().gap_3();
        match &self.workspace.checkpoint {
            Load::Ready(Some(checkpoint)) => {
                let can_retry =
                    !self.workspace.saving && can_create && self.workspace.can_retry_checkpoint;
                body = body.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child("An expense is waiting for confirmation.")
                        .children(checkpoint.receipt().map(|metadata| {
                            div()
                                .text_sm()
                                .text_color(rgb(0x526071))
                                .child(receipt_label(metadata))
                        }))
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .gap_2()
                                .when(!self.workspace.saving, |row| {
                                    row.child(
                                        page_button(
                                            "check-expense",
                                            "Check saved expense",
                                            ButtonKind::Secondary,
                                        )
                                        .on_click(
                                            cx.listener(|this, _, window, cx| {
                                                this.resolve_expense(false, window, cx)
                                            }),
                                        ),
                                    )
                                })
                                .when(can_retry, |row| {
                                    row.child(
                                        page_button(
                                            "retry-expense",
                                            "Retry same expense",
                                            ButtonKind::Secondary,
                                        )
                                        .on_click(
                                            cx.listener(|this, _, window, cx| {
                                                this.resolve_expense(true, window, cx)
                                            }),
                                        ),
                                    )
                                })
                                .when(can_retry && checkpoint.receipt().is_some(), |row| {
                                    row.child(
                                        page_button(
                                            "reattach-expense-receipt",
                                            "Reattach original and retry",
                                            ButtonKind::Secondary,
                                        )
                                        .on_click(
                                            cx.listener(|this, _, window, cx| {
                                                this.reattach_expense_receipt(window, cx)
                                            }),
                                        ),
                                    )
                                }),
                        ),
                );
            }
            Load::Failed(message) => {
                body = body.child(ViewBuilder::message(
                    "Saved expense unavailable",
                    message.clone(),
                ))
            }
            _ => {}
        }
        match &self.workspace.expenses {
            Load::Ready(rows) => {
                let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
                    Some(DialogBody::Expense(row)) => Some(row.id),
                    _ => None,
                };
                let host = cx.entity().downgrade();
                body.child(expense_view::expense_table(
                    rows,
                    selected,
                    move |id, _, window, cx| {
                        let _ = host.update(cx, |this, cx| this.show_expense(id, window, cx));
                    },
                ))
            }
            state => body.child(load_message(
                state,
                "Loading expenses",
                "Expenses unavailable",
            )),
        }
    }

    pub(super) fn expense_dialog(
        &self,
        dialog: &Dialog,
        editor: &ExpenseEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        let mut modal = ModalViewBuilder::new("New expense")
            .description("Record a standard expense with an optional receipt.");
        let disabled = self.workspace.saving || editor.receipt_loading;
        focus.clear();
        let body = if let Some(form) = &editor.form {
            focus.extend(form.focus_handles(cx));
            let host = cx.entity().downgrade();
            let remove = host.clone();
            let attached = editor.receipt.is_some();
            if !disabled {
                focus.push(dialog.actions[2].clone());
                if attached {
                    focus.push(dialog.actions[3].clone());
                }
            }
            div()
                .flex()
                .flex_col()
                .gap_3()
                .child(form.render(cx, editor.errors.as_ref()))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(gpui::FontWeight::MEDIUM)
                                .child("Receipt"),
                        )
                        .child(div().text_sm().text_color(rgb(0x526071)).child(
                            editor.receipt.as_ref().map_or_else(
                                || "No receipt selected.".to_owned(),
                                |receipt| receipt_label(&receipt.metadata),
                            ),
                        ))
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .gap_2()
                                .child(modal_button(
                                    "select-expense-receipt",
                                    if editor.receipt_loading {
                                        "Choosing file…"
                                    } else if attached {
                                        "Replace receipt"
                                    } else {
                                        "Choose receipt"
                                    },
                                    &dialog.actions[2],
                                    ModalButtonStyle::Secondary,
                                    disabled,
                                    move |window, cx| {
                                        let _ = host.update(cx, |this, cx| {
                                            this.choose_expense_receipt(window, cx)
                                        });
                                    },
                                ))
                                .when(attached, |row| {
                                    row.child(modal_button(
                                        "remove-expense-receipt",
                                        "Remove receipt",
                                        &dialog.actions[3],
                                        ModalButtonStyle::Secondary,
                                        disabled,
                                        move |_, cx| {
                                            let _ = remove.update(cx, |this, cx| {
                                                this.remove_expense_receipt(cx)
                                            });
                                        },
                                    ))
                                }),
                        ),
                )
                .children(editor.error.as_ref().map(|text| {
                    div()
                        .text_sm()
                        .text_color(rgb(0x9b2c25))
                        .child(text.clone())
                }))
        } else {
            load_message(
                &editor.options,
                "Loading expense choices",
                "Expense choices unavailable",
            )
        };
        if matches!(self.workspace.checkpoint, Load::Ready(None)) && editor.form.is_some() {
            if !disabled {
                focus.extend([dialog.actions[1].clone(), dialog.actions[0].clone()]);
            }
            let host = cx.entity().downgrade();
            let discard = host.clone();
            modal = modal.footer(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_2()
                    .justify_end()
                    .child(modal_button(
                        "discard-expense",
                        "Discard draft",
                        &dialog.actions[1],
                        ModalButtonStyle::Destructive,
                        disabled,
                        move |window, cx| {
                            let _ = discard
                                .update(cx, |this, cx| this.discard_expense_form(window, cx));
                        },
                    ))
                    .child(modal_button(
                        "submit-expense",
                        if self.workspace.saving {
                            "Saving…"
                        } else {
                            "Save expense"
                        },
                        &dialog.actions[0],
                        ModalButtonStyle::Primary,
                        disabled,
                        move |window, cx| {
                            let _ = host.update(cx, |this, cx| this.submit_expense(window, cx));
                        },
                    )),
            );
        }
        modal.body(body)
    }
}

pub(super) fn modified_expense(form: &Form, cx: &App) -> bool {
    ["name", "date", "employee", "pricelist", "amount"]
        .into_iter()
        .any(|field| form.value(field, cx).is_some_and(|value| !value.is_empty()))
        || form
            .value("quantity", cx)
            .is_some_and(|quantity| quantity != "1")
}

pub(super) fn build_expense_form(options: &ExpenseOptions, cx: &mut App) -> Form {
    let employees = options
        .employees
        .iter()
        .map(|item| SelectOption::new(item.id.to_string(), item.name.clone()))
        .collect();
    let pricelists = options
        .pricelists
        .iter()
        .map(|item| SelectOption::new(item.id.to_string(), item.name.clone()))
        .collect();
    FormBuilder::new()
        .field(FormField::text("name", "Expense name").required())
        .field(FormField::date("date", "Date").required())
        .field(FormField::select("employee", "Employee", employees).required())
        .field(FormField::select("pricelist", "Price list", pricelists).required())
        .field(FormField::decimal("amount", "Unit amount").required())
        .field(
            FormField::decimal("quantity", "Quantity")
                .default_value("1")
                .required(),
        )
        .build(cx)
}

fn save_receipt_progress<'a>(
    store: &'a ExpenseDraftStore,
    previous: &'a mut ExpenseCheckpoint,
) -> impl FnMut(&ExpenseCheckpoint) -> Result<(), String> + Send + 'a {
    move |next| {
        store.replace(previous, next)?;
        *previous = next.clone();
        Ok(())
    }
}

struct ExpenseCompletion {
    result: Result<Option<u64>, String>,
    clear: bool,
    receipt_file_required: bool,
}

async fn finish_expense(
    service: SessionService,
    session: SessionSnapshot,
    store: ExpenseDraftStore,
    expected: ExpenseCheckpoint,
    completion: ExpenseCompletion,
    send: mpsc::Sender<SessionEvent>,
) {
    let checkpoint = tokio::task::spawn_blocking(move || {
        if completion.clear {
            store.clear(&expected)?;
        }
        store.load()
    })
    .await
    .unwrap_or_else(|_| Err("The saved expense could not be opened.".into()));
    send_workspace(
        service,
        session,
        WorkspaceEvent::ExpenseChecked {
            result: completion.result,
            checkpoint,
            receipt_file_required: completion.receipt_file_required,
        },
        send,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn selected_receipt_retains_exact_bytes_and_detects_a_changed_original() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("receipt.pdf");
        let original = b"%PDF-1.6\nsynthetic receipt A\n%%EOF\n";
        fs::write(&path, original).unwrap();
        let selected = SelectedReceipt::read(path.clone()).unwrap();

        assert_eq!(selected.metadata.file_name, "receipt.pdf");
        assert_eq!(selected.metadata.mime_type, "application/pdf");
        assert_eq!(selected.metadata.file_size, original.len() as u64);

        fs::write(&path, b"%PDF-1.6\nsynthetic receipt B\n%%EOF\n").unwrap();
        let changed = SelectedReceipt::read(path).unwrap();
        assert_eq!(changed.metadata.file_size, selected.metadata.file_size);
        assert_ne!(changed.metadata, selected.metadata);
        assert_eq!(&*selected.data, original);
    }

    #[test]
    fn rejects_directories_and_oversized_receipts_before_reading() {
        let directory = tempfile::tempdir().unwrap();
        assert!(SelectedReceipt::read(directory.path().to_owned()).is_err());

        let oversized = directory.path().join("oversized.pdf");
        File::create(&oversized)
            .unwrap()
            .set_len(MAX_RECEIPT_BYTES as u64 + 1)
            .unwrap();
        assert!(SelectedReceipt::read(oversized).is_err());
    }
}
