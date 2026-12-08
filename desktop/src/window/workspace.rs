mod accounting;
mod accounting_documents;
mod accounting_documents_view;
mod approvals;
mod catalog;
mod catalog_view;
mod documents;
mod expense_reports;
mod expenses;
mod imports;
mod imports_view;
mod payments;
mod purchase_orders;
mod record_link;

use std::time::Duration;

use gpui::{
    App, ClickEvent, Context, Div, FocusHandle, Stateful, Task, Window, div, prelude::*, rgb,
};
use lumiere_desktop_client::{
    ClientError, RealtimeStatus, Scoped, SessionSnapshot,
    accounting_documents::{AccountingDocumentDetail, AccountingDocumentKind},
    catalog::{CatalogDetail, CatalogKind},
    expenses::{ExpenseCheckpoint, ExpenseError, ExpenseOptions, ExpenseRow, StandardExpenseInput},
    ledger::{JournalEntry, LedgerFilter, LedgerLine, LedgerPeriod, LedgerSnapshot},
    payments::AccountingPaymentDetail,
};
use lumiere_policy_core::{Grant, allows, allows_in_module};
use tokio::sync::mpsc;
use tokio_util::task::AbortOnDropHandle;
use uuid::Uuid;

use super::{
    DesktopWindow, Screen,
    drafts::{ExpenseDraftStore, expense_draft_store},
    expense_view, ledger_view,
};
use crate::{
    session::{SessionEvent, SessionService},
    ui::{
        form::{Form, FormBuilder, FormErrors, FormField, SelectOption},
        modal::{DismissModal, ModalButtonStyle, ModalState, ModalViewBuilder, modal_button},
        page::{ButtonKind, PageBuilder, nav_item, page_button},
        view::ViewBuilder,
    },
};

const LEDGER_ROWS: usize = 25;
const EXPENSE_ROWS: u32 = 100;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Page {
    #[default]
    Accounting,
    AccountingDocument(AccountingDocumentKind),
    Payments,
    Expenses,
    ExpenseReports,
    Approvals,
    Documents,
    Imports,
    Catalog(CatalogKind),
}

impl Page {
    fn label(self) -> &'static str {
        match self {
            Self::Accounting => "General Ledger",
            Self::AccountingDocument(AccountingDocumentKind::CustomerInvoice) => {
                "Customer invoices"
            }
            Self::AccountingDocument(AccountingDocumentKind::VendorBill) => "Vendor bills",
            Self::Payments => "Payments",
            Self::Expenses => "Expenses",
            Self::ExpenseReports => "Expense reports",
            Self::Approvals => "Approvals",
            Self::Documents => "Documents",
            Self::Imports => "Data import",
            Self::Catalog(kind) => kind.label(),
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Accounting => "accounting",
            Self::AccountingDocument(AccountingDocumentKind::CustomerInvoice) => {
                "customer-invoices"
            }
            Self::AccountingDocument(AccountingDocumentKind::VendorBill) => "vendor-bills",
            Self::Payments => "payments",
            Self::Expenses => "expenses",
            Self::ExpenseReports => "expense-reports",
            Self::Approvals => "approvals",
            Self::Documents => "documents",
            Self::Imports => "import-history",
            Self::Catalog(kind) => kind.resource(),
        }
    }

    fn navigation_group(self) -> (&'static str, &'static str) {
        match self {
            Self::Accounting | Self::AccountingDocument(_) | Self::Payments => {
                ("accounting", "Accounting")
            }
            Self::Expenses | Self::ExpenseReports => ("expenses", "Expenses"),
            _ => (self.key(), self.label()),
        }
    }

    fn visible(self, session: &SessionSnapshot) -> bool {
        let grants = grants(session);
        match self {
            Self::Accounting => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                "account_move_line",
                "read",
                Some("accounting"),
            ),
            Self::AccountingDocument(_) => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                "account_move",
                "read",
                Some("accounting"),
            ),
            Self::Payments => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                "account_payment",
                "read",
                Some("accounting"),
            ),
            Self::Expenses => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                "hr_expense",
                "read",
                Some("expenses"),
            ),
            Self::ExpenseReports => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                "hr_expense_sheet",
                "read",
                Some("expenses"),
            ),
            Self::Documents => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                "document",
                "read",
                Some("documents"),
            ),
            Self::Imports => can_read_import_jobs(session) || Self::Documents.visible(session),
            Self::Approvals => {
                let resources = ["workflow", "workflows", "module:workflows"];
                session.is_superuser
                    || (!grants.iter().any(|grant| {
                        !grant.allow
                            && resources.iter().any(|resource| {
                                lumiere_policy_core::resource_matches(grant.resource, resource)
                                    && matches!(
                                        lumiere_policy_core::action(grant.action),
                                        "read" | "*"
                                    )
                            })
                    }) && resources
                        .iter()
                        .any(|resource| has(session, &grants, resource, "read")))
            }
            Self::Catalog(kind) => allows_in_module(
                session.is_superuser,
                &session.role_permissions,
                &grants,
                kind.permission_resource(),
                "read",
                kind.module_permission()
                    .and_then(|module| module.strip_prefix("module:")),
            ),
        }
    }
}

fn pages() -> impl Iterator<Item = Page> {
    [
        Page::Accounting,
        Page::AccountingDocument(AccountingDocumentKind::CustomerInvoice),
        Page::AccountingDocument(AccountingDocumentKind::VendorBill),
        Page::Payments,
        Page::Expenses,
        Page::ExpenseReports,
        Page::Approvals,
        Page::Documents,
        Page::Imports,
    ]
    .into_iter()
    .chain(CatalogKind::ALL.iter().copied().map(Page::Catalog))
}

fn grants(session: &SessionSnapshot) -> Vec<Grant<'_>> {
    session
        .org_permissions
        .iter()
        .map(|permission| Grant {
            resource: &permission.resource,
            action: &permission.action,
            allow: permission.allow,
        })
        .collect()
}

fn has(session: &SessionSnapshot, grants: &[Grant<'_>], resource: &str, action: &str) -> bool {
    allows(
        session.is_superuser,
        &session.role_permissions,
        grants,
        resource,
        action,
    )
}

fn can_create_expense(session: &SessionSnapshot) -> bool {
    allows_in_module(
        session.is_superuser,
        &session.role_permissions,
        &grants(session),
        "hr_expense",
        "create",
        Some("expenses"),
    )
}

fn can_read_import_jobs(session: &SessionSnapshot) -> bool {
    let grants = grants(session);
    let resources = ["import_job", "import-jobs"];
    session.is_superuser
        || (!grants.iter().any(|grant| {
            !grant.allow
                && resources.iter().any(|resource| {
                    lumiere_policy_core::resource_matches(grant.resource, resource)
                        && matches!(lumiere_policy_core::action(grant.action), "read" | "*")
                })
        }) && resources
            .iter()
            .any(|resource| has(session, &grants, resource, "read")))
}

#[derive(Default)]
enum Load<T> {
    #[default]
    Idle,
    Loading,
    Ready(T),
    Failed(String),
}

impl<T> Load<T> {
    fn from_result(result: Result<T, impl ToString>) -> Self {
        match result {
            Ok(data) => Self::Ready(data),
            Err(error) => Self::Failed(error.to_string()),
        }
    }
}

struct Dialog {
    state: ModalState,
    body: DialogBody,
    actions: Vec<FocusHandle>,
}

enum DialogBody {
    Companies,
    Filter {
        form: Form,
        errors: Option<FormErrors>,
        error: Option<String>,
    },
    Journal {
        line_id: u64,
        data: Load<JournalEntry>,
    },
    Line(LedgerLine),
    Expense(ExpenseRow),
    NewExpense(ExpenseEditor),
    ExpenseReport(expense_reports::ReportEditor),
    AccountingDocument {
        kind: AccountingDocumentKind,
        id: u64,
        data: Load<AccountingDocumentDetail>,
    },
    LinkedAccountingDocument {
        id: u64,
        data: Load<AccountingDocumentDetail>,
    },
    AccountingDocumentsFilter {
        form: Form,
    },
    Document(documents::DocumentEditor),
    DocumentsSearch {
        form: Form,
    },
    ImportJob(imports::ImportJobDialog),
    ImportAssessment(imports::ImportAssessmentDialog),
    ImportsSearch {
        form: Form,
    },
    Payment {
        id: u64,
        data: Load<AccountingPaymentDetail>,
    },
    PaymentFilter {
        form: Form,
    },
    NewPurchaseOrder(purchase_orders::PurchaseOrderEditor),
    Approval(approvals::ApprovalEditor),
    CatalogRecord {
        kind: CatalogKind,
        id: u64,
        data: Load<CatalogDetail>,
    },
    CatalogFilter {
        form: Form,
    },
    RecordLink {
        form: Form,
        error: Option<String>,
    },
}

struct ExpenseEditor {
    options: Load<Scoped<ExpenseOptions>>,
    form: Option<Form>,
    errors: Option<FormErrors>,
    error: Option<String>,
    receipt: Option<expenses::SelectedReceipt>,
    receipt_loading: bool,
    editor_id: Uuid,
}

#[derive(Default)]
pub(super) struct Workspace {
    page: Page,
    ledger: Load<LedgerSnapshot>,
    accounting_documents: accounting_documents::AccountingDocumentsWorkspace,
    periods: Vec<LedgerPeriod>,
    period: Option<u64>,
    custom_dates: (Option<String>, Option<String>),
    filter: LedgerFilter,
    offset: usize,
    expenses: Load<Vec<ExpenseRow>>,
    expense_reports: expense_reports::ReportWorkspace,
    approvals: approvals::ApprovalsWorkspace,
    catalog: catalog::CatalogWorkspace,
    documents: documents::DocumentsWorkspace,
    imports: imports::ImportsWorkspace,
    payments: payments::PaymentsWorkspace,
    purchase_orders: purchase_orders::PurchaseOrderWorkspace,
    checkpoint: Load<Option<ExpenseCheckpoint>>,
    expense_draft: Option<ExpenseEditor>,
    can_retry_checkpoint: bool,
    live_task: Option<Task<()>>,
    live_status: Option<RealtimeStatus>,
    dialog: Option<Dialog>,
    saving: bool,
    notice: Option<String>,
}

impl Workspace {
    pub(super) fn saving(&self) -> bool {
        self.saving
    }

    pub(super) fn reset(&mut self) {
        *self = Self::default();
    }

    pub(super) fn clear_reads(&mut self) {
        let page = self.page;
        *self = Self {
            page,
            ..Self::default()
        };
    }
}

pub(crate) enum WorkspaceEvent {
    Ledger(Result<LedgerSnapshot, ClientError>, Vec<LedgerPeriod>),
    Expenses(
        Result<Vec<ExpenseRow>, ClientError>,
        Result<Option<ExpenseCheckpoint>, String>,
    ),
    Journal {
        line_id: u64,
        result: Result<JournalEntry, ClientError>,
    },
    Options(Result<Scoped<ExpenseOptions>, ClientError>),
    AccountingDocuments(accounting_documents::AccountingDocumentsEvent),
    ExpenseReports(expense_reports::ReportEvent),
    Approvals(approvals::ApprovalsEvent),
    Catalog(catalog::CatalogEvent),
    Documents(documents::DocumentsEvent),
    Imports(imports::ImportsEvent),
    Payments(payments::PaymentsEvent),
    PurchaseOrders(purchase_orders::PurchaseOrderEvent),
    ExpenseChecked {
        result: Result<Option<u64>, String>,
        receipt_file_required: bool,
        checkpoint: Result<Option<ExpenseCheckpoint>, String>,
    },
}

async fn send_workspace(
    service: SessionService,
    previous: SessionSnapshot,
    event: WorkspaceEvent,
    send: mpsc::Sender<SessionEvent>,
) {
    if service.client.is_current(previous.scope) {
        let _ = send
            .send(SessionEvent::Workspace {
                scope: previous.scope,
                event,
            })
            .await;
    } else if service.client.snapshot().is_none() {
        let _ = send.send(SessionEvent::Connecting).await;
        let _ = send.send(service.restore(Some(previous)).await).await;
    }
}

impl DesktopWindow {
    fn workspace_session(&self) -> Option<(SessionService, SessionSnapshot)> {
        let Screen::Workspace(snapshot) = &self.screen else {
            return None;
        };
        Some((self.service.as_ref().ok()?.clone(), snapshot.clone()))
    }

    pub(super) fn open_current_workspace(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Screen::Workspace(snapshot) = &self.screen else {
            return;
        };
        if !self.workspace.page.visible(snapshot) {
            self.workspace.page = pages()
                .find(|page| page.visible(snapshot))
                .unwrap_or_default();
        }
        self.load_workspace(window, cx);
    }

    fn show_page(&mut self, page: Page, window: &Window, cx: &mut Context<Self>) {
        if self.workspace.saving || self.workspace.dialog.is_some() || self.workspace.page == page {
            return;
        }
        self.prepare_page(page);
        self.load_workspace(window, cx);
        cx.notify();
    }

    fn prepare_page(&mut self, page: Page) {
        self.task = None;
        self.workspace.catalog = catalog::CatalogWorkspace::default();
        self.workspace.documents = documents::DocumentsWorkspace::default();
        self.workspace.imports = imports::ImportsWorkspace::default();
        self.workspace.payments = payments::PaymentsWorkspace::default();
        self.workspace.accounting_documents =
            accounting_documents::AccountingDocumentsWorkspace::default();
        self.workspace.live_task = None;
        self.workspace.live_status = None;
        self.workspace.notice = None;
        self.workspace.page = page;
    }

    fn load_workspace(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if !self.workspace.page.visible(&session) || session.active_company_id.is_none() {
            return;
        }
        match self.workspace.page {
            Page::Accounting => {
                self.workspace.ledger = Load::Loading;
                self.run(cx, window, |send| async move {
                    let (snapshot, periods) = tokio::join!(
                        service.client.load_ledger(),
                        service.client.load_ledger_periods(),
                    );
                    let event = WorkspaceEvent::Ledger(
                        snapshot.map(|v| v.data),
                        periods.map(|v| v.data).unwrap_or_default(),
                    );
                    send_workspace(service, session, event, send).await;
                });
            }
            Page::AccountingDocument(kind) => self.load_accounting_documents(kind, window, cx),
            Page::Payments => self.load_payments(window, cx),
            Page::Expenses => {
                self.workspace.expenses = Load::Loading;
                self.workspace.checkpoint = Load::Loading;
                self.run(cx, window, |send| async move {
                    let store = expense_draft_store(&service.environment, &session);
                    let read_checkpoint = tokio::task::spawn_blocking(move || store?.load());
                    let rows = service.client.read_expenses(EXPENSE_ROWS).await;
                    let checkpoint = read_checkpoint
                        .await
                        .unwrap_or_else(|_| Err("The saved expense could not be opened.".into()));
                    let event = WorkspaceEvent::Expenses(rows.map(|v| v.data), checkpoint);
                    send_workspace(service, session, event, send).await;
                });
            }
            Page::ExpenseReports => self.load_expense_reports(window, cx),
            Page::Approvals => self.load_approvals(window, cx),
            Page::Documents => self.load_documents(window, cx),
            Page::Imports => self.load_imports(window, cx),
            Page::Catalog(kind) => self.load_catalog(kind, window, cx),
        }
        cx.notify();
    }

    pub(super) fn apply_workspace(
        &mut self,
        event: WorkspaceEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            WorkspaceEvent::Ledger(result, periods) => {
                self.workspace.ledger = Load::from_result(result);
                self.workspace.periods = periods;
                if matches!(self.workspace.ledger, Load::Ready(_)) {
                    self.start_ledger_feed(window, cx);
                }
            }
            WorkspaceEvent::Expenses(result, checkpoint) => {
                self.workspace.expenses = Load::from_result(result);
                self.workspace.checkpoint = Load::from_result(checkpoint);
                self.workspace.can_retry_checkpoint = false;
            }
            WorkspaceEvent::Journal { line_id, result } => {
                if let Some(Dialog {
                    body:
                        DialogBody::Journal {
                            line_id: open,
                            data,
                        },
                    ..
                }) = &mut self.workspace.dialog
                    && *open == line_id
                {
                    *data = Load::from_result(result);
                }
            }
            WorkspaceEvent::Options(result) => {
                if let Some(Dialog {
                    body: DialogBody::NewExpense(editor),
                    state,
                    ..
                }) = &mut self.workspace.dialog
                {
                    if let Ok(options) = &result {
                        let form = expenses::build_expense_form(&options.data, cx);
                        let focus = form.focus_handles(cx);
                        state.focus_initial(window, focus.first());
                        editor.form = Some(form);
                    }
                    editor.options = Load::from_result(result);
                }
            }
            WorkspaceEvent::Approvals(event) => self.apply_approvals(event, window, cx),
            WorkspaceEvent::AccountingDocuments(event) => self.apply_accounting_documents(event),
            WorkspaceEvent::ExpenseReports(event) => self.apply_expense_reports(event, cx),
            WorkspaceEvent::Catalog(event) => self.apply_catalog(event),
            WorkspaceEvent::Documents(event) => self.apply_documents(event, window, cx),
            WorkspaceEvent::Imports(event) => self.apply_imports(event),
            WorkspaceEvent::Payments(event) => self.apply_payment_event(event),
            WorkspaceEvent::PurchaseOrders(event) => self.apply_purchase_order(event, window, cx),
            WorkspaceEvent::ExpenseChecked {
                result,
                checkpoint,
                receipt_file_required,
            } => {
                self.workspace.saving = false;
                self.workspace.can_retry_checkpoint =
                    receipt_file_required || matches!(result, Ok(None));
                self.workspace.checkpoint = Load::from_result(checkpoint);
                let awaiting = matches!(self.workspace.checkpoint, Load::Ready(Some(_)));
                match result {
                    Ok(Some(id)) => {
                        self.workspace.notice = Some(format!("Expense {id} saved."));
                        self.discard_expense_form(window, cx);
                        self.load_workspace(window, cx);
                    }
                    Ok(None) => {
                        self.workspace.notice = Some("The expense is still unconfirmed. Check its status before creating another.".into());
                        self.close_dialog(window, cx);
                    }
                    Err(error) => {
                        if awaiting {
                            self.close_dialog(window, cx);
                            self.workspace.notice = Some(error);
                        } else if let Some(Dialog {
                            body: DialogBody::NewExpense(editor),
                            ..
                        }) = &mut self.workspace.dialog
                        {
                            editor.error = Some(error);
                        } else {
                            self.workspace.notice = Some(error);
                        }
                    }
                }
            }
        }
    }

    fn open_dialog(&mut self, body: DialogBody, window: &mut Window, cx: &mut Context<Self>) {
        if self.workspace.saving {
            return;
        }
        let state = ModalState::open(window, cx);
        let count = match &body {
            DialogBody::Companies => match &self.screen {
                Screen::Workspace(snapshot) => snapshot.companies.len(),
                _ => 0,
            },
            DialogBody::Filter { .. }
            | DialogBody::CatalogFilter { .. }
            | DialogBody::AccountingDocumentsFilter { .. }
            | DialogBody::DocumentsSearch { .. }
            | DialogBody::ImportsSearch { .. }
            | DialogBody::PaymentFilter { .. }
            | DialogBody::RecordLink { .. } => 1,
            DialogBody::NewExpense(_) => 4,
            DialogBody::Approval(_) => 7,
            DialogBody::ExpenseReport(_) => 2,
            DialogBody::Document(_) => 4,
            DialogBody::ImportJob(_) => 2,
            DialogBody::NewPurchaseOrder(_) => 1,
            _ => 0,
        };
        let actions: Vec<_> = (0..count).map(|_| cx.focus_handle()).collect();
        let first = match &body {
            DialogBody::Filter { form, .. }
            | DialogBody::CatalogFilter { form }
            | DialogBody::AccountingDocumentsFilter { form }
            | DialogBody::DocumentsSearch { form }
            | DialogBody::ImportsSearch { form }
            | DialogBody::PaymentFilter { form }
            | DialogBody::RecordLink { form, .. } => form.focus_handles(cx).into_iter().next(),
            DialogBody::NewExpense(editor) => editor
                .form
                .as_ref()
                .and_then(|form| form.focus_handles(cx).into_iter().next()),
            DialogBody::Companies => actions.first().cloned(),
            _ => None,
        };
        state.focus_initial(window, first.as_ref());
        self.workspace.dialog = Some(Dialog {
            state,
            body,
            actions,
        });
        cx.notify();
    }

    fn close_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.workspace.saving {
            return;
        }
        if let Some(dialog) = self.workspace.dialog.take() {
            dialog.state.restore_focus(window);
            if let DialogBody::NewExpense(editor) = dialog.body
                && matches!(self.workspace.checkpoint, Load::Ready(None))
                && (editor.receipt.is_some()
                    || editor.receipt_loading
                    || editor
                        .form
                        .as_ref()
                        .is_some_and(|form| expenses::modified_expense(form, cx)))
            {
                self.workspace.expense_draft = Some(editor);
            }
        }
        cx.notify();
    }

    fn choose_company(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        if session.active_company_id == Some(id) {
            self.close_dialog(window, cx);
            return;
        }
        match service.client.select_company(id) {
            Ok(snapshot) => {
                self.close_dialog(window, cx);
                self.task = None;
                self.workspace.clear_reads();
                self.screen = Screen::Workspace(snapshot);
                self.load_workspace(window, cx);
            }
            Err(error) => self.workspace.notice = Some(error.to_string()),
        }
        cx.notify();
    }
}

impl DesktopWindow {
    pub(super) fn render_workspace(
        &self,
        snapshot: &SessionSnapshot,
        window: &Window,
        cx: &Context<Self>,
    ) -> Div {
        use ButtonKind::Secondary;
        let visible = self.workspace.page.visible(snapshot);
        let company = snapshot
            .companies
            .iter()
            .find(|company| Some(company.id) == snapshot.active_company_id)
            .map(|company| {
                company
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("Company {}", company.id))
            });
        let title = match self.workspace.page {
            Page::Catalog(kind) if visible => kind.title(),
            page if visible => page.label(),
            _ => "Workspace",
        };
        let mut page = PageBuilder::new(title);
        if let Some(company) = company {
            page = page.context(company);
        }
        let visible_pages: Vec<_> = pages().filter(|item| item.visible(snapshot)).collect();
        let active_group = self.workspace.page.navigation_group().0;
        let mut navigation_groups = std::collections::HashSet::new();
        for &item in &visible_pages {
            let (key, label) = item.navigation_group();
            if navigation_groups.insert(key) {
                page = page.navigation(nav_item(key, label, active_group == key).on_click(
                    cx.listener(move |this, _, window, cx| this.show_page(item, window, cx)),
                ));
            }
        }
        page = page
            .sidebar_footer(div().text_sm().text_color(rgb(0x526071)).child(format!(
                "Organization {} · {}",
                snapshot.organization_id, snapshot.role_name
            )))
            .sidebar_footer(
                page_button("workspace-sign-out", "Sign out", Secondary)
                    .on_click(cx.listener(Self::sign_out)),
            )
            .action(
                page_button("workspace-company", "Switch company", Secondary)
                    .track_focus(&self.primary_focus)
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.open_dialog(DialogBody::Companies, window, cx)
                    })),
            )
            .action(
                page_button("workspace-open-link", "Open record link", Secondary)
                    .on_click(cx.listener(|this, _, window, cx| this.open_record_link(window, cx))),
            )
            .action(
                page_button("workspace-access", "Refresh access", Secondary)
                    .on_click(cx.listener(Self::refresh)),
            );

        if !visible {
            return page
                .content(ViewBuilder::message(
                    "No workspaces available",
                    "Check your Finance Alpha role with your administrator.",
                ))
                .build(window);
        }
        if snapshot.active_company_id.is_none() {
            return page
                .content(ViewBuilder::message(
                    "Choose a company",
                    "Select an authorized company to work with its records.",
                ))
                .build(window);
        }
        if let Some(notice) = self.workspace.notice.as_ref().or(self.notice.as_ref()) {
            page = page.content(
                div()
                    .text_sm()
                    .text_color(rgb(0x526071))
                    .child(notice.clone()),
            );
        }
        let group: Vec<_> = visible_pages
            .into_iter()
            .filter(|item| item.navigation_group().0 == active_group)
            .collect();
        if group.len() > 1 {
            page = page.content(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_2()
                    .children(group.into_iter().map(|item| {
                        nav_item(item.key(), item.label(), self.workspace.page == item).on_click(
                            cx.listener(move |this, _, window, cx| {
                                this.show_page(item, window, cx)
                            }),
                        )
                    })),
            );
        }
        if !self.workspace.saving {
            page = page.action(
                page_button("workspace-refresh", "Refresh records", Secondary)
                    .on_click(cx.listener(|this, _, window, cx| this.load_workspace(window, cx))),
            );
        }
        match self.workspace.page {
            Page::Accounting => page.content(self.render_ledger(cx)),
            Page::AccountingDocument(kind) => {
                page.content(self.render_accounting_documents(kind, cx))
            }
            Page::Payments => page.content(self.render_payments(cx)),
            Page::ExpenseReports => page.content(self.render_expense_reports(cx)),
            Page::Approvals => page.content(self.render_approvals(cx)),
            Page::Documents => page.content(self.render_documents(cx)),
            Page::Imports => page.content(self.render_imports(cx)),
            Page::Catalog(kind) => {
                if kind == CatalogKind::PurchaseOrders {
                    page = self.purchase_order_actions(page, snapshot, cx);
                }
                page.content(self.render_catalog(kind, cx))
            }
            Page::Expenses => {
                if can_create_expense(snapshot)
                    && matches!(self.workspace.checkpoint, Load::Ready(None))
                {
                    page = page.action(
                        page_button(
                            "add-expense",
                            if self.workspace.expense_draft.is_some() {
                                "Continue expense draft"
                            } else {
                                "New expense"
                            },
                            ButtonKind::Primary,
                        )
                        .on_click(cx.listener(Self::new_expense)),
                    );
                }
                page.content(self.render_expenses(can_create_expense(snapshot), cx))
            }
        }
        .build(window)
    }

    pub(super) fn render_dialog(&self, cx: &Context<Self>) -> Option<Stateful<Div>> {
        let dialog = self.workspace.dialog.as_ref()?;
        let dismiss =
            cx.listener(|this, _: &DismissModal, window, cx| this.close_dialog(window, cx));
        let mut focus = dialog.actions.clone();
        let builder = match &dialog.body {
            DialogBody::Companies => self.company_dialog(dialog, cx)?,
            DialogBody::Approval(editor) => self.approval_dialog(dialog, editor, &mut focus, cx),
            DialogBody::ExpenseReport(editor) => {
                self.expense_report_dialog(dialog, editor, &mut focus, cx)
            }
            DialogBody::AccountingDocument { kind, data, .. } => {
                self.accounting_document_dialog(*kind, data)
            }
            DialogBody::LinkedAccountingDocument { data, .. } => {
                self.linked_accounting_document_dialog(data)
            }
            DialogBody::AccountingDocumentsFilter { form } => {
                self.accounting_documents_filter_dialog(dialog, form, &mut focus, cx)
            }
            DialogBody::Document(editor) => self.document_dialog(dialog, editor, &mut focus, cx),
            DialogBody::DocumentsSearch { form } => {
                self.documents_search_dialog(dialog, form, &mut focus, cx)
            }
            DialogBody::ImportJob(job) => self.import_job_dialog(dialog, job, &mut focus, cx),
            DialogBody::ImportAssessment(assessment) => self.import_assessment_dialog(assessment),
            DialogBody::ImportsSearch { form } => {
                self.imports_search_dialog(dialog, form, &mut focus, cx)
            }
            DialogBody::Payment { id, data } => self.payment_dialog(*id, data),
            DialogBody::PaymentFilter { form } => {
                self.payment_filter_dialog(dialog, form, &mut focus, cx)
            }
            DialogBody::NewPurchaseOrder(editor) => {
                self.purchase_order_dialog(dialog, editor, &mut focus, cx)
            }
            DialogBody::CatalogRecord { kind, id: _, data } => self.catalog_dialog(*kind, data),
            DialogBody::CatalogFilter { form } => {
                self.catalog_filter_dialog(dialog, form, &mut focus, cx)
            }
            DialogBody::RecordLink { form, error } => {
                self.record_link_dialog(dialog, form, error.as_deref(), &mut focus, cx)
            }
            DialogBody::Filter {
                form,
                errors,
                error,
            } => {
                let fields = form.focus_handles(cx);
                focus.splice(..0, fields);
                let body = div()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(form.render(cx, errors.as_ref()))
                    .children(error.as_ref().map(|text| {
                        div()
                            .text_sm()
                            .text_color(rgb(0x9b2c25))
                            .child(text.clone())
                    }));
                let host = cx.entity().downgrade();
                ModalViewBuilder::new("Filter journal lines")
                    .description("A custom date replaces the corresponding period boundary.")
                    .body(body)
                    .footer(modal_button(
                        "apply-filters",
                        "Apply filters",
                        &dialog.actions[0],
                        ModalButtonStyle::Primary,
                        false,
                        move |window, cx| {
                            let _ = host.update(cx, |this, cx| this.apply_filters(window, cx));
                        },
                    ))
            }
            DialogBody::Journal { data, .. } => {
                let body = match data {
                    Load::Ready(journal) => ledger_view::journal_detail(journal),
                    state => {
                        load_message(state, "Loading journal entry", "Journal entry unavailable")
                    }
                };
                ModalViewBuilder::new("Journal entry").body(body)
            }
            DialogBody::Line(line) => {
                ModalViewBuilder::new("Journal line").body(ledger_view::line_detail(line))
            }
            DialogBody::Expense(row) => {
                ModalViewBuilder::new("Expense").body(expense_view::expense_detail(row))
            }
            DialogBody::NewExpense(editor) => self.expense_dialog(dialog, editor, &mut focus, cx),
        };
        Some(builder.focus_order(focus).build(&dialog.state, dismiss))
    }

    fn company_dialog(&self, dialog: &Dialog, cx: &Context<Self>) -> Option<ModalViewBuilder> {
        let Screen::Workspace(session) = &self.screen else {
            return None;
        };
        let host = cx.entity().downgrade();
        let body = div().flex().flex_col().gap_2().children(
            session
                .companies
                .iter()
                .zip(&dialog.actions)
                .enumerate()
                .map(|(index, (company, focus))| {
                    let id = company.id;
                    let name = company
                        .name
                        .clone()
                        .unwrap_or_else(|| format!("Company {id}"));
                    let current = session.active_company_id == Some(id);
                    let host = host.clone();
                    modal_button(
                        ("switch-company", index),
                        if current {
                            format!("{name} · Current")
                        } else {
                            name
                        },
                        focus,
                        if current {
                            ModalButtonStyle::Primary
                        } else {
                            ModalButtonStyle::Secondary
                        },
                        false,
                        move |window, cx| {
                            let _ = host.update(cx, |this, cx| this.choose_company(id, window, cx));
                        },
                    )
                }),
        );
        Some(ModalViewBuilder::new("Switch company").body(
            body.when(session.companies.is_empty(), |view| {
                view.child("Your account has no company access.")
            }),
        ))
    }
}

fn load_message<T>(load: &Load<T>, loading: &str, failed: &str) -> Div {
    match load {
        Load::Failed(error) => ViewBuilder::message(failed.to_owned(), error.clone()),
        _ => ViewBuilder::message(loading.to_owned(), ""),
    }
}
