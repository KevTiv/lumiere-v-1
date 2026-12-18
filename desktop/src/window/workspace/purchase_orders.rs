use lumiere_desktop_client::purchase_orders::{
    PurchaseOrderCheckpoint, PurchaseOrderChoices, PurchaseOrderError, PurchaseOrderInput,
    can_create_purchase_order,
};

use super::*;

type PurchaseOrderStore = super::super::checkpoint::CheckpointStore<PurchaseOrderCheckpoint>;
pub(crate) type PendingPurchaseOrder = Result<Option<PurchaseOrderCheckpoint>, String>;

#[derive(Default)]
pub(super) struct PurchaseOrderWorkspace {
    pending: Load<Option<PurchaseOrderCheckpoint>>,
    can_retry: bool,
}

impl PurchaseOrderWorkspace {
    pub(super) fn restoring(&mut self) {
        self.pending = Load::Loading;
        self.can_retry = false;
    }

    pub(super) fn restore(&mut self, pending: PendingPurchaseOrder) {
        self.pending = Load::from_result(pending);
        self.can_retry = false;
    }
}

pub(super) struct PurchaseOrderEditor {
    choices: Load<Scoped<PurchaseOrderChoices>>,
    form: Option<Form>,
    errors: Option<FormErrors>,
    error: Option<String>,
}

pub(crate) enum PurchaseOrderEvent {
    Choices(Result<Scoped<PurchaseOrderChoices>, ClientError>),
    Checked {
        result: Result<Option<u64>, String>,
        pending: PendingPurchaseOrder,
    },
}

impl DesktopWindow {
    pub(super) fn purchase_order_actions(
        &self,
        mut page: PageBuilder,
        session: &SessionSnapshot,
        cx: &Context<Self>,
    ) -> PageBuilder {
        if self.workspace.saving {
            return page;
        }
        let orders = &self.workspace.purchase_orders;
        match &orders.pending {
            Load::Ready(None) if can_create_purchase_order(session) => {
                page = page.action(
                    page_button(
                        "new-purchase-order",
                        "New purchase order",
                        ButtonKind::Primary,
                    )
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.open_purchase_order_form(window, cx);
                    })),
                );
            }
            Load::Ready(Some(_)) => {
                page = page.action(
                    page_button(
                        "check-purchase-order",
                        "Check saved order",
                        ButtonKind::Secondary,
                    )
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.resume_purchase_order(false, window, cx);
                    })),
                );
                if orders.can_retry && can_create_purchase_order(session) {
                    page = page.action(
                        page_button(
                            "retry-purchase-order",
                            "Retry saved order",
                            ButtonKind::Primary,
                        )
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.resume_purchase_order(true, window, cx);
                        })),
                    );
                }
            }
            Load::Failed(error) => {
                page = page.content(
                    div()
                        .text_sm()
                        .text_color(rgb(0x9b2c25))
                        .child(error.clone()),
                );
            }
            _ => {}
        }
        page
    }

    fn open_purchase_order_form(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving
            || self.workspace.dialog.is_some()
            || self.workspace.page != Page::Catalog(CatalogKind::PurchaseOrders)
            || !can_create_purchase_order(&session)
            || !matches!(self.workspace.purchase_orders.pending, Load::Ready(None))
        {
            return;
        }
        self.open_dialog(
            DialogBody::NewPurchaseOrder(PurchaseOrderEditor {
                choices: Load::Loading,
                form: None,
                errors: None,
                error: None,
            }),
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let result = service.client.load_purchase_order_choices().await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::PurchaseOrders(PurchaseOrderEvent::Choices(result)),
                send,
            )
            .await;
        });
    }

    fn submit_purchase_order(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving
            || !matches!(self.workspace.purchase_orders.pending, Load::Ready(None))
        {
            return;
        }
        let Some(editor) = self.purchase_order_editor() else {
            return;
        };
        let (Load::Ready(choices), Some(form)) = (&editor.choices, &editor.form) else {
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
        let field = |key| {
            values
                .get(key)
                .map(str::trim)
                .filter(|value| !value.is_empty())
        };
        let Some(vendor_id) = field("vendor").and_then(|value| value.parse().ok()) else {
            return;
        };
        let Some(pricelist_id) = field("pricelist").and_then(|value| value.parse().ok()) else {
            return;
        };
        let input = PurchaseOrderInput {
            vendor_id,
            pricelist_id,
            payment_term_id: field("payment-term").and_then(|value| value.parse().ok()),
            vendor_reference: field("vendor-reference").map(str::to_owned),
            origin: field("source").map(str::to_owned),
            notes: field("notes").map(str::to_owned),
            expected_delivery: field("expected-delivery").map(str::to_owned),
        };
        let checkpoint =
            match service
                .client
                .prepare_purchase_order(choices, Uuid::new_v4().to_string(), input)
            {
                Ok(checkpoint) => checkpoint,
                Err(error) => {
                    editor.error = Some(error.to_string());
                    cx.notify();
                    return;
                }
            };
        editor.errors = None;
        editor.error = None;
        self.run_purchase_order(
            service,
            session,
            checkpoint,
            OrderAction::Create,
            window,
            cx,
        );
    }

    fn resume_purchase_order(&mut self, retry: bool, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.saving
            || self.workspace.dialog.is_some()
            || (retry
                && (!self.workspace.purchase_orders.can_retry
                    || !can_create_purchase_order(&session)))
        {
            return;
        }
        let Load::Ready(Some(checkpoint)) = &self.workspace.purchase_orders.pending else {
            return;
        };
        let action = if retry {
            OrderAction::Retry
        } else {
            OrderAction::Check
        };
        self.run_purchase_order(service, session, checkpoint.clone(), action, window, cx);
    }

    fn run_purchase_order(
        &mut self,
        service: SessionService,
        session: SessionSnapshot,
        checkpoint: PurchaseOrderCheckpoint,
        action: OrderAction,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        self.workspace.saving = true;
        self.workspace.purchase_orders.can_retry = false;
        self.run(cx, window, |send| async move {
            let store = purchase_order_store(&service, &session);
            let result = async {
                let store = store.clone()?;
                if matches!(action, OrderAction::Create) {
                    let writer = store.clone();
                    let intent = checkpoint.clone();
                    order_store_worker(tokio::task::spawn_blocking(move || writer.begin(&intent))).await?;
                }
                if matches!(action, OrderAction::Retry) {
                    let writer = store.clone();
                    let intent = checkpoint.clone();
                    order_store_worker(tokio::task::spawn_blocking(move || writer.replace(&intent, &intent))).await?;
                }
                let result = if matches!(action, OrderAction::Check) {
                    service.client.check_purchase_order(session.scope, &checkpoint).await.map(|response| response.data)
                } else {
                    service.client.create_purchase_order(session.scope, &checkpoint).await.map(|response| Some(response.data))
                };
                if matches!(&result, Ok(Some(_)))
                    || (matches!(action, OrderAction::Create) && matches!(&result, Err(error) if !matches!(error, PurchaseOrderError::Unconfirmed)))
                {
                    order_store_worker(tokio::task::spawn_blocking(move || store.clear(&checkpoint))).await?;
                }
                result.map_err(|error| error.to_string())
            }.await;
            let pending = read_order_store(store).await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::PurchaseOrders(PurchaseOrderEvent::Checked { result, pending }),
                send,
            ).await;
        });
        cx.notify();
    }

    fn purchase_order_editor(&mut self) -> Option<&mut PurchaseOrderEditor> {
        match &mut self.workspace.dialog.as_mut()?.body {
            DialogBody::NewPurchaseOrder(editor) => Some(editor),
            _ => None,
        }
    }

    pub(super) fn apply_purchase_order(
        &mut self,
        event: PurchaseOrderEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            PurchaseOrderEvent::Choices(result) => {
                if let Some(Dialog {
                    body: DialogBody::NewPurchaseOrder(editor),
                    state,
                    ..
                }) = &mut self.workspace.dialog
                {
                    if let Ok(choices) = &result {
                        let form = build_purchase_order_form(&choices.data, cx);
                        state.focus_initial(window, form.focus_handles(cx).first());
                        editor.form = Some(form);
                    }
                    editor.choices = Load::from_result(result);
                }
            }
            PurchaseOrderEvent::Checked { result, pending } => {
                self.workspace.saving = false;
                self.workspace.purchase_orders.pending = Load::from_result(pending);
                self.workspace.purchase_orders.can_retry = matches!(result, Ok(None));
                match result {
                    Ok(Some(id)) => {
                        self.show_linked_catalog_record(
                            CatalogKind::PurchaseOrders,
                            id,
                            window,
                            cx,
                        );
                        self.workspace.notice = Some(format!("Purchase order {id} created."));
                    }
                    Ok(None) => {
                        self.workspace.notice = Some("The order is still unconfirmed. Retry the saved request to use the same order key.".into());
                    }
                    Err(error) => {
                        if matches!(self.workspace.purchase_orders.pending, Load::Ready(Some(_))) {
                            self.close_dialog(window, cx);
                            self.workspace.notice = Some(error);
                        } else if let Some(editor) = self.purchase_order_editor() {
                            editor.error = Some(error);
                        } else {
                            self.workspace.notice = Some(error);
                        }
                    }
                }
            }
        }
        cx.notify();
    }

    pub(super) fn purchase_order_dialog(
        &self,
        dialog: &Dialog,
        editor: &PurchaseOrderEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.clear();
        let modal = ModalViewBuilder::new("New purchase order");
        if self.workspace.saving {
            return modal.body(ViewBuilder::message("Saving draft order", ""));
        }
        let (Load::Ready(choices), Some(form)) = (&editor.choices, &editor.form) else {
            return modal.body(load_message(
                &editor.choices,
                "Loading purchase order choices",
                "Purchase order choices unavailable",
            ));
        };
        if choices.data.vendors.is_empty() || choices.data.pricelists.is_empty() {
            return modal.body(ViewBuilder::message(
                "Vendor and price list required",
                "There are no available vendors or price lists for this company.",
            ));
        }
        let allowed = matches!(self.workspace.purchase_orders.pending, Load::Ready(None));
        if allowed {
            focus.extend(form.focus_handles(cx));
            focus.push(dialog.actions[0].clone());
        }
        let body = div()
            .flex()
            .flex_col()
            .gap_3()
            .child(form.render(cx, editor.errors.as_ref()))
            .children(editor.error.as_ref().map(|message| {
                div()
                    .text_sm()
                    .text_color(rgb(0x9b2c25))
                    .child(message.clone())
            }));
        let host = cx.entity().downgrade();
        modal.body(body).footer(modal_button(
            "save-purchase-order",
            "Create draft order",
            &dialog.actions[0],
            ModalButtonStyle::Primary,
            !allowed,
            move |window, cx| {
                let _ = host.update(cx, |this, cx| this.submit_purchase_order(window, cx));
            },
        ))
    }
}

#[derive(Clone, Copy)]
enum OrderAction {
    Create,
    Check,
    Retry,
}

fn purchase_order_store(
    service: &SessionService,
    session: &SessionSnapshot,
) -> Result<PurchaseOrderStore, String> {
    PurchaseOrderStore::for_company(
        "purchase-order-checkpoints-v1",
        &service.environment,
        session,
    )
}

pub(super) async fn load_pending_order(
    service: &SessionService,
    session: &SessionSnapshot,
) -> Result<Option<PurchaseOrderCheckpoint>, String> {
    read_order_store(purchase_order_store(service, session)).await
}

async fn read_order_store(
    store: Result<PurchaseOrderStore, String>,
) -> Result<Option<PurchaseOrderCheckpoint>, String> {
    let store = store?;
    order_store_worker(tokio::task::spawn_blocking(move || store.load())).await
}

async fn order_store_worker<T>(
    task: tokio::task::JoinHandle<Result<T, String>>,
) -> Result<T, String> {
    task.await
        .map_err(|_| "The saved purchase order could not be accessed.")?
}

fn build_purchase_order_form(choices: &PurchaseOrderChoices, cx: &mut App) -> Form {
    let mut form = FormBuilder::new()
        .field(
            FormField::select(
                "vendor",
                "Vendor",
                choices
                    .vendors
                    .iter()
                    .map(|vendor| SelectOption::new(vendor.id.to_string(), vendor.name.clone()))
                    .collect(),
            )
            .required(),
        )
        .field(
            FormField::select(
                "pricelist",
                "Price list",
                choices
                    .pricelists
                    .iter()
                    .map(|list| SelectOption::new(list.id.to_string(), list.name.clone()))
                    .collect(),
            )
            .required(),
        )
        .field(FormField::text("vendor-reference", "Vendor reference"))
        .field(FormField::text("source", "Source document"))
        .field(FormField::date("expected-delivery", "Expected delivery"));
    if !choices.terms.is_empty() {
        form = form.field(FormField::select(
            "payment-term",
            "Payment terms",
            std::iter::once(SelectOption::new("", "None"))
                .chain(
                    choices
                        .terms
                        .iter()
                        .map(|term| SelectOption::new(term.id.to_string(), term.name.clone())),
                )
                .collect(),
        ));
    }
    form.field(FormField::text("notes", "Notes")).build(cx)
}
