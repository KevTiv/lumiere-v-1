use super::*;

impl DesktopWindow {
    pub(super) fn start_ledger_feed(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.workspace.live_task.is_some() {
            return;
        }
        let Some((service, _)) = self.workspace_session() else {
            return;
        };
        let (sender, mut receiver) = mpsc::channel(1);
        let work = AbortOnDropHandle::new(self.runtime.spawn(async move {
            let Ok(mut feed) = service.client.watch_ledger() else {
                return;
            };
            let mut last_revision = 0;
            while feed.changed().await.is_ok() {
                let initial = *feed.borrow_and_update();
                if initial.status == RealtimeStatus::Live && initial.revision != last_revision {
                    tokio::time::sleep(Duration::from_millis(450)).await;
                }
                let update = *feed.borrow_and_update();
                let changed =
                    update.status == RealtimeStatus::Live && update.revision != last_revision;
                last_revision = update.revision;
                if sender
                    .send((update.scope, update.status, changed))
                    .await
                    .is_err()
                {
                    return;
                }
            }
        }));
        self.workspace.live_task = Some(cx.spawn_in(window, async move |this, cx| {
            let _work = work;
            while let Some((scope, status, changed)) = receiver.recv().await {
                let Ok(()) = cx.update(|window, cx| {
                    let _ = this.update(cx, |this, cx| {
                        if !matches!(&this.screen, Screen::Workspace(snapshot) if snapshot.scope == scope)
                            || this.workspace.page != Page::Accounting
                        {
                            return;
                        }
                        this.workspace.live_status = Some(status);
                        if status == RealtimeStatus::SessionExpired {
                            this.workspace.ledger = Load::Failed("Your session expired. Refresh access to continue.".into());
                        } else if changed && this.workspace.dialog.is_none() && matches!(this.workspace.ledger, Load::Ready(_)) {
                            this.load_workspace(window, cx);
                        }
                        cx.notify();
                    });
                }) else {
                    return;
                };
            }
        }));
    }

    pub(super) fn show_ledger_line(
        &mut self,
        id: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Load::Ready(ledger) = &self.workspace.ledger else {
            return;
        };
        let Some(line) = ledger
            .page(&self.workspace.filter, self.workspace.offset, LEDGER_ROWS)
            .lines
            .into_iter()
            .find(|line| line.id == id)
        else {
            return;
        };
        let Some(move_id) = line.move_id else {
            self.open_dialog(DialogBody::Line(line.clone()), window, cx);
            return;
        };
        self.open_dialog(
            DialogBody::Journal {
                line_id: id,
                data: Load::Loading,
            },
            window,
            cx,
        );
        self.run(cx, window, |send| async move {
            let result = service
                .client
                .load_journal_entry(move_id)
                .await
                .map(|response| response.data);
            send_workspace(
                service,
                session,
                WorkspaceEvent::Journal {
                    line_id: id,
                    result,
                },
                send,
            )
            .await;
        });
    }

    pub(super) fn open_filters(
        &mut self,
        _: &ClickEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let filter = &self.workspace.filter;
        let mut periods = vec![SelectOption::new("", "All periods")];
        periods.extend(self.workspace.periods.iter().map(|period| {
            SelectOption::new(
                period.id.to_string(),
                period
                    .name
                    .clone()
                    .or_else(|| period.code.clone())
                    .unwrap_or_else(|| format!("Period {}", period.id)),
            )
        }));
        let form = FormBuilder::new()
            .field(
                FormField::text("search", "Search")
                    .default_value(filter.search.clone())
                    .placeholder("Reference, journal, account or description"),
            )
            .field(
                FormField::select("period", "Accounting period", periods).default_value(
                    self.workspace
                        .period
                        .map(|id| id.to_string())
                        .unwrap_or_default(),
                ),
            )
            .field(
                FormField::date("from", "From")
                    .default_value(self.workspace.custom_dates.0.clone().unwrap_or_default()),
            )
            .field(
                FormField::date("through", "Through")
                    .default_value(self.workspace.custom_dates.1.clone().unwrap_or_default()),
            )
            .build(cx);
        self.open_dialog(
            DialogBody::Filter {
                form,
                errors: None,
                error: None,
            },
            window,
            cx,
        );
    }

    pub(super) fn apply_filters(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Dialog {
            body:
                DialogBody::Filter {
                    form,
                    errors,
                    error,
                },
            ..
        }) = &mut self.workspace.dialog
        else {
            return;
        };
        let values = match form.values(cx) {
            Ok(values) => values,
            Err(fields) => {
                *errors = Some(fields);
                cx.notify();
                return;
            }
        };
        let period = values
            .get("period")
            .and_then(|value| value.parse::<u64>().ok());
        let selected =
            period.and_then(|id| self.workspace.periods.iter().find(|period| period.id == id));
        let date = |field| {
            values
                .get(field)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        };
        let filter = LedgerFilter {
            search: values.get("search").unwrap_or_default().into(),
            from: date("from").or_else(|| selected.and_then(|period| period.date_from.clone())),
            through: date("through").or_else(|| selected.and_then(|period| period.date_to.clone())),
            account_id: None,
        };
        if !filter.valid_date_range() {
            *error = Some("The start date must be on or before the end date.".into());
            cx.notify();
            return;
        }
        self.workspace.period = period;
        self.workspace.custom_dates = (date("from"), date("through"));
        self.workspace.filter = filter;
        self.workspace.offset = 0;
        self.close_dialog(window, cx);
    }

    pub(super) fn render_ledger(&self, cx: &Context<Self>) -> Div {
        use ButtonKind::Secondary;
        let Load::Ready(ledger) = &self.workspace.ledger else {
            return load_message(
                &self.workspace.ledger,
                "Loading journal lines",
                "Ledger unavailable",
            );
        };
        let current = ledger.page(&self.workspace.filter, self.workspace.offset, LEDGER_ROWS);
        let controls = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(
                page_button("ledger-filters", "Filter journal lines", Secondary)
                    .on_click(cx.listener(Self::open_filters)),
            )
            .when(has_filters(&self.workspace.filter), |controls| {
                controls.child(
                    page_button("ledger-clear", "Clear filters", Secondary).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.workspace.filter = LedgerFilter::default();
                            this.workspace.period = None;
                            this.workspace.custom_dates = (None, None);
                            this.workspace.offset = 0;
                            cx.notify();
                        },
                    )),
                )
            });
        let live = match self.workspace.live_status {
            Some(RealtimeStatus::Live) => "Live updates",
            Some(RealtimeStatus::Reconnecting) => "Reconnecting live updates…",
            Some(RealtimeStatus::Offline | RealtimeStatus::Denied) => "Manual refresh",
            _ => "",
        };
        let mut pagination = div().flex().flex_wrap().items_center().gap_3().child(
            div()
                .text_sm()
                .text_color(rgb(0x526071))
                .child(if current.total == 0 {
                    "0 journal lines".into()
                } else {
                    format!(
                        "{}–{} of {} journal lines",
                        current.offset + 1,
                        current.offset + current.lines.len(),
                        current.total
                    )
                }),
        );
        if current.offset > 0 {
            let previous = current.offset.saturating_sub(LEDGER_ROWS);
            pagination =
                pagination.child(page_button("ledger-prev", "Previous", Secondary).on_click(
                    cx.listener(move |this, _, _, cx| {
                        this.workspace.offset = previous;
                        cx.notify();
                    }),
                ));
        }
        if let Some(next) = current.next_offset {
            pagination = pagination.child(page_button("ledger-next", "Next", Secondary).on_click(
                cx.listener(move |this, _, _, cx| {
                    this.workspace.offset = next;
                    cx.notify();
                }),
            ));
        }
        let selected = match self.workspace.dialog.as_ref().map(|dialog| &dialog.body) {
            Some(DialogBody::Journal { line_id, .. }) => Some(*line_id),
            Some(DialogBody::Line(line)) => Some(line.id),
            _ => None,
        };
        let host = cx.entity().downgrade();
        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(controls)
            .when(!live.is_empty(), |body| {
                body.child(div().text_sm().text_color(rgb(0x526071)).child(live))
            })
            .child(ledger_view::ledger_table(
                current,
                selected,
                move |id, _, window, cx| {
                    let _ = host.update(cx, |this, cx| this.show_ledger_line(id, window, cx));
                },
            ))
            .child(pagination)
    }
}

fn has_filters(filter: &LedgerFilter) -> bool {
    !filter.search.is_empty() || filter.from.is_some() || filter.through.is_some()
}
