use std::{
    io::Write,
    path::{Path, PathBuf},
};

use lumiere_desktop_client::{DesktopClient, Scope};
use tempfile::NamedTempFile;

use lumiere_desktop_client::documents::{
    DocumentDetail, DocumentSnapshot, DocumentSummary, DocumentVersion,
};

use super::*;
use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewRow};

mod preview;

const DOCUMENT_ROWS: usize = 25;
const MISSING: &str = "—";

#[derive(Default)]
pub(super) struct DocumentsWorkspace {
    records: Load<DocumentSnapshot>,
    search: String,
    offset: usize,
}

pub(super) struct DocumentEditor {
    id: u64,
    detail: Load<DocumentDetail>,
    selected_version: Option<u64>,
    version_focus: Vec<FocusHandle>,
    transfer: FileTransfer,
    preview: Option<preview::DocumentPreview>,
}

struct DownloadSelection<'a> {
    version: Option<u64>,
    file_name: &'a str,
    mime_type: &'a str,
    size: u64,
}

enum FileTransfer {
    Idle,
    Choosing(Uuid),
    Saving(Uuid),
    Saved(String),
    Failed(String),
}

impl FileTransfer {
    fn busy(&self) -> bool {
        matches!(self, Self::Choosing(_) | Self::Saving(_))
    }
}

pub(crate) enum DocumentsEvent {
    Snapshot(Result<DocumentSnapshot, ClientError>),
    Detail {
        id: u64,
        result: Result<DocumentDetail, ClientError>,
    },
    Downloaded {
        ticket: Uuid,
        result: Result<String, String>,
    },
    Preview {
        ticket: Uuid,
        result: Result<preview::Content, String>,
    },
}

impl DesktopWindow {
    pub(super) fn load_documents(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.workspace.documents.records = Load::Loading;
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .load_documents()
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Documents(DocumentsEvent::Snapshot(result)),
                send,
            )
            .await;
        });
        cx.notify();
    }

    pub(super) fn show_linked_document(
        &mut self,
        id: u64,
        version: Option<u64>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if !Page::Documents.visible(&session)
            || self.workspace.saving
            || id == 0
            || version == Some(0)
        {
            return;
        }
        self.close_dialog(window, cx);
        self.prepare_page(Page::Documents);
        self.workspace.documents.records = Load::Loading;
        self.open_dialog(
            DialogBody::Document(DocumentEditor::loading(id, version)),
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let (documents, detail) = tokio::join!(
                service.client.load_documents(),
                service.client.load_document(id),
            );
            if !service.client.is_current(session.scope) {
                send_workspace(
                    service,
                    session,
                    WorkspaceEvent::Documents(DocumentsEvent::Detail {
                        id,
                        result: detail.map(|scoped| scoped.data),
                    }),
                    send,
                )
                .await;
                return;
            }
            let _ = send
                .send(SessionEvent::Workspace {
                    scope: session.scope,
                    event: WorkspaceEvent::Documents(DocumentsEvent::Snapshot(
                        documents.map(|scoped| scoped.data),
                    )),
                })
                .await;
            send_workspace(
                service,
                session,
                WorkspaceEvent::Documents(DocumentsEvent::Detail {
                    id,
                    result: detail.map(|scoped| scoped.data),
                }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    fn open_document(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        if self.workspace.saving {
            return;
        }
        self.open_dialog(
            DialogBody::Document(DocumentEditor::loading(id, None)),
            window,
            cx,
        );
        self.load_document_detail(id, window, cx);
    }

    fn load_document_detail(&mut self, id: u64, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if let Some(editor) = self.document_editor() {
            editor.detail = Load::Loading;
            editor.version_focus.clear();
            editor.transfer = FileTransfer::Idle;
            editor.preview = None;
        }
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .load_document(id)
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Documents(DocumentsEvent::Detail { id, result }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    fn document_editor(&mut self) -> Option<&mut DocumentEditor> {
        match &mut self.workspace.dialog.as_mut()?.body {
            DialogBody::Document(editor) => Some(editor),
            _ => None,
        }
    }

    pub(super) fn apply_documents(
        &mut self,
        event: DocumentsEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            DocumentsEvent::Snapshot(result) => {
                self.workspace.documents.records = Load::from_result(result);
                let count = self.workspace.documents.filtered().len();
                let last = count.saturating_sub(1) / DOCUMENT_ROWS * DOCUMENT_ROWS;
                self.workspace.documents.offset = self.workspace.documents.offset.min(last);
            }
            DocumentsEvent::Detail { id, result } => {
                if let Some(dialog) = &mut self.workspace.dialog
                    && let DialogBody::Document(editor) = &mut dialog.body
                    && editor.id == id
                {
                    editor.version_focus = result
                        .as_ref()
                        .ok()
                        .and_then(|detail| detail.versions.as_ref())
                        .map_or_else(Vec::new, |versions| {
                            versions.iter().map(|_| cx.focus_handle()).collect()
                        });
                    editor.detail = Load::from_result(result);
                    dialog.state.focus_initial(window, None);
                }
            }
            DocumentsEvent::Downloaded { ticket, result } => {
                if let Some(editor) = self.document_editor()
                    && matches!(editor.transfer, FileTransfer::Saving(active) if ticket == active)
                {
                    editor.transfer = match result {
                        Ok(name) => FileTransfer::Saved(name),
                        Err(error) => FileTransfer::Failed(error),
                    };
                }
            }
            DocumentsEvent::Preview { ticket, result } => {
                self.apply_document_preview(ticket, result, cx);
            }
        }
        cx.notify();
    }

    fn choose_version(&mut self, version: u64, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(dialog) = &mut self.workspace.dialog
            && let DialogBody::Document(editor) = &mut dialog.body
            && let Load::Ready(detail) = &editor.detail
            && !editor.transfer.busy()
            && detail
                .versions
                .as_ref()
                .is_some_and(|versions| versions.iter().any(|entry| entry.id == version))
        {
            editor.selected_version = Some(version);
            editor.transfer = FileTransfer::Idle;
            dialog.state.focus_initial(window, dialog.actions.get(1));
            cx.notify();
        }
    }

    fn show_document_metadata(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(dialog) = &mut self.workspace.dialog
            && let DialogBody::Document(editor) = &mut dialog.body
            && !editor.transfer.busy()
        {
            let prior_version = editor.selected_version.take();
            editor.transfer = FileTransfer::Idle;
            let focus = match &editor.detail {
                Load::Ready(detail) => detail.versions.as_ref().and_then(|versions| {
                    let index = versions
                        .iter()
                        .position(|version| Some(version.id) == prior_version)?;
                    editor.version_focus.get(index)
                }),
                _ => None,
            };
            dialog.state.focus_initial(window, focus);
            cx.notify();
        }
    }

    fn choose_document_destination(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((_, session)) = self.workspace_session() else {
            return;
        };
        let Some(editor) = self.document_editor() else {
            return;
        };
        if editor.transfer.busy() {
            return;
        }
        let Some(selection) = editor.download_selection() else {
            return;
        };
        let name = selection.file_name.to_owned();
        let mime = selection.mime_type.to_owned();
        let size = selection.size;
        let version = selection.version;
        let ticket = Uuid::new_v4();
        editor.transfer = FileTransfer::Choosing(ticket);
        let id = editor.id;
        let directory = dirs::download_dir()
            .filter(|path| path.is_dir())
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        let picker = cx.prompt_for_new_path(&directory, Some(&name));
        cx.spawn_in(window, async move |this, cx| {
            let result = match picker.await {
                Ok(Ok(path)) => Ok(path),
                _ => Err("The save dialog is unavailable.".to_owned()),
            };
            let _ = cx.update(|window, cx| {
                let _ = this.update(cx, |this, cx| {
                    let Some((service, current)) = this.workspace_session() else {
                        return;
                    };
                    if current.scope != session.scope {
                        return;
                    }
                    let Some(editor) = this.document_editor() else {
                        return;
                    };
                    if !matches!(editor.transfer, FileTransfer::Choosing(active) if active == ticket) {
                        return;
                    }
                    let path = match result {
                        Ok(Some(path)) => path,
                        Ok(None) => {
                            editor.transfer = FileTransfer::Idle;
                            cx.notify();
                            return;
                        }
                        Err(error) => {
                            editor.transfer = FileTransfer::Failed(error);
                            cx.notify();
                            return;
                        }
                    };
                    editor.transfer = FileTransfer::Saving(ticket);
                    this.run(cx, window, |send| async move {
                        let result = match service.client.download_document(id, version).await {
                            Ok(file)
                                if file.data.file_name == name
                                    && file.data.mime_type.eq_ignore_ascii_case(&mime)
                                    && file.data.bytes.len() as u64 == size =>
                            {
                                let client = service.client.clone();
                                tokio::task::spawn_blocking(move || {
                                    save_document_file(&path, &file.data.bytes, &client, file.scope)
                                }).await.unwrap_or_else(|_| Err("The file could not be saved.".into()))
                            }
                            Ok(_) => Err("The file changed. Refresh its details before saving.".into()),
                            Err(error) => Err(error.to_string()),
                        };
                        send_workspace(
                            service, current,
                            WorkspaceEvent::Documents(DocumentsEvent::Downloaded { ticket, result }),
                            send,
                        ).await;
                    });
                    cx.notify();
                });
            });
        }).detach();
        cx.notify();
    }

    fn document_download_button(
        &self,
        dialog: &Dialog,
        editor: &DocumentEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> Option<Stateful<Div>> {
        editor.download_selection()?;
        let busy = editor.transfer.busy();
        if !busy {
            focus.push(dialog.actions[2].clone());
        }
        let host = cx.entity().downgrade();
        Some(modal_button(
            "download-document",
            if busy { "Saving…" } else { "Download" },
            &dialog.actions[2],
            ModalButtonStyle::Primary,
            busy,
            move |window, cx| {
                let _ = host.update(cx, |this, cx| this.choose_document_destination(window, cx));
            },
        ))
    }

    pub(super) fn open_documents_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let form = FormBuilder::new()
            .field(
                FormField::text("documents-search", "File name, MIME type or document ID")
                    .default_value(self.workspace.documents.search.clone()),
            )
            .build(cx);
        self.open_dialog(DialogBody::DocumentsSearch { form }, window, cx);
    }

    fn apply_documents_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Dialog {
            body: DialogBody::DocumentsSearch { form },
            ..
        }) = &self.workspace.dialog
        else {
            return;
        };
        self.workspace.documents.search = form
            .value("documents-search", cx)
            .unwrap_or_default()
            .trim()
            .to_owned();
        self.workspace.documents.offset = 0;
        self.close_dialog(window, cx);
    }

    pub(super) fn documents_search_dialog(
        &self,
        dialog: &Dialog,
        form: &Form,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.splice(..0, form.focus_handles(cx));
        let host = cx.entity().downgrade();
        ModalViewBuilder::new("Search files")
            .body(form.render(cx, None))
            .footer(modal_button(
                "apply-document-search",
                "Search",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.apply_documents_search(window, cx));
                },
            ))
    }

    pub(super) fn render_documents(&self, cx: &Context<Self>) -> Div {
        let documents = &self.workspace.documents;
        let Load::Ready(snapshot) = &documents.records else {
            return load_message(&documents.records, "Loading files…", "Files unavailable");
        };
        let filtered = documents.filtered();
        let total = filtered.len();
        let offset = documents.offset;
        let end = (offset + DOCUMENT_ROWS).min(total);
        let rows = filtered[offset..end]
            .iter()
            .map(|record| {
                ViewRow::new(
                    record.id,
                    [
                        document_name(record),
                        record.mime_type.clone().unwrap_or_else(|| MISSING.into()),
                        list_size(record.file_size),
                        number(record.version_count),
                        lock_label(record.is_locked).into(),
                    ],
                )
            })
            .collect();
        let host = cx.entity().downgrade();
        let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::Document(editor)) => Some(editor.id),
            _ => None,
        };
        let table = ViewBuilder::new(
            "documents-list",
            vec![
                Column::new("Name", ColumnKind::Text, 230.),
                Column::new("MIME type", ColumnKind::Text, 198.),
                Column::new("Size", ColumnKind::Money, 94.),
                Column::new("Versions", ColumnKind::Money, 84.),
                Column::new("Status", ColumnKind::Status, 100.),
            ],
        )
        .rows(rows)
        .selected(selected)
        .empty(if documents.search.is_empty() {
            "No files found."
        } else {
            "No files match the search."
        })
        .build(move |id, _, window, cx| {
            let _ = host.update(cx, |this, cx| this.open_document(id, window, cx));
        });

        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_2()
                    .items_center()
                    .child(
                        page_button("search-documents", "Search files", ButtonKind::Secondary)
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.open_documents_search(window, cx)
                            })),
                    )
                    .when(!documents.search.is_empty(), |toolbar| {
                        toolbar
                            .child(
                                div()
                                    .text_sm()
                                    .child(format!("Search: {}", documents.search)),
                            )
                            .child(
                                page_button(
                                    "clear-documents-search",
                                    "Clear search",
                                    ButtonKind::Secondary,
                                )
                                .on_click(cx.listener(
                                    |this, _, _, cx| {
                                        this.workspace.documents.search.clear();
                                        this.workspace.documents.offset = 0;
                                        cx.notify();
                                    },
                                )),
                            )
                    }),
            )
            .when(snapshot.scope_withheld, |page| {
                page.child(
                    div()
                        .text_sm()
                        .text_color(rgb(0x526071))
                        .child("Some files are unavailable in the current company scope."),
                )
            })
            .child(table)
            .when(total > 0, |page| {
                page.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_2()
                        .items_center()
                        .child(
                            div()
                                .text_sm()
                                .text_color(rgb(0x526071))
                                .child(format!("{}–{end} of {total} files", offset + 1)),
                        )
                        .when(offset > 0, |pager| {
                            pager.child(
                                page_button(
                                    "previous-documents",
                                    "Previous",
                                    ButtonKind::Secondary,
                                )
                                .on_click(cx.listener(
                                    |this, _, _, cx| {
                                        this.workspace.documents.offset = this
                                            .workspace
                                            .documents
                                            .offset
                                            .saturating_sub(DOCUMENT_ROWS);
                                        cx.notify();
                                    },
                                )),
                            )
                        })
                        .when(end < total, |pager| {
                            pager.child(
                                page_button("next-documents", "Next", ButtonKind::Secondary)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.workspace.documents.offset = end;
                                        cx.notify();
                                    })),
                            )
                        }),
                )
            })
    }

    pub(super) fn document_dialog(
        &self,
        dialog: &Dialog,
        editor: &DocumentEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.clear();
        if let Some(preview) = &editor.preview {
            return self.document_preview_dialog(dialog, preview, focus, cx);
        }
        let host = cx.entity().downgrade();
        let Load::Ready(detail) = &editor.detail else {
            let mut modal = ModalViewBuilder::new("File details").body(load_message(
                &editor.detail,
                "Loading file…",
                "File unavailable",
            ));
            if matches!(editor.detail, Load::Failed(_)) {
                let id = editor.id;
                focus.push(dialog.actions[0].clone());
                modal = modal.footer(modal_button(
                    "retry-document",
                    "Retry",
                    &dialog.actions[0],
                    ModalButtonStyle::Secondary,
                    false,
                    move |window, cx| {
                        let _ =
                            host.update(cx, |this, cx| this.load_document_detail(id, window, cx));
                    },
                ));
            }
            return modal;
        };
        if let Some(version) = editor.selected_version {
            let matching = detail
                .versions
                .as_ref()
                .and_then(|versions| versions.iter().find(|entry| entry.id == version));
            let (title, body) = matching.map_or_else(
                || {
                    (
                        format!("Version #{version}"),
                        ViewBuilder::message(
                            "Version unavailable",
                            "The requested version is unavailable in the current scope.",
                        ),
                    )
                },
                |entry| {
                    (
                        version_title(entry),
                        version_detail(detail.document.id, entry),
                    )
                },
            );
            let busy = editor.transfer.busy();
            if !busy {
                focus.push(dialog.actions[1].clone());
            }
            let footer = div()
                .flex()
                .flex_wrap()
                .gap_2()
                .child(modal_button(
                    "back-to-document",
                    "File details",
                    &dialog.actions[1],
                    ModalButtonStyle::Secondary,
                    busy,
                    move |window, cx| {
                        let _ = host.update(cx, |this, cx| this.show_document_metadata(window, cx));
                    },
                ))
                .children(self.document_preview_button(dialog, editor, focus, cx))
                .children(self.document_download_button(dialog, editor, focus, cx));
            return ModalViewBuilder::new(title)
                .description(document_name(&detail.document))
                .body(
                    div()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(body)
                        .children(transfer_notice(&editor.transfer)),
                )
                .footer(footer);
        }
        let mut body = div()
            .flex()
            .flex_col()
            .gap_3()
            .children(transfer_notice(&editor.transfer))
            .child(document_metadata(&detail.document));
        body = body.child(
            div()
                .text_base()
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .child("Version history"),
        );
        match &detail.versions {
            Some(versions) if !versions.is_empty() => {
                body = body.child(
                    div().flex().flex_col().gap_2().children(
                        versions
                            .iter()
                            .zip(&editor.version_focus)
                            .map(|(entry, handle)| {
                                let id = entry.id;
                                let host = host.clone();
                                let busy = editor.transfer.busy();
                                if !busy {
                                    focus.push(handle.clone());
                                }
                                modal_button(
                                    ("document-version", id),
                                    version_title(entry),
                                    handle,
                                    ModalButtonStyle::Secondary,
                                    busy,
                                    move |window, cx| {
                                        let _ = host.update(cx, |this, cx| {
                                            this.choose_version(id, window, cx)
                                        });
                                    },
                                )
                            }),
                    ),
                );
            }
            Some(_) => body = body.child(div().text_sm().child("No versions found.")),
            None => {
                body = body.child(
                    div()
                        .text_sm()
                        .child("Version history is unavailable in the current scope."),
                )
            }
        }

        let modal = ModalViewBuilder::new(document_name(&detail.document)).body(body);
        let preview = self.document_preview_button(dialog, editor, focus, cx);
        let download = self.document_download_button(dialog, editor, focus, cx);
        if preview.is_some() || download.is_some() {
            modal.footer(div().flex().gap_2().children(preview).children(download))
        } else {
            modal
        }
    }
}

impl DocumentEditor {
    fn loading(id: u64, selected_version: Option<u64>) -> Self {
        Self {
            id,
            detail: Load::Loading,
            selected_version,
            version_focus: Vec::new(),
            transfer: FileTransfer::Idle,
            preview: None,
        }
    }

    fn download_selection(&self) -> Option<DownloadSelection<'_>> {
        let Load::Ready(detail) = &self.detail else {
            return None;
        };
        match self.selected_version {
            Some(id) => {
                let version = detail
                    .versions
                    .as_ref()?
                    .iter()
                    .find(|version| version.id == id && version.file_available)?;
                Some(DownloadSelection {
                    version: Some(id),
                    file_name: version.file_name.as_deref()?,
                    mime_type: version.mime_type.as_deref()?,
                    size: version.file_size?,
                })
            }
            None if detail.current_file_available => Some(DownloadSelection {
                version: detail.versions.as_ref().and_then(|versions| {
                    versions
                        .iter()
                        .find(|version| version.is_current == Some(true) && version.file_available)
                        .map(|version| version.id)
                }),
                file_name: detail.document.file_name.as_deref()?,
                mime_type: detail.document.mime_type.as_deref()?,
                size: detail.document.file_size?,
            }),
            None => None,
        }
    }
}

impl DocumentsWorkspace {
    fn filtered(&self) -> Vec<&DocumentSummary> {
        let Load::Ready(snapshot) = &self.records else {
            return Vec::new();
        };
        let search = self.search.to_lowercase();
        snapshot
            .documents
            .iter()
            .filter(|document| matches_document(document, &search))
            .collect()
    }
}

fn transfer_notice(transfer: &FileTransfer) -> Option<Div> {
    match transfer {
        FileTransfer::Saved(name) => Some(div().text_sm().child(format!("Saved {name}."))),
        FileTransfer::Failed(error) => Some(
            div()
                .text_sm()
                .text_color(rgb(0x9d302e))
                .child(error.clone()),
        ),
        _ => None,
    }
}

fn save_document_file(
    path: &Path,
    bytes: &[u8],
    client: &DesktopClient,
    scope: Scope,
) -> Result<String, String> {
    let checked_scope = || {
        if client.is_current(scope) {
            Ok(())
        } else {
            Err("The company or session changed. Choose the file again.".to_owned())
        }
    };
    checked_scope()?;
    let parent = path.parent().ok_or("Choose a destination for this file.")?;
    let name = path.file_name().ok_or("Choose a file name.")?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|_| "The file could not be saved in the selected folder.")?;
    temporary
        .write_all(bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| "The file could not be written.")?;
    checked_scope()?;
    temporary.persist_noclobber(path).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            "A file with that name already exists. Choose a new name."
        } else {
            "The file could not be saved in the selected folder."
        }
    })?;
    Ok(name.to_string_lossy().into_owned())
}

fn matches_document(document: &DocumentSummary, search: &str) -> bool {
    search.is_empty()
        || document.id.to_string() == search
        || [&document.name, &document.file_name, &document.mime_type]
            .into_iter()
            .flatten()
            .any(|value| value.to_lowercase().contains(search))
}

fn document_name(document: &DocumentSummary) -> String {
    document
        .name
        .clone()
        .or_else(|| document.file_name.clone())
        .unwrap_or_else(|| format!("Document #{}", document.id))
}

fn document_metadata(document: &DocumentSummary) -> Div {
    DetailBuilder::new()
        .field("Document ID", document.id.to_string())
        .field("File name", text(&document.file_name))
        .field("MIME type", text(&document.mime_type))
        .field("File size", exact_size(document.file_size))
        .field("Status", lock_label(document.is_locked))
        .field("Versions", number(document.version_count))
        .field("Fiscal kind", text(&document.fiscal_kind))
        .field("Residency region", text(&document.residency_region))
        .field("Retention days", number(document.retention_days))
        .build()
}

fn version_title(version: &DocumentVersion) -> String {
    let title = version.version_number.map_or_else(
        || format!("Version #{}", version.id),
        |number| format!("Version {number}"),
    );
    if version.is_current == Some(true) {
        format!("{title} · Current")
    } else {
        title
    }
}

fn version_detail(document_id: u64, version: &DocumentVersion) -> Div {
    DetailBuilder::new()
        .field("Document ID", document_id.to_string())
        .field("Version ID", version.id.to_string())
        .field("File name", text(&version.file_name))
        .field("MIME type", text(&version.mime_type))
        .field("File size", exact_size(version.file_size))
        .build()
}

fn text(field: &Option<String>) -> String {
    field.clone().unwrap_or_else(|| MISSING.into())
}

fn number(value: Option<u64>) -> String {
    value.map_or_else(|| MISSING.into(), |value| value.to_string())
}

fn exact_size(size: Option<u64>) -> String {
    size.map_or_else(|| MISSING.into(), |bytes| format!("{bytes} bytes"))
}

fn list_size(size: Option<u64>) -> String {
    let Some(bytes) = size else {
        return MISSING.into();
    };
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024. * 1024.))
    } else if bytes >= 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.)
    } else {
        format!("{bytes} B")
    }
}

fn lock_label(locked: Option<bool>) -> &'static str {
    match locked {
        Some(true) => "Locked",
        Some(false) => "Unlocked",
        None => MISSING,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn document() -> DocumentSummary {
        DocumentSummary {
            id: 9_007_199_254_740_993,
            company_id: Some(11),
            name: Some("Receipt".into()),
            file_name: Some("current.txt".into()),
            mime_type: Some("text/plain".into()),
            file_size: Some(42),
            version_count: Some(2),
            is_locked: None,
            fiscal_kind: None,
            residency_region: None,
            retention_days: None,
        }
    }

    #[test]
    fn download_remains_bound_to_the_selected_version() {
        let version = DocumentVersion {
            id: 9_007_199_254_740_994,
            version_number: Some(2),
            file_name: Some("current.txt".into()),
            mime_type: Some("text/plain".into()),
            file_size: Some(42),
            is_current: Some(true),
            file_available: true,
        };
        let mut editor = DocumentEditor::loading(document().id, None);
        editor.detail = Load::Ready(DocumentDetail {
            document: document(),
            current_file_available: true,
            versions: Some(vec![
                version.clone(),
                DocumentVersion {
                    id: version.id + 1,
                    version_number: Some(1),
                    file_name: Some("older.txt".into()),
                    file_size: Some(26),
                    is_current: Some(false),
                    ..version.clone()
                },
            ]),
        });

        let current = editor
            .download_selection()
            .expect("authorized current file");
        assert_eq!(current.version, Some(version.id));
        assert_eq!(current.size, 42);

        editor.selected_version = Some(version.id + 1);
        let older = editor.download_selection().expect("authorized old version");
        assert_eq!(older.version, Some(version.id + 1));
        assert_eq!(older.file_name, "older.txt");
        assert_eq!(older.mime_type, "text/plain");
        assert_eq!(older.size, 26);

        editor.selected_version = Some(version.id + 2);
        assert!(editor.download_selection().is_none());
    }

    #[test]
    fn search_uses_visible_metadata_and_preserves_exact_id() {
        let mut sample = document();
        assert!(matches_document(&sample, "9007199254740993"));
        assert!(!matches_document(&sample, "9007199254740992"));
        assert!(matches_document(&sample, "receipt"));
        sample.mime_type = None;
        assert!(!matches_document(&sample, "text/plain"));
    }
}
