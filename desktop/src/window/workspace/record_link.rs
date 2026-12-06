use url::Url;

use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum RecordRoute {
    Catalog(CatalogKind),
    AccountingDocument,
    ExpenseReport,
    Document,
}

impl RecordRoute {
    pub(super) fn for_approval_subject(model: &str) -> Option<Self> {
        match model {
            "sale_order" => Some(Self::Catalog(CatalogKind::SalesOrders)),
            "purchase_order" => Some(Self::Catalog(CatalogKind::PurchaseOrders)),
            "hr_expense_sheet" => Some(Self::ExpenseReport),
            "account_move" => Some(Self::AccountingDocument),
            _ => None,
        }
    }

    pub(super) fn visible(self, session: &SessionSnapshot) -> bool {
        match self {
            Self::Catalog(kind) => Page::Catalog(kind),
            Self::AccountingDocument => {
                Page::AccountingDocument(AccountingDocumentKind::CustomerInvoice)
            }
            Self::ExpenseReport => Page::ExpenseReports,
            Self::Document => Page::Documents,
        }
        .visible(session)
    }
}

fn resolve_record_link(
    raw: &str,
    origin: &Url,
    company_id: u64,
    organization_id: u64,
) -> Result<(RecordRoute, u64), &'static str> {
    let raw = raw.trim();
    let url = if raw.starts_with('/') && !raw.starts_with("//") {
        origin.join(raw)
    } else {
        Url::parse(raw)
    }
    .map_err(|_| "Enter a Lumiere record link.")?;

    if url.origin() != origin.origin() || !url.username().is_empty() || url.password().is_some() {
        return Err("Use a record link from this Lumiere environment.");
    }

    for (name, value) in url.query_pairs() {
        let expected = match name.as_ref() {
            "company" | "companyId" => company_id,
            "organizationId" => organization_id,
            _ => continue,
        };
        if value.parse::<u64>().ok() != Some(expected) {
            return Err("The link points to a different company or organization.");
        }
    }

    let path = url.path().trim_end_matches('/');
    let (parent, id) = path
        .rsplit_once('/')
        .ok_or("Enter a Lumiere record link.")?;
    let route = match parent {
        "/accounting/invoices" => RecordRoute::AccountingDocument,
        "/expenses/reports" => RecordRoute::ExpenseReport,
        "/documents" => RecordRoute::Document,
        "/sales/orders" => RecordRoute::Catalog(CatalogKind::SalesOrders),
        "/purchasing/orders" => RecordRoute::Catalog(CatalogKind::PurchaseOrders),
        "/fleet/vehicles" => RecordRoute::Catalog(CatalogKind::FleetVehicles),
        "/subscriptions" => RecordRoute::Catalog(CatalogKind::Subscriptions),
        "/inventory/transfers" => RecordRoute::Catalog(CatalogKind::StockTransfers),
        _ => return Err("This record type is unavailable in the desktop app."),
    };
    let id = id
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0)
        .ok_or("The link has an invalid record ID.")?;
    Ok((route, id))
}

impl DesktopWindow {
    pub(super) fn open_record_route(
        &mut self,
        route: RecordRoute,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.workspace.saving
            || id == 0
            || !matches!(&self.screen, Screen::Workspace(session) if session.active_company_id.is_some() && route.visible(session))
        {
            return;
        }
        match route {
            RecordRoute::Catalog(kind) => self.show_linked_catalog_record(kind, id, window, cx),
            RecordRoute::AccountingDocument => self.show_linked_accounting_document(id, window, cx),
            RecordRoute::ExpenseReport => self.show_linked_expense_report(id, window, cx),
            RecordRoute::Document => self.show_linked_document(id, None, window, cx),
        }
    }

    pub(super) fn open_record_link(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let form = FormBuilder::new()
            .field(FormField::text("record-link", "Lumiere record URL").required())
            .build(cx);
        self.open_dialog(DialogBody::RecordLink { form, error: None }, window, cx);
    }

    fn apply_record_link(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Some(Dialog {
            body: DialogBody::RecordLink { form, error },
            ..
        }) = &mut self.workspace.dialog
        else {
            return;
        };
        let result = session
            .active_company_id
            .ok_or("Choose a company first.")
            .and_then(|company| {
                resolve_record_link(
                    &form.value("record-link", cx).unwrap_or_default(),
                    &service.origin,
                    company,
                    session.organization_id,
                )
            })
            .and_then(|(route, id)| {
                route
                    .visible(&session)
                    .then_some((route, id))
                    .ok_or("Your role does not provide access to this workspace.")
            });
        match result {
            Ok((route, id)) => self.open_record_route(route, id, window, cx),
            Err(message) => {
                *error = Some(message.into());
                cx.notify();
            }
        }
    }

    pub(super) fn record_link_dialog(
        &self,
        dialog: &Dialog,
        form: &Form,
        error: Option<&str>,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.splice(..0, form.focus_handles(cx));
        let host = cx.entity().downgrade();
        let body = div()
            .flex()
            .flex_col()
            .gap_3()
            .child(form.render(cx, None))
            .children(error.map(|message| {
                div()
                    .text_sm()
                    .text_color(rgb(0x9b2c25))
                    .child(message.to_owned())
            }));
        ModalViewBuilder::new("Open record link")
            .description("Paste a record link from your Lumiere workspace.")
            .body(body)
            .footer(modal_button(
                "open-linked-record",
                "Open record",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.apply_record_link(window, cx));
                },
            ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_links_preserve_large_ids_and_reject_a_different_scope() {
        let origin = Url::parse("https://lumiere.example.test").unwrap();
        assert_eq!(
            resolve_record_link("/sales/orders/9007199254740993?companyId=5", &origin, 5, 6),
            Ok((
                RecordRoute::Catalog(CatalogKind::SalesOrders),
                9_007_199_254_740_993
            )),
        );
        assert!(resolve_record_link("/purchasing/orders/9?company=2", &origin, 5, 6).is_err());
        assert!(
            resolve_record_link("https://other.example.test/fleet/vehicles/9", &origin, 5, 6)
                .is_err()
        );
        assert!(resolve_record_link("/sales/orders/0", &origin, 5, 6).is_err());
        assert_eq!(
            resolve_record_link("/inventory/transfers/11?tab=operations", &origin, 5, 6),
            Ok((RecordRoute::Catalog(CatalogKind::StockTransfers), 11)),
        );
        assert_eq!(
            resolve_record_link("/expenses/reports/12", &origin, 5, 6),
            Ok((RecordRoute::ExpenseReport, 12))
        );
        assert_eq!(
            resolve_record_link("/documents/13?tab=versions", &origin, 5, 6),
            Ok((RecordRoute::Document, 13))
        );
    }
}
