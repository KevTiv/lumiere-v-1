use lumiere_desktop_client::catalog::CatalogSnapshot;

use super::purchase_orders::PendingPurchaseOrder;
use super::*;

const PAGE_SIZE: usize = 25;

#[derive(Default)]
pub(super) struct CatalogWorkspace {
    records: Load<CatalogSnapshot>,
    offset: usize,
    query: String,
}

pub(crate) enum CatalogEvent {
    List {
        kind: CatalogKind,
        result: Result<CatalogSnapshot, ClientError>,
        order_checkpoint: Option<PendingPurchaseOrder>,
    },
    LinkedRecord {
        kind: CatalogKind,
        id: u64,
        list: Result<CatalogSnapshot, ClientError>,
        detail: Result<CatalogDetail, ClientError>,
        order_checkpoint: Option<PendingPurchaseOrder>,
    },
    Detail {
        kind: CatalogKind,
        id: u64,
        result: Result<CatalogDetail, ClientError>,
    },
}

impl DesktopWindow {
    pub(super) fn load_catalog(
        &mut self,
        kind: CatalogKind,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.workspace.catalog.records = Load::Loading;
        if kind == CatalogKind::PurchaseOrders {
            self.workspace.purchase_orders.restoring();
        }
        self.run(cx, window, |send| async move {
            let (result, order_checkpoint) = tokio::join!(
                service.client.load_catalog(kind),
                catalog_order_checkpoint(kind, &service, &session),
            );
            send_workspace(
                service,
                session,
                WorkspaceEvent::Catalog(CatalogEvent::List {
                    kind,
                    result: result.map(|response| response.data),
                    order_checkpoint,
                }),
                send,
            )
            .await;
        });
    }

    pub(super) fn apply_catalog(&mut self, event: CatalogEvent) {
        match event {
            CatalogEvent::List {
                kind,
                result,
                order_checkpoint,
            } if self.workspace.page == Page::Catalog(kind) => {
                self.workspace.catalog.records = Load::from_result(result);
                if let Some(result) = order_checkpoint {
                    self.workspace.purchase_orders.restore(result);
                }
            }
            CatalogEvent::LinkedRecord {
                kind,
                id,
                list,
                detail,
                order_checkpoint,
            } => {
                self.apply_catalog(CatalogEvent::List {
                    kind,
                    result: list,
                    order_checkpoint,
                });
                self.apply_catalog(CatalogEvent::Detail {
                    kind,
                    id,
                    result: detail,
                });
            }
            CatalogEvent::Detail { kind, id, result } => {
                if let Some(Dialog {
                    body:
                        DialogBody::CatalogRecord {
                            kind: current_kind,
                            id: current_id,
                            data,
                        },
                    ..
                }) = &mut self.workspace.dialog
                    && *current_kind == kind
                    && *current_id == id
                {
                    *data = Load::from_result(result);
                }
            }
            _ => {}
        }
    }

    pub(super) fn show_linked_catalog_record(
        &mut self,
        kind: CatalogKind,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.close_dialog(window, cx);
        self.prepare_page(Page::Catalog(kind));
        self.workspace.catalog.records = Load::Loading;
        if kind == CatalogKind::PurchaseOrders {
            self.workspace.purchase_orders.restoring();
        }
        self.open_dialog(
            DialogBody::CatalogRecord {
                kind,
                id,
                data: Load::Loading,
            },
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let (list, detail, order_checkpoint) = tokio::join!(
                service.client.load_catalog(kind),
                service.client.load_catalog_detail(kind, id),
                catalog_order_checkpoint(kind, &service, &session),
            );
            send_workspace(
                service,
                session,
                WorkspaceEvent::Catalog(CatalogEvent::LinkedRecord {
                    kind,
                    id,
                    list: list.map(|result| result.data),
                    detail: detail.map(|result| result.data),
                    order_checkpoint,
                }),
                send,
            )
            .await;
        });
    }

    fn show_catalog_record(
        &mut self,
        kind: CatalogKind,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.page != Page::Catalog(kind)
            || !matches!(&self.workspace.catalog.records, Load::Ready(snapshot) if snapshot.records.iter().any(|row| row.id == id))
        {
            return;
        }

        self.open_dialog(
            DialogBody::CatalogRecord {
                kind,
                id,
                data: Load::Loading,
            },
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .load_catalog_detail(kind, id)
                .await
                .map(|response| response.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Catalog(CatalogEvent::Detail { kind, id, result }),
                send,
            )
            .await;
        });
    }

    fn open_catalog_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let form = FormBuilder::new()
            .field(
                FormField::text("search", "Search records")
                    .default_value(self.workspace.catalog.query.clone()),
            )
            .build(cx);
        self.open_dialog(DialogBody::CatalogFilter { form }, window, cx);
    }

    fn apply_catalog_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Dialog {
            body: DialogBody::CatalogFilter { form },
            ..
        }) = &self.workspace.dialog
        else {
            return;
        };
        self.workspace.catalog.query = form
            .value("search", cx)
            .unwrap_or_default()
            .trim()
            .to_owned();
        self.workspace.catalog.offset = 0;
        self.close_dialog(window, cx);
    }

    pub(super) fn render_catalog(&self, kind: CatalogKind, cx: &Context<Self>) -> Div {
        use ButtonKind::Secondary;
        let catalog = &self.workspace.catalog;
        let Load::Ready(snapshot) = &catalog.records else {
            return load_message(&catalog.records, "Loading records", "Records unavailable");
        };
        let query = catalog.query.to_lowercase();
        let rows: Vec<_> = snapshot
            .records
            .iter()
            .filter(|record| query.is_empty() || catalog_view::matches_query(kind, record, &query))
            .collect();
        let last_page = rows.len().saturating_sub(1) / PAGE_SIZE * PAGE_SIZE;
        let offset = catalog.offset.min(last_page);
        let visible: Vec<_> = rows
            .iter()
            .skip(offset)
            .take(PAGE_SIZE)
            .map(|row| (**row).clone())
            .collect();

        let controls = div()
            .flex()
            .items_center()
            .flex_wrap()
            .gap_2()
            .child(
                page_button("catalog-filter", "Search records", Secondary).on_click(
                    cx.listener(|this, _, window, cx| this.open_catalog_filter(window, cx)),
                ),
            )
            .when(!query.is_empty(), |row| {
                row.child(div().text_sm().child(catalog.query.clone()))
                    .child(
                        page_button("catalog-clear", "Clear search", Secondary).on_click(
                            cx.listener(|this, _, _, cx| {
                                this.workspace.catalog.query.clear();
                                this.workspace.catalog.offset = 0;
                                cx.notify();
                            }),
                        ),
                    )
            });

        let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::CatalogRecord {
                kind: selected_kind,
                id,
                ..
            }) if *selected_kind == kind => Some(*id),
            _ => None,
        };
        let host = cx.entity().downgrade();
        let page =
            catalog_view::catalog_table(kind, &visible, selected, move |id, _, window, cx| {
                let _ = host.update(cx, |this, cx| {
                    this.show_catalog_record(kind, id, window, cx)
                });
            });
        let result = if rows.is_empty() {
            "0 records".into()
        } else {
            format!(
                "{}–{} of {} records",
                offset + 1,
                offset + visible.len(),
                rows.len()
            )
        };
        let pagination =
            div()
                .flex()
                .items_center()
                .flex_wrap()
                .gap_3()
                .child(div().text_sm().text_color(rgb(0x526071)).child(result))
                .when(offset > 0, |row| {
                    row.child(page_button("catalog-prev", "Previous", Secondary).on_click(
                        cx.listener(move |this, _, _, cx| {
                            this.workspace.catalog.offset = offset.saturating_sub(PAGE_SIZE);
                            cx.notify();
                        }),
                    ))
                })
                .when(offset + PAGE_SIZE < rows.len(), |row| {
                    row.child(
                        page_button("catalog-next", "Next", Secondary).on_click(cx.listener(
                            move |this, _, _, cx| {
                                this.workspace.catalog.offset = offset + PAGE_SIZE;
                                cx.notify();
                            },
                        )),
                    )
                });
        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(controls)
            .when(snapshot.scope_withheld, |body| {
                body.child(
                    div()
                        .text_sm()
                        .text_color(rgb(0x526071))
                        .child("Some records could not be scoped to this company."),
                )
            })
            .child(page)
            .child(pagination)
    }

    pub(super) fn catalog_dialog(
        &self,
        kind: CatalogKind,
        data: &Load<CatalogDetail>,
    ) -> ModalViewBuilder {
        let body = match data {
            Load::Ready(detail) => catalog_view::catalog_detail(kind, detail),
            state => load_message(state, "Loading record", "Record unavailable"),
        };
        ModalViewBuilder::new("Record details").body(body)
    }

    pub(super) fn catalog_filter_dialog(
        &self,
        dialog: &Dialog,
        form: &Form,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.splice(..0, form.focus_handles(cx));
        let host = cx.entity().downgrade();
        ModalViewBuilder::new("Search records")
            .body(form.render(cx, None))
            .footer(modal_button(
                "apply-catalog-filter",
                "Search",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.apply_catalog_filter(window, cx));
                },
            ))
    }
}

async fn catalog_order_checkpoint(
    kind: CatalogKind,
    service: &SessionService,
    session: &SessionSnapshot,
) -> Option<PendingPurchaseOrder> {
    if kind == CatalogKind::PurchaseOrders {
        Some(purchase_orders::load_pending_order(service, session).await)
    } else {
        None
    }
}
