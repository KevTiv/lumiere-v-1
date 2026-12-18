use lumiere_desktop_client::accounting_documents::{
    AccountingDocument, AccountingDocumentDetail, AccountingDocumentKind,
};

use super::{
    accounting_documents_view::{
        accounting_document_detail, accounting_documents_table, matches_document_query,
    },
    *,
};

const DOCUMENTS_PAGE_SIZE: usize = 25;

#[derive(Default)]
pub(super) struct AccountingDocumentsWorkspace {
    records: Load<Vec<AccountingDocument>>,
    offset: usize,
    query: String,
}

pub(crate) enum AccountingDocumentsEvent {
    List {
        kind: AccountingDocumentKind,
        result: Result<Vec<AccountingDocument>, ClientError>,
    },
    Detail {
        kind: AccountingDocumentKind,
        id: u64,
        result: Result<AccountingDocumentDetail, ClientError>,
    },
    LinkedRecord {
        id: u64,
        result: Result<AccountingDocumentDetail, ClientError>,
    },
}

impl DesktopWindow {
    pub(super) fn load_accounting_documents(
        &mut self,
        kind: AccountingDocumentKind,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.workspace.accounting_documents.records = Load::Loading;
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .read_accounting_documents(kind)
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::AccountingDocuments(AccountingDocumentsEvent::List {
                    kind,
                    result,
                }),
                send,
            )
            .await;
        });
    }

    pub(super) fn apply_accounting_documents(&mut self, event: AccountingDocumentsEvent) {
        match event {
            AccountingDocumentsEvent::List { kind, result }
                if self.workspace.page == Page::AccountingDocument(kind) =>
            {
                self.workspace.accounting_documents.records = Load::from_result(result);
            }
            AccountingDocumentsEvent::Detail { kind, id, result } => {
                if let Some(Dialog {
                    body:
                        DialogBody::AccountingDocument {
                            kind: current_kind,
                            id: current_id,
                            data,
                        },
                    ..
                }) = &mut self.workspace.dialog
                    && *current_kind == kind
                    && *current_id == id
                    && self.workspace.page == Page::AccountingDocument(kind)
                {
                    *data = Load::from_result(result);
                }
            }
            AccountingDocumentsEvent::LinkedRecord { id, result } => {
                let Some(dialog) = &mut self.workspace.dialog else {
                    return;
                };
                let DialogBody::LinkedAccountingDocument {
                    id: current_id,
                    data,
                } = &mut dialog.body
                else {
                    return;
                };
                if *current_id != id {
                    return;
                }
                match result {
                    Ok(detail) => {
                        let kind = detail.document.kind;
                        self.workspace.live_task = None;
                        self.workspace.live_status = None;
                        self.workspace.notice = None;
                        self.workspace.page = Page::AccountingDocument(kind);
                        self.workspace.accounting_documents = AccountingDocumentsWorkspace {
                            records: Load::Loading,
                            ..AccountingDocumentsWorkspace::default()
                        };
                        dialog.body = DialogBody::AccountingDocument {
                            kind,
                            id,
                            data: Load::Ready(detail),
                        };
                    }
                    Err(error) => {
                        *data = Load::Failed(error.to_string());
                    }
                }
            }
            _ => {}
        }
    }

    pub(super) fn show_linked_accounting_document(
        &mut self,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.close_dialog(window, cx);
        self.open_dialog(
            DialogBody::LinkedAccountingDocument {
                id,
                data: Load::Loading,
            },
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .read_linked_accounting_document(id)
                .await
                .map(|scoped| scoped.data);
            let kind = result.as_ref().ok().map(|detail| detail.document.kind);
            send_workspace(
                service.clone(),
                session.clone(),
                WorkspaceEvent::AccountingDocuments(AccountingDocumentsEvent::LinkedRecord {
                    id,
                    result,
                }),
                send.clone(),
            )
            .await;
            if let Some(kind) = kind {
                let result = service
                    .client
                    .read_accounting_documents(kind)
                    .await
                    .map(|scoped| scoped.data);
                send_workspace(
                    service,
                    session,
                    WorkspaceEvent::AccountingDocuments(AccountingDocumentsEvent::List {
                        kind,
                        result,
                    }),
                    send,
                )
                .await;
            }
        });
    }

    fn show_accounting_document(
        &mut self,
        kind: AccountingDocumentKind,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.page != Page::AccountingDocument(kind)
            || !matches!(&self.workspace.accounting_documents.records, Load::Ready(records) if records.iter().any(|row| row.id == id))
        {
            return;
        }

        self.open_dialog(
            DialogBody::AccountingDocument {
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
                .read_accounting_document(kind, id)
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::AccountingDocuments(AccountingDocumentsEvent::Detail {
                    kind,
                    id,
                    result,
                }),
                send,
            )
            .await;
        });
    }

    fn open_accounting_documents_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let form = FormBuilder::new()
            .field(
                FormField::text("search", "Search documents")
                    .default_value(self.workspace.accounting_documents.query.clone()),
            )
            .build(cx);
        self.open_dialog(DialogBody::AccountingDocumentsFilter { form }, window, cx);
    }

    fn apply_accounting_documents_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Dialog {
            body: DialogBody::AccountingDocumentsFilter { form },
            ..
        }) = &self.workspace.dialog
        else {
            return;
        };
        self.workspace.accounting_documents.query = form
            .value("search", cx)
            .unwrap_or_default()
            .trim()
            .to_owned();
        self.workspace.accounting_documents.offset = 0;
        self.close_dialog(window, cx);
    }

    pub(super) fn render_accounting_documents(
        &self,
        kind: AccountingDocumentKind,
        cx: &Context<Self>,
    ) -> Div {
        use ButtonKind::Secondary;
        let documents = &self.workspace.accounting_documents;
        let Load::Ready(records) = &documents.records else {
            return load_message(
                &documents.records,
                "Loading documents",
                "Documents unavailable",
            );
        };

        let rows: Vec<_> = records
            .iter()
            .filter(|record| matches_document_query(kind, record, &documents.query))
            .collect();
        let last_page = rows.len().saturating_sub(1) / DOCUMENTS_PAGE_SIZE * DOCUMENTS_PAGE_SIZE;
        let offset = documents.offset.min(last_page);
        let visible = rows.iter().skip(offset).take(DOCUMENTS_PAGE_SIZE).copied();
        let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::AccountingDocument {
                kind: selected_kind,
                id,
                ..
            }) if *selected_kind == kind => Some(*id),
            _ => None,
        };
        let host = cx.entity().downgrade();
        let table =
            accounting_documents_table(kind, visible, selected, move |id, _, window, cx| {
                let _ = host.update(cx, |this, cx| {
                    this.show_accounting_document(kind, id, window, cx);
                });
            });
        let result = if rows.is_empty() {
            "0 documents".to_owned()
        } else {
            format!(
                "{}–{} of {} documents",
                offset + 1,
                (offset + DOCUMENTS_PAGE_SIZE).min(rows.len()),
                rows.len()
            )
        };

        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .flex_wrap()
                    .gap_2()
                    .child(
                        page_button("accounting-documents-search", "Search documents", Secondary)
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.open_accounting_documents_filter(window, cx);
                            })),
                    )
                    .when(!documents.query.is_empty(), |row| {
                        row.child(div().text_sm().child(documents.query.clone()))
                            .child(
                                page_button(
                                    "accounting-documents-clear",
                                    "Clear search",
                                    Secondary,
                                )
                                .on_click(cx.listener(
                                    |this, _, _, cx| {
                                        this.workspace.accounting_documents.query.clear();
                                        this.workspace.accounting_documents.offset = 0;
                                        cx.notify();
                                    },
                                )),
                            )
                    }),
            )
            .child(table)
            .child(
                div()
                    .flex()
                    .items_center()
                    .flex_wrap()
                    .gap_3()
                    .child(div().text_sm().text_color(rgb(0x526071)).child(result))
                    .when(offset > 0, |row| {
                        row.child(
                            page_button("accounting-documents-prev", "Previous", Secondary)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.workspace.accounting_documents.offset =
                                        offset.saturating_sub(DOCUMENTS_PAGE_SIZE);
                                    cx.notify();
                                })),
                        )
                    })
                    .when(offset + DOCUMENTS_PAGE_SIZE < rows.len(), |row| {
                        row.child(
                            page_button("accounting-documents-next", "Next", Secondary).on_click(
                                cx.listener(move |this, _, _, cx| {
                                    this.workspace.accounting_documents.offset =
                                        offset + DOCUMENTS_PAGE_SIZE;
                                    cx.notify();
                                }),
                            ),
                        )
                    }),
            )
    }

    pub(super) fn accounting_document_dialog(
        &self,
        kind: AccountingDocumentKind,
        data: &Load<AccountingDocumentDetail>,
    ) -> ModalViewBuilder {
        let title = match kind {
            AccountingDocumentKind::CustomerInvoice => "Customer invoice",
            AccountingDocumentKind::VendorBill => "Vendor bill",
        };
        let body = match data {
            Load::Ready(detail) => accounting_document_detail(kind, detail),
            state => load_message(state, "Loading document", "Document unavailable"),
        };
        ModalViewBuilder::new(title).body(body)
    }

    pub(super) fn linked_accounting_document_dialog(
        &self,
        data: &Load<AccountingDocumentDetail>,
    ) -> ModalViewBuilder {
        match data {
            Load::Ready(detail) => self.accounting_document_dialog(detail.document.kind, data),
            state => ModalViewBuilder::new("Accounting document").body(load_message(
                state,
                "Loading document",
                "Document unavailable",
            )),
        }
    }

    pub(super) fn accounting_documents_filter_dialog(
        &self,
        dialog: &Dialog,
        form: &Form,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.splice(..0, form.focus_handles(cx));
        let host = cx.entity().downgrade();
        ModalViewBuilder::new("Search documents")
            .body(form.render(cx, None))
            .footer(modal_button(
                "apply-accounting-documents-search",
                "Search",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| {
                        this.apply_accounting_documents_filter(window, cx);
                    });
                },
            ))
    }
}
