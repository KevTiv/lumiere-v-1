use lumiere_desktop_client::imports::{
    ImportAssessment, ImportAssessmentPage, ImportJob, ImportJobErrorPage,
};

use super::{
    imports_view::{
        assessment_detail, assessment_history_table, import_error_rows, import_history_table,
        import_job_summary, matches_import_query,
    },
    *,
};

const HISTORY_LIMIT: u32 = 100;
const HISTORY_PAGE_SIZE: usize = 25;
const ERROR_PAGE_SIZE: u32 = 20;

#[derive(Default)]
pub(super) struct ImportsWorkspace {
    jobs: Load<Vec<ImportJob>>,
    query: String,
    offset: usize,
    section: ImportSection,
    assessments: Load<ImportAssessmentPage>,
    assessment_cursor: Option<String>,
    previous_assessment_cursors: Vec<Option<String>>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum ImportSection {
    #[default]
    Jobs,
    Assessments,
}

pub(super) struct ImportJobDialog {
    id: u64,
    job: Load<ImportJob>,
    errors: Load<ImportJobErrorPage>,
    before: Option<u64>,
    previous_pages: Vec<Option<u64>>,
}

impl ImportJobDialog {
    fn new(id: u64) -> Self {
        Self {
            id,
            job: Load::Loading,
            errors: Load::Loading,
            before: None,
            previous_pages: Vec::new(),
        }
    }
}

pub(super) struct ImportAssessmentDialog {
    request_id: String,
    data: Load<ImportAssessment>,
}

pub(crate) enum ImportsEvent {
    History(Result<Vec<ImportJob>, ClientError>),
    Job {
        id: u64,
        result: Result<ImportJob, ClientError>,
    },
    Errors {
        id: u64,
        before: Option<u64>,
        result: Result<ImportJobErrorPage, ClientError>,
    },
    Assessments {
        cursor: Option<String>,
        result: Result<ImportAssessmentPage, ClientError>,
    },
    Assessment {
        request_id: String,
        result: Result<ImportAssessment, ClientError>,
    },
}

#[derive(Clone, Copy)]
enum ErrorPageAction {
    Previous,
    Next,
    Retry,
}

impl DesktopWindow {
    pub(super) fn load_imports(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if !can_read_import_jobs(&session) {
            self.workspace.imports.section = ImportSection::Assessments;
        }
        match self.workspace.imports.section {
            ImportSection::Jobs => {
                self.workspace.imports.jobs = Load::Loading;
                self.run(cx, window, |send| load_history(service, session, send));
            }
            ImportSection::Assessments => {
                self.workspace.imports.assessment_cursor = None;
                self.workspace.imports.previous_assessment_cursors.clear();
                self.load_assessment_page(service, session, window, cx);
            }
        }
    }

    fn load_assessment_page(
        &mut self,
        service: SessionService,
        session: SessionSnapshot,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        self.workspace.imports.assessments = Load::Loading;
        let cursor = self.workspace.imports.assessment_cursor.clone();
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .read_import_assessments(cursor.as_deref())
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Imports(ImportsEvent::Assessments { cursor, result }),
                send,
            )
            .await;
        });
    }

    pub(super) fn apply_imports(&mut self, event: ImportsEvent) {
        if self.workspace.page != Page::Imports {
            return;
        }
        match (event, &mut self.workspace.dialog) {
            (ImportsEvent::History(result), _) => {
                self.workspace.imports.jobs = Load::from_result(result);
            }
            (ImportsEvent::Assessments { cursor, result }, _)
                if cursor == self.workspace.imports.assessment_cursor =>
            {
                self.workspace.imports.assessments = Load::from_result(result);
            }
            (
                ImportsEvent::Job { id, result },
                Some(Dialog {
                    body: DialogBody::ImportJob(job),
                    ..
                }),
            ) if job.id == id => job.job = Load::from_result(result),
            (
                ImportsEvent::Errors { id, before, result },
                Some(Dialog {
                    body: DialogBody::ImportJob(job),
                    ..
                }),
            ) if job.id == id && job.before == before => {
                job.errors = Load::from_result(result);
            }
            (
                ImportsEvent::Assessment { request_id, result },
                Some(Dialog {
                    body: DialogBody::ImportAssessment(assessment),
                    ..
                }),
            ) if assessment.request_id == request_id => assessment.data = Load::from_result(result),
            _ => {}
        }
    }

    pub(super) fn show_linked_import_job(
        &mut self,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.close_dialog(window, cx);
        self.prepare_page(Page::Imports);
        self.workspace.imports.jobs = Load::Loading;
        self.open_dialog(DialogBody::ImportJob(ImportJobDialog::new(id)), window, cx);
        self.run(cx, window, |send| {
            load_job(service, session, id, true, send)
        });
    }

    fn show_import_job(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.page != Page::Imports
            || !matches!(&self.workspace.imports.jobs, Load::Ready(jobs) if jobs.iter().any(|job| job.id == id))
        {
            return;
        }
        self.open_dialog(DialogBody::ImportJob(ImportJobDialog::new(id)), window, cx);
        self.run(cx, window, |send| {
            load_job(service, session, id, false, send)
        });
    }

    fn open_imports_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let form = FormBuilder::new()
            .field(
                FormField::text("search", "Search by job, file, table or status")
                    .default_value(self.workspace.imports.query.clone()),
            )
            .build(cx);
        self.open_dialog(DialogBody::ImportsSearch { form }, window, cx);
    }

    fn apply_imports_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Dialog {
            body: DialogBody::ImportsSearch { form },
            ..
        }) = &self.workspace.dialog
        else {
            return;
        };
        self.workspace.imports.query = form
            .value("search", cx)
            .unwrap_or_default()
            .trim()
            .to_owned();
        self.workspace.imports.offset = 0;
        self.close_dialog(window, cx);
    }

    pub(super) fn render_imports(&self, cx: &Context<Self>) -> Div {
        if !matches!(&self.screen, Screen::Workspace(session) if can_read_import_jobs(session)) {
            return self.render_assessments(cx);
        }
        let current = self.workspace.imports.section;
        let tabs = [
            (ImportSection::Jobs, "import-jobs-tab", "Import jobs"),
            (
                ImportSection::Assessments,
                "import-assessments-tab",
                "Saved assessments",
            ),
        ];
        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_2()
                    .children(tabs.map(|(section, id, label)| {
                        nav_item(id, label, current == section).on_click(cx.listener(
                            move |this, _, window, cx| {
                                this.select_import_section(section, window, cx);
                            },
                        ))
                    })),
            )
            .child(match current {
                ImportSection::Jobs => self.render_import_jobs(cx),
                ImportSection::Assessments => self.render_assessments(cx),
            })
    }

    fn select_import_section(
        &mut self,
        section: ImportSection,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let imports = &mut self.workspace.imports;
        if imports.section == section {
            return;
        }
        imports.section = section;
        let pending = match section {
            ImportSection::Jobs => matches!(imports.jobs, Load::Idle | Load::Loading),
            ImportSection::Assessments => matches!(imports.assessments, Load::Idle | Load::Loading),
        };
        if pending {
            self.load_imports(window, cx);
        }
        cx.notify();
    }

    fn render_import_jobs(&self, cx: &Context<Self>) -> Div {
        let imports = &self.workspace.imports;
        let Load::Ready(jobs) = &imports.jobs else {
            return load_message(
                &imports.jobs,
                "Loading import history",
                "Import history unavailable",
            );
        };
        let query = imports.query.to_lowercase();
        let visible: Vec<_> = jobs
            .iter()
            .filter(|job| matches_import_query(job, &query))
            .collect();
        let last = visible.len().saturating_sub(1) / HISTORY_PAGE_SIZE * HISTORY_PAGE_SIZE;
        let offset = imports.offset.min(last);
        let end = (offset + HISTORY_PAGE_SIZE).min(visible.len());
        let active = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::ImportJob(job)) => Some(job.id),
            _ => None,
        };
        let host = cx.entity().downgrade();
        let empty = if query.is_empty() {
            "No recent import jobs"
        } else {
            "No import jobs match your search"
        };
        let table = import_history_table(
            visible[offset..end].iter().copied(),
            active,
            empty,
            move |id, _, window, cx| {
                let _ = host.update(cx, |this, cx| this.show_import_job(id, window, cx));
            },
        );

        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_2()
                    .child(
                        page_button(
                            "import-history-search",
                            "Search imports",
                            ButtonKind::Secondary,
                        )
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.open_imports_search(window, cx);
                        })),
                    )
                    .when(!query.is_empty(), |row| {
                        row.child(div().text_sm().child(imports.query.clone()))
                            .child(
                                page_button(
                                    "import-search-clear",
                                    "Clear search",
                                    ButtonKind::Secondary,
                                )
                                .on_click(cx.listener(
                                    |this, _, _, cx| {
                                        this.workspace.imports.query.clear();
                                        this.workspace.imports.offset = 0;
                                        cx.notify();
                                    },
                                )),
                            )
                    }),
            )
            .child(table)
            .when(!visible.is_empty(), |content| {
                content.child(
                    div()
                        .flex()
                        .items_center()
                        .flex_wrap()
                        .gap_3()
                        .child(div().text_sm().text_color(rgb(0x526071)).child(format!(
                            "{}–{end} of {} recent jobs",
                            offset + 1,
                            visible.len()
                        )))
                        .when(offset > 0, |row| {
                            row.child(
                                page_button("imports-prev", "Previous", ButtonKind::Secondary)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.workspace.imports.offset =
                                            offset.saturating_sub(HISTORY_PAGE_SIZE);
                                        cx.notify();
                                    })),
                            )
                        })
                        .when(end < visible.len(), |row| {
                            row.child(
                                page_button("imports-next", "Next", ButtonKind::Secondary)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.workspace.imports.offset = end;
                                        cx.notify();
                                    })),
                            )
                        }),
                )
            })
    }

    fn render_assessments(&self, cx: &Context<Self>) -> Div {
        let imports = &self.workspace.imports;
        let body = match &imports.assessments {
            Load::Ready(page) => {
                let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
                    Some(DialogBody::ImportAssessment(assessment)) => {
                        Some(assessment.request_id.as_str())
                    }
                    _ => None,
                };
                let host = cx.entity().downgrade();
                assessment_history_table(
                    &page.assessments,
                    selected,
                    move |request_id, _, window, cx| {
                        let _ = host.update(cx, |this, cx| {
                            this.show_import_assessment(request_id, window, cx)
                        });
                    },
                )
            }
            state => load_message(
                state,
                "Loading saved assessments",
                "Saved assessments unavailable",
            ),
        };
        let can_go_back = !imports.previous_assessment_cursors.is_empty()
            && !matches!(imports.assessments, Load::Loading);
        let can_go_next =
            matches!(&imports.assessments, Load::Ready(page) if page.next_cursor.is_some());
        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(body)
            .when(can_go_back || can_go_next, |content| {
                content.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_2()
                        .when(can_go_back, |row| {
                            row.child(
                                page_button("assessments-prev", "Previous", ButtonKind::Secondary)
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.page_import_assessments(false, window, cx)
                                    })),
                            )
                        })
                        .when(can_go_next, |row| {
                            row.child(
                                page_button("assessments-next", "Next", ButtonKind::Secondary)
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.page_import_assessments(true, window, cx)
                                    })),
                            )
                        }),
                )
            })
    }

    fn page_import_assessments(&mut self, next: bool, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let imports = &mut self.workspace.imports;
        imports.assessment_cursor = if next {
            let Load::Ready(page) = &imports.assessments else {
                return;
            };
            let Some(cursor) = page.next_cursor.clone() else {
                return;
            };
            imports
                .previous_assessment_cursors
                .push(imports.assessment_cursor.take());
            Some(cursor)
        } else {
            let Some(cursor) = imports.previous_assessment_cursors.pop() else {
                return;
            };
            cursor
        };
        self.load_assessment_page(service, session, window, cx);
        cx.notify();
    }

    fn show_import_assessment(
        &mut self,
        request_id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if self.workspace.page != Page::Imports
            || self.workspace.imports.section != ImportSection::Assessments
            || !matches!(&self.workspace.imports.assessments, Load::Ready(page) if page.assessments.iter().any(|assessment| assessment.request_id == request_id))
        {
            return;
        }
        let request_id = request_id.to_owned();
        self.open_dialog(
            DialogBody::ImportAssessment(ImportAssessmentDialog {
                request_id: request_id.clone(),
                data: Load::Loading,
            }),
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .read_import_assessment(&request_id)
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Imports(ImportsEvent::Assessment { request_id, result }),
                send,
            )
            .await;
        });
    }

    pub(super) fn import_assessment_dialog(
        &self,
        assessment: &ImportAssessmentDialog,
    ) -> ModalViewBuilder {
        let body = match &assessment.data {
            Load::Ready(assessment) => assessment_detail(assessment),
            state => load_message(
                state,
                "Loading saved assessment",
                "Saved assessment unavailable",
            ),
        };
        ModalViewBuilder::new("Saved assessment").body(body)
    }

    pub(super) fn imports_search_dialog(
        &self,
        dialog: &Dialog,
        form: &Form,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.splice(..0, form.focus_handles(cx));
        let host = cx.entity().downgrade();
        ModalViewBuilder::new("Search imports")
            .body(form.render(cx, None))
            .footer(modal_button(
                "apply-imports-search",
                "Search",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.apply_imports_search(window, cx));
                },
            ))
    }

    pub(super) fn import_job_dialog(
        &self,
        dialog: &Dialog,
        job: &ImportJobDialog,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.clear();
        let modal = ModalViewBuilder::new("Import job status");
        let Load::Ready(summary) = &job.job else {
            return modal.body(load_message(
                &job.job,
                "Loading import job",
                "Import job unavailable",
            ));
        };
        let errors = match &job.errors {
            Load::Ready(page) if !page.errors.is_empty() => import_error_rows(page),
            Load::Ready(_) => ViewBuilder::message("No row errors returned", ""),
            state => load_message(state, "Loading row errors", "Row errors unavailable"),
        };
        let body = div()
            .flex()
            .flex_col()
            .gap_3()
            .child(import_job_summary(summary))
            .child(
                div()
                    .text_sm()
                    .font_weight(gpui::FontWeight::SEMIBOLD)
                    .child("Row errors"),
            )
            .child(errors);
        let retry = matches!(job.errors, Load::Failed(_));
        let can_go_back = !job.previous_pages.is_empty() && !matches!(job.errors, Load::Loading);
        let can_go_next = matches!(&job.errors, Load::Ready(page) if page.next_cursor.is_some());
        if !can_go_back && !can_go_next && !retry {
            return modal.body(body);
        }

        let cell = |index: usize, id: &'static str, label: &'static str, action| {
            let host = cx.entity().downgrade();
            modal_button(
                id,
                label,
                &dialog.actions[index],
                ModalButtonStyle::Secondary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| {
                        this.load_other_error_page(action, window, cx)
                    });
                },
            )
        };
        if can_go_back {
            focus.push(dialog.actions[0].clone());
        }
        if can_go_next || retry {
            focus.push(dialog.actions[1].clone());
        }
        modal.body(body).footer(
            div()
                .flex()
                .flex_wrap()
                .gap_2()
                .when(can_go_back, |row| {
                    row.child(cell(
                        0,
                        "import-errors-prev",
                        "Previous errors",
                        ErrorPageAction::Previous,
                    ))
                })
                .when(can_go_next, |row| {
                    row.child(cell(
                        1,
                        "import-errors-next",
                        "Next errors",
                        ErrorPageAction::Next,
                    ))
                })
                .when(retry, |row| {
                    row.child(cell(
                        1,
                        "import-errors-retry",
                        "Retry row errors",
                        ErrorPageAction::Retry,
                    ))
                }),
        )
    }

    fn load_other_error_page(
        &mut self,
        action: ErrorPageAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Some(Dialog {
            body: DialogBody::ImportJob(job),
            state,
            ..
        }) = &mut self.workspace.dialog
        else {
            return;
        };
        if matches!(job.errors, Load::Loading) || !matches!(job.job, Load::Ready(_)) {
            return;
        }
        let before = match action {
            ErrorPageAction::Previous => {
                let Some(before) = job.previous_pages.pop() else {
                    return;
                };
                before
            }
            ErrorPageAction::Next => {
                let Load::Ready(page) = &job.errors else {
                    return;
                };
                let Some(before) = page.next_cursor else {
                    return;
                };
                job.previous_pages.push(job.before);
                Some(before)
            }
            ErrorPageAction::Retry => job.before,
        };
        job.before = before;
        job.errors = Load::Loading;
        let id = job.id;
        state.focus_initial(window, None);
        self.run(cx, window, |send| {
            load_errors(service, session, id, before, send)
        });
        cx.notify();
    }
}

async fn load_history(
    service: SessionService,
    session: SessionSnapshot,
    send: mpsc::Sender<SessionEvent>,
) {
    let result = service
        .client
        .read_import_jobs(HISTORY_LIMIT)
        .await
        .map(|scoped| scoped.data);
    send_workspace(
        service,
        session,
        WorkspaceEvent::Imports(ImportsEvent::History(result)),
        send,
    )
    .await;
}

async fn load_job(
    service: SessionService,
    session: SessionSnapshot,
    id: u64,
    load_list: bool,
    send: mpsc::Sender<SessionEvent>,
) {
    let read = service.client.read_import_job(id);
    let result = if load_list {
        let (_, result) = tokio::join!(
            load_history(service.clone(), session.clone(), send.clone()),
            read
        );
        result
    } else {
        read.await
    }
    .map(|scoped| scoped.data);
    let available = result.is_ok();
    send_workspace(
        service.clone(),
        session.clone(),
        WorkspaceEvent::Imports(ImportsEvent::Job { id, result }),
        send.clone(),
    )
    .await;
    if available && service.client.is_current(session.scope) {
        load_errors(service, session, id, None, send).await;
    }
}

async fn load_errors(
    service: SessionService,
    session: SessionSnapshot,
    id: u64,
    before: Option<u64>,
    send: mpsc::Sender<SessionEvent>,
) {
    let result = service
        .client
        .read_import_job_errors(id, ERROR_PAGE_SIZE, before)
        .await
        .map(|scoped| scoped.data);
    send_workspace(
        service,
        session,
        WorkspaceEvent::Imports(ImportsEvent::Errors { id, before, result }),
        send,
    )
    .await;
}
