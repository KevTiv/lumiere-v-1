use super::*;

impl DesktopWindow {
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
        if self.workspace.saving || !matches!(self.workspace.checkpoint, Load::Ready(None)) {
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
        let store = match ExpenseDraftStore::for_company(&service.environment, &session) {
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
            let persist = store.clone();
            let checkpoint = attempt.checkpoint();
            let to_store = checkpoint.clone();
            let persisted = tokio::task::spawn_blocking(move || persist.begin(&to_store))
                .await
                .unwrap_or_else(|_| Err("The expense could not be saved locally.".into()));
            let (result, clear) = match persisted {
                Ok(()) => {
                    let result = service.client.save_standard_expense(&mut attempt).await;
                    let clear = result.is_ok()
                        || !attempt.was_dispatched()
                        || matches!(result, Err(ExpenseError::Rejected(_)));
                    (
                        result
                            .map(|saved| Some(saved.data))
                            .map_err(|error| error.to_string()),
                        clear,
                    )
                }
                Err(error) => (Err(error), false),
            };
            finish_expense(service, session, store, checkpoint, result, clear, send).await;
        });
        cx.notify();
    }

    pub(super) fn resolve_expense(&mut self, retry: bool, window: &Window, cx: &mut Context<Self>) {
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
        let checkpoint = checkpoint.clone();
        let store = match ExpenseDraftStore::for_company(&service.environment, &session) {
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
            let result = if retry {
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
            let clear = matches!(result, Ok(Some(_)));
            let result = result.map_err(|error| error.to_string());
            finish_expense(service, session, store, checkpoint, result, clear, send).await;
        });
        cx.notify();
    }

    pub(super) fn render_expenses(&self, can_create: bool, cx: &Context<Self>) -> Div {
        let mut body = div().flex().flex_col().gap_3();
        match &self.workspace.checkpoint {
            Load::Ready(Some(_)) => {
                body = body.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap_2()
                        .child("An expense is waiting for confirmation.")
                        .when(!self.workspace.saving, |row| {
                            row.child(
                                page_button(
                                    "check-expense",
                                    "Check saved expense",
                                    ButtonKind::Secondary,
                                )
                                .on_click(cx.listener(
                                    |this, _, window, cx| this.resolve_expense(false, window, cx),
                                )),
                            )
                        })
                        .when(
                            !self.workspace.saving
                                && can_create
                                && self.workspace.can_retry_checkpoint,
                            |row| {
                                row.child(
                                    page_button(
                                        "retry-expense",
                                        "Retry same expense",
                                        ButtonKind::Secondary,
                                    )
                                    .on_click(cx.listener(
                                        |this, _, window, cx| {
                                            this.resolve_expense(true, window, cx)
                                        },
                                    )),
                                )
                            },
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
        let mut modal =
            ModalViewBuilder::new("New expense").description("Standard expense without a receipt.");
        let body = if let Some(form) = &editor.form {
            focus.splice(..0, form.focus_handles(cx));
            div()
                .flex()
                .flex_col()
                .gap_3()
                .child(form.render(cx, editor.errors.as_ref()))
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
                        self.workspace.saving,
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
                        self.workspace.saving,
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

async fn finish_expense(
    service: SessionService,
    session: SessionSnapshot,
    store: ExpenseDraftStore,
    expected: ExpenseCheckpoint,
    result: Result<Option<u64>, String>,
    clear: bool,
    send: mpsc::Sender<SessionEvent>,
) {
    let checkpoint = tokio::task::spawn_blocking(move || {
        if clear {
            store.clear(&expected)?;
        }
        store.load()
    })
    .await
    .unwrap_or_else(|_| Err("The saved expense could not be opened.".into()));
    send_workspace(
        service,
        session,
        WorkspaceEvent::ExpenseChecked { result, checkpoint },
        send,
    )
    .await;
}
