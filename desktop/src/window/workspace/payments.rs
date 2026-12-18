use lumiere_desktop_client::payments::{
    AccountingPayment, AccountingPaymentDetail, AccountingPayments, PaymentAllocation,
    PaymentStatus,
};

use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewRow};

use super::*;

const PAGE_SIZE: usize = 25;
const STATUSES: [PaymentStatus; 3] = [
    PaymentStatus::Draft,
    PaymentStatus::Posted,
    PaymentStatus::Cancelled,
];

#[derive(Default)]
pub(super) struct PaymentsWorkspace {
    records: Load<AccountingPayments>,
    query: String,
    status: Option<PaymentStatus>,
    offset: usize,
}

pub(crate) enum PaymentsEvent {
    List(Result<AccountingPayments, ClientError>),
    Detail {
        id: u64,
        result: Result<AccountingPaymentDetail, ClientError>,
    },
}

impl DesktopWindow {
    pub(super) fn load_payments(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.workspace.payments.records = Load::Loading;
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .read_accounting_payments()
                .await
                .map(|scoped| scoped.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Payments(PaymentsEvent::List(result)),
                send,
            )
            .await;
        });
    }

    pub(super) fn apply_payment_event(&mut self, event: PaymentsEvent) {
        match event {
            PaymentsEvent::List(result) if self.workspace.page == Page::Payments => {
                self.workspace.payments.records = Load::from_result(result);
            }
            PaymentsEvent::Detail { id, result } => {
                if let Some(Dialog {
                    body: DialogBody::Payment { id: selected, data },
                    ..
                }) = &mut self.workspace.dialog
                    && *selected == id
                    && self.workspace.page == Page::Payments
                {
                    *data = Load::from_result(result);
                }
            }
            _ => {}
        }
    }

    pub(super) fn show_linked_payment(
        &mut self,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.close_dialog(window, cx);
        self.task = None;
        self.workspace.live_task = None;
        self.workspace.live_status = None;
        self.workspace.notice = None;
        self.workspace.page = Page::Payments;
        self.workspace.payments = PaymentsWorkspace {
            records: Load::Loading,
            ..PaymentsWorkspace::default()
        };
        self.open_payment(id, true, window, cx);
    }

    fn open_payment(
        &mut self,
        id: u64,
        load_list: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        self.open_dialog(
            DialogBody::Payment {
                id,
                data: Load::Loading,
            },
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let load_detail = async {
                let result = service
                    .client
                    .read_accounting_payment(id)
                    .await
                    .map(|scoped| scoped.data);
                send_workspace(
                    service.clone(),
                    session.clone(),
                    WorkspaceEvent::Payments(PaymentsEvent::Detail { id, result }),
                    send.clone(),
                )
                .await;
            };
            let load_payments = async {
                if load_list {
                    let result = service
                        .client
                        .read_accounting_payments()
                        .await
                        .map(|scoped| scoped.data);
                    send_workspace(
                        service.clone(),
                        session.clone(),
                        WorkspaceEvent::Payments(PaymentsEvent::List(result)),
                        send.clone(),
                    )
                    .await;
                }
            };
            tokio::join!(load_detail, load_payments);
        });
    }

    fn open_payment_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let options = std::iter::once(SelectOption::new("", "All statuses"))
            .chain(
                STATUSES
                    .into_iter()
                    .map(|status| SelectOption::new(status.label(), status.label())),
            )
            .collect();
        let form = FormBuilder::new()
            .field(
                FormField::text("search", "Search by reference or partner")
                    .default_value(self.workspace.payments.query.clone()),
            )
            .field(
                FormField::select("status", "Status", options).default_value(
                    self.workspace
                        .payments
                        .status
                        .map_or("", PaymentStatus::label),
                ),
            )
            .build(cx);
        self.open_dialog(DialogBody::PaymentFilter { form }, window, cx);
    }

    fn apply_payment_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Dialog {
            body: DialogBody::PaymentFilter { form },
            ..
        }) = &self.workspace.dialog
        else {
            return;
        };
        self.workspace.payments.query = form
            .value("search", cx)
            .unwrap_or_default()
            .trim()
            .to_owned();
        self.workspace.payments.status = form
            .value("status", cx)
            .and_then(|label| STATUSES.into_iter().find(|status| status.label() == label));
        self.workspace.payments.offset = 0;
        self.close_dialog(window, cx);
    }

    pub(super) fn render_payments(&self, cx: &Context<Self>) -> Div {
        use ButtonKind::Secondary;
        let state = &self.workspace.payments;
        let Load::Ready(payments) = &state.records else {
            return load_message(&state.records, "Loading payments", "Payments unavailable");
        };
        let query = state.query.to_lowercase();
        let rows: Vec<_> = payments
            .records
            .iter()
            .filter(|payment| matching_payment(payment, &query, state.status))
            .collect();
        let last_page = rows.len().saturating_sub(1) / PAGE_SIZE * PAGE_SIZE;
        let offset = state.offset.min(last_page);
        let visible_rows = rows.iter().skip(offset).take(PAGE_SIZE);
        let amount_width = money_width(168., visible_rows.clone().map(|row| row.amount.as_deref()));
        let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::Payment { id, .. }) => Some(*id),
            _ => None,
        };
        let host = cx.entity().downgrade();
        let table = ViewBuilder::new(
            "accounting-payments",
            vec![
                Column::new("Reference", ColumnKind::Text, 152.),
                Column::new("Amount", ColumnKind::Money, amount_width),
                Column::new("Status", ColumnKind::Status, 110.),
                Column::new("Date", ColumnKind::Date, 108.),
                Column::new("Partner", ColumnKind::Text, 164.),
                Column::new("Journal", ColumnKind::Text, 152.),
                Column::new("Currency", ColumnKind::Text, 100.),
            ],
        )
        .rows(
            visible_rows
                .map(|row| ViewRow::new(row.id, payment_cells(row)))
                .collect(),
        )
        .selected(selected)
        .empty(if payments.scope_withheld {
            "Payment scope unavailable"
        } else {
            "No payments found."
        })
        .build(move |id, _, window, cx| {
            let _ = host.update(cx, |this, cx| this.open_payment(id, false, window, cx));
        });
        let count = if rows.is_empty() && payments.scope_withheld {
            "Payment count unavailable".to_owned()
        } else if rows.is_empty() {
            "0 payments".to_owned()
        } else {
            format!(
                "{}–{} of {} {}payments",
                offset + 1,
                (offset + PAGE_SIZE).min(rows.len()),
                rows.len(),
                if payments.scope_withheld {
                    "available "
                } else {
                    ""
                },
            )
        };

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
                        page_button("payments-filter", "Filter payments", Secondary).on_click(
                            cx.listener(|this, _, window, cx| this.open_payment_filter(window, cx)),
                        ),
                    )
                    .children(
                        state
                            .status
                            .map(|status| div().text_sm().child(status.label())),
                    )
                    .when(!state.query.is_empty(), |row| {
                        row.child(div().text_sm().child(state.query.clone()))
                    })
                    .when(!state.query.is_empty() || state.status.is_some(), |row| {
                        row.child(
                            page_button("payments-clear-filter", "Clear filters", Secondary)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.workspace.payments.query.clear();
                                    this.workspace.payments.status = None;
                                    this.workspace.payments.offset = 0;
                                    cx.notify();
                                })),
                        )
                    }),
            )
            .child(table)
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_3()
                    .child(div().text_sm().text_color(rgb(0x526071)).child(count))
                    .when(offset > 0, |row| {
                        row.child(
                            page_button("payments-previous", "Previous", Secondary).on_click(
                                cx.listener(move |this, _, _, cx| {
                                    this.workspace.payments.offset =
                                        offset.saturating_sub(PAGE_SIZE);
                                    cx.notify();
                                }),
                            ),
                        )
                    })
                    .when(offset + PAGE_SIZE < rows.len(), |row| {
                        row.child(page_button("payments-next", "Next", Secondary).on_click(
                            cx.listener(move |this, _, _, cx| {
                                this.workspace.payments.offset = offset + PAGE_SIZE;
                                cx.notify();
                            }),
                        ))
                    }),
            )
    }

    pub(super) fn payment_dialog(
        &self,
        id: u64,
        data: &Load<AccountingPaymentDetail>,
    ) -> ModalViewBuilder {
        ModalViewBuilder::new(format!("Payment #{id}")).body(match data {
            Load::Ready(detail) => payment_details(detail),
            other => load_message(other, "Loading payment", "Payment unavailable"),
        })
    }

    pub(super) fn payment_filter_dialog(
        &self,
        dialog: &Dialog,
        form: &Form,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        focus.splice(..0, form.focus_handles(cx));
        let host = cx.entity().downgrade();
        ModalViewBuilder::new("Filter payments")
            .body(form.render(cx, None))
            .footer(modal_button(
                "apply-accounting-payments-filter",
                "Apply filters",
                &dialog.actions[0],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = host.update(cx, |this, cx| this.apply_payment_filter(window, cx));
                },
            ))
    }
}

fn matching_payment(
    payment: &AccountingPayment,
    search: &str,
    status: Option<PaymentStatus>,
) -> bool {
    status.is_none_or(|status| payment.status == Some(status))
        && (search.is_empty()
            || search.parse::<u64>() == Ok(payment.id)
            || [
                payment.name.as_deref(),
                payment.reference.as_deref(),
                payment.partner_label.as_deref(),
            ]
            .into_iter()
            .flatten()
            .any(|value| value.to_lowercase().contains(search)))
}

fn payment_cells(payment: &AccountingPayment) -> [String; 7] {
    [
        text_or_dash(payment.name.as_deref()),
        text_or_dash(payment.amount.as_deref()),
        text_or_dash(payment.status.map(PaymentStatus::label)),
        text_or_dash(payment.date.as_deref()),
        reference_or_id(payment.partner_label.as_deref(), payment.partner_id),
        reference_or_id(payment.journal_label.as_deref(), payment.journal_id),
        reference_or_id(payment.currency_label.as_deref(), payment.currency_id),
    ]
}

fn payment_details(detail: &AccountingPaymentDetail) -> Div {
    let payment = &detail.payment;
    let [name, amount, status, date, partner, journal, currency] = payment_cells(payment);
    let fields = DetailBuilder::new()
        .columns(2)
        .field("Reference", name)
        .field("Record ID", payment.id.to_string())
        .field(
            "Internal reference",
            text_or_dash(payment.reference.as_deref()),
        )
        .field("Amount", amount)
        .field("Status", status)
        .field("Date", date)
        .field("Partner", partner)
        .field("Journal", journal)
        .field("Currency", currency)
        .build();

    div()
        .flex()
        .flex_col()
        .gap_4()
        .child(fields)
        .child(
            div()
                .text_sm()
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .child("Allocations"),
        )
        .child(match detail.allocations.as_deref() {
            Some(allocations) => allocation_table(allocations),
            None => ViewBuilder::message("Allocations unavailable", ""),
        })
}

fn allocation_table(allocations: &[PaymentAllocation]) -> Div {
    use ColumnKind::{Money, Text};
    let columns = vec![
        Column::new("Transaction", Text, 114.),
        Column::new("Journal item", Text, 114.),
        Column::new(
            "Allocated amount",
            Money,
            money_width(168., allocations.iter().map(|row| row.amount.as_deref())),
        ),
        Column::new("Currency", Text, 98.),
        Column::new(
            "Balance before",
            Money,
            money_width(
                114.,
                allocations.iter().map(|row| row.residual_before.as_deref()),
            ),
        ),
        Column::new(
            "Balance after",
            Money,
            money_width(
                114.,
                allocations.iter().map(|row| row.residual_after.as_deref()),
            ),
        ),
        Column::new(
            "Write-off",
            Money,
            money_width(
                100.,
                allocations
                    .iter()
                    .map(|row| row.write_off_amount.as_deref()),
            ),
        ),
        Column::new("Reversal", Text, 94.),
    ];
    let rows = allocations
        .iter()
        .map(|allocation| {
            ViewRow::new(
                allocation.id,
                [
                    reference_or_id(None, allocation.transaction_id),
                    reference_or_id(None, allocation.move_line_id),
                    text_or_dash(allocation.amount.as_deref()),
                    reference_or_id(allocation.currency_label.as_deref(), allocation.currency_id),
                    text_or_dash(allocation.residual_before.as_deref()),
                    text_or_dash(allocation.residual_after.as_deref()),
                    text_or_dash(allocation.write_off_amount.as_deref()),
                    text_or_dash(
                        allocation
                            .reversal
                            .map(|reversal| if reversal { "Yes" } else { "No" }),
                    ),
                ],
            )
        })
        .collect();
    ViewBuilder::new("payment-allocations", columns)
        .rows(rows)
        .empty("No allocations found")
        .build_read_only()
}

fn money_width<'a>(minimum: f32, values: impl Iterator<Item = Option<&'a str>>) -> f32 {
    let longest = values.flatten().map(str::len).max().unwrap_or_default();
    // Amounts use ASCII digits. Reserve 10px per character and space for cell padding.
    minimum.max(28. + 10. * longest as f32)
}

fn text_or_dash(value: Option<&str>) -> String {
    value.unwrap_or("—").to_owned()
}

fn reference_or_id(label: Option<&str>, id: Option<u64>) -> String {
    match (label, id) {
        (Some(label), Some(_)) => label.to_owned(),
        (None, Some(id)) => format!("#{id}"),
        (_, None) => "—".into(),
    }
}
