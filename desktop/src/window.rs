use crate::session::{SessionEvent, SessionService};
use gpui::{
    App, ClickEvent, ClipboardItem, Context, Div, ElementId, FocusHandle, KeyBinding, Stateful,
    Task, Window, actions, div, prelude::*, px, rgb,
};
use lumiere_desktop_client::{ClientError, SessionSnapshot};
use tokio::{runtime::Handle, sync::mpsc};
use tokio_util::task::AbortOnDropHandle;
use url::Url;

actions!(lumiere_desktop, [FocusNext, FocusPrevious, CancelSignIn]);

pub(crate) fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("tab", FocusNext, Some("LumiereDesktop")),
        KeyBinding::new("shift-tab", FocusPrevious, Some("LumiereDesktop")),
        KeyBinding::new("escape", CancelSignIn, Some("LumiereDesktop")),
    ]);
}

enum Screen {
    SignedOut,
    Working(&'static str),
    Verify { code: String, url: String },
    Workspace(SessionSnapshot),
}

#[derive(Default)]
enum Ledger {
    #[default]
    Idle,
    Loading,
    Result(Result<usize, ClientError>),
}

pub(crate) struct DesktopWindow {
    runtime: Handle,
    service: Result<SessionService, String>,
    screen: Screen,
    notice: Option<String>,
    retry_saved_session: bool,
    logout_url: Option<Url>,
    ledger: Ledger,
    focus: FocusHandle,
    primary_focus: FocusHandle,
    task: Option<Task<()>>,
}

impl DesktopWindow {
    pub(crate) fn new(runtime: Handle, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let focus = cx.focus_handle();
        focus.focus(window);
        let mut this = Self {
            runtime,
            service: SessionService::from_env(),
            screen: Screen::SignedOut,
            notice: None,
            retry_saved_session: false,
            logout_url: None,
            ledger: Ledger::default(),
            focus,
            primary_focus: cx.focus_handle().tab_stop(true),
            task: None,
        };
        if let Ok(service) = this.service.clone() {
            this.screen = Screen::Working("Checking your session…");
            this.run(cx, window, |send| async move {
                let _ = send.send(service.restore(None).await).await;
            });
        }
        this
    }

    fn run<F>(
        &mut self,
        cx: &mut Context<Self>,
        window: &Window,
        operation: impl FnOnce(mpsc::Sender<SessionEvent>) -> F,
    ) where
        F: Future<Output = ()> + Send + 'static,
    {
        let (send, mut receive) = mpsc::channel(4);
        let work = AbortOnDropHandle::new(self.runtime.spawn(operation(send)));
        self.task = Some(cx.spawn_in(window, async move |this, cx| {
            let _work = work;
            while let Some(event) = receive.recv().await {
                let Ok(()) = cx.update(|window, cx| {
                    let _ = this.update(cx, |this, cx| this.apply(event, window, cx));
                }) else {
                    return;
                };
            }
        }));
    }

    fn apply(&mut self, event: SessionEvent, window: &mut Window, cx: &mut Context<Self>) {
        match event {
            SessionEvent::Verify { code, url } => {
                self.screen = Screen::Verify { code, url };
                self.primary_focus.focus(window);
            }
            SessionEvent::Connecting => {
                self.screen = Screen::Working("Opening your Lumiere workspace…");
                self.focus.focus(window);
            }
            SessionEvent::SignedIn {
                snapshot,
                logout_url,
                notice,
            } => {
                self.screen = Screen::Workspace(snapshot);
                self.ledger = Ledger::Idle;
                self.logout_url = logout_url;
                self.notice = notice;
                self.primary_focus.focus(window);
            }
            SessionEvent::SignedOut(notice) => self.show_signed_out(notice, window),
            SessionEvent::RetryRestore(message) => {
                self.show_signed_out(Some(message), window);
                self.retry_saved_session = true;
            }
            SessionEvent::SignOutComplete { notice, logout_url } => {
                if let Some(url) = logout_url {
                    cx.open_url(url.as_str());
                }
                self.show_signed_out(notice, window);
            }
            SessionEvent::Ledger { scope, result } => {
                if let Ok(service) = &self.service
                    && service.client.is_current(scope)
                {
                    self.ledger = Ledger::Result(result);
                    self.primary_focus.focus(window);
                }
            }
        }
        cx.notify();
    }

    fn show_signed_out(&mut self, notice: Option<String>, window: &mut Window) {
        self.screen = Screen::SignedOut;
        self.notice = notice;
        self.logout_url = None;
        self.retry_saved_session = false;
        self.ledger = Ledger::Idle;
        self.primary_focus.focus(window);
    }

    fn restore(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Ok(service) = self.service.clone() else {
            return;
        };
        self.screen = Screen::Working("Checking your session…");
        self.notice = None;
        self.focus.focus(window);
        self.run(cx, window, |send| async move {
            let _ = send.send(service.restore(None).await).await;
        });
        cx.notify();
    }

    fn sign_in(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Ok(service) = self.service.clone() else {
            return;
        };
        self.notice = None;
        self.retry_saved_session = false;
        self.screen = Screen::Working("Getting a sign-in code…");
        self.focus.focus(window);
        self.run(
            cx,
            window,
            |send| async move { service.sign_in(send).await },
        );
        cx.notify();
    }

    fn cancel(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.screen, Screen::Verify { .. }) {
            self.task = None;
            self.screen = Screen::SignedOut;
            self.primary_focus.focus(window);
            cx.notify();
        }
    }

    fn sign_out(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Ok(service) = self.service.clone() else {
            return;
        };
        service.client.sign_out();
        self.screen = Screen::Working("Closing your Lumiere session…");
        self.notice = None;
        self.focus.focus(window);
        let logout_url = self.logout_url.take();
        self.ledger = Ledger::Idle;
        self.run(cx, window, |send| async move {
            let _ = send.send(service.sign_out(logout_url).await).await;
        });
        cx.notify();
    }

    fn refresh(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        let (Ok(service), Screen::Workspace(snapshot)) = (self.service.clone(), &self.screen)
        else {
            return;
        };
        let logout_url = self.logout_url.clone();
        let notice = self.notice.clone();
        let previous = Some(snapshot.clone());
        self.ledger = Ledger::Idle;
        self.screen = Screen::Working("Refreshing company access…");
        self.focus.focus(window);
        self.run(cx, window, |send| async move {
            let event = match service.client.refresh().await {
                Ok(snapshot) => SessionEvent::SignedIn {
                    snapshot,
                    logout_url,
                    notice,
                },
                Err(ClientError::Unauthenticated) => service.restore(previous).await,
                Err(error) => SessionEvent::SignedOut(Some(error.to_string())),
            };
            let _ = send.send(event).await;
        });
        cx.notify();
    }

    fn load_ledger(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        let (Ok(service), Screen::Workspace(snapshot)) = (self.service.clone(), &self.screen)
        else {
            return;
        };
        let scope = snapshot.scope;
        let previous = Some(snapshot.clone());
        self.ledger = Ledger::Loading;
        self.run(cx, window, |send| async move {
            let event = match service.client.read_ledger_lines(20).await {
                Err(ClientError::Unauthenticated) => {
                    if send.send(SessionEvent::Connecting).await.is_err() {
                        return;
                    }
                    service.restore(previous).await
                }
                result => SessionEvent::Ledger {
                    scope,
                    result: result.map(|rows| rows.data.len()),
                },
            };
            let _ = send.send(event).await;
        });
        cx.notify();
    }

    fn company(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Ok(service) = &self.service {
            match service.client.select_company(id) {
                Ok(snapshot) => {
                    self.task = None;
                    self.ledger = Ledger::Idle;
                    self.screen = Screen::Workspace(snapshot);
                }
                Err(error) => self.notice = Some(error.to_string()),
            }
        }
        cx.notify();
    }

    fn sign_in_card(&self, cx: &Context<Self>) -> Div {
        let card = div()
            .flex()
            .flex_col()
            .gap_3()
            .w_full()
            .max_w(px(448.))
            .rounded_lg()
            .border_1()
            .border_color(rgb(0xd9d5cb))
            .bg(rgb(0xffffff))
            .p_5();
        match &self.screen {
            Screen::SignedOut => card
                .child(heading("Sign in"))
                .when_some(self.service.as_ref().err().cloned(), |card, error| {
                    card.child(div().text_sm().text_color(rgb(0x9b2c25)).child(error))
                })
                .when(self.service.is_ok(), |card| {
                    card.child(
                        button("sign-in", "Continue with email", true)
                            .track_focus(&self.primary_focus)
                            .on_click(cx.listener(Self::sign_in)),
                    )
                })
                .when(self.retry_saved_session, |card| {
                    card.child(
                        button("retry-session", "Retry saved session", false)
                            .tab_index(0)
                            .on_click(cx.listener(Self::restore)),
                    )
                })
                .child(
                    div()
                        .text_sm()
                        .text_color(rgb(0x526071))
                        .child("Access is by invitation. Contact your administrator."),
                ),
            Screen::Working(label) => card.child(heading((*label).to_owned())),
            Screen::Verify { code, url } => {
                let browser_url = url.clone();
                let clipboard_code = code.clone();
                card.child(heading("Sign in in your browser"))
                    .child(
                        div()
                            .text_sm()
                            .child("Open the verification page and enter this code."),
                    )
                    .child(div().text_xl().font_family("monospace").child(code.clone()))
                    .child(
                        button("open-browser", "Open browser", true)
                            .track_focus(&self.primary_focus)
                            .on_click(move |_, _, cx| cx.open_url(&browser_url)),
                    )
                    .child(
                        div().flex().gap_2().flex_wrap().children([
                            button("copy-code", "Copy code", false)
                                .tab_index(0)
                                .on_click(move |_, _, cx| {
                                    cx.write_to_clipboard(ClipboardItem::new_string(
                                        clipboard_code.clone(),
                                    ));
                                }),
                            button("cancel", "Cancel", false).tab_index(0).on_click(
                                cx.listener(|this, _, window, cx| this.cancel(window, cx)),
                            ),
                        ]),
                    )
            }
            Screen::Workspace(_) => card,
        }
        .when_some(self.notice.clone(), |card, message| {
            card.child(div().text_sm().text_color(rgb(0x526071)).child(message))
        })
    }

    fn workspace(&self, snapshot: &SessionSnapshot, cx: &Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap_5()
            .w_full()
            .max_w(px(640.))
            .child(
                div()
                    .flex()
                    .justify_between()
                    .gap_3()
                    .flex_wrap()
                    .children([
                        heading("Workspace"),
                        div().flex().gap_2().children([
                            button("refresh", "Refresh access", false)
                                .track_focus(&self.primary_focus)
                                .on_click(cx.listener(Self::refresh)),
                            button("sign-out", "Sign out", false)
                                .tab_index(0)
                                .on_click(cx.listener(Self::sign_out)),
                        ]),
                    ]),
            )
            .child(div().text_sm().text_color(rgb(0x526071)).child(format!(
                "Organization {} · {}",
                snapshot.organization_id, snapshot.role_name,
            )))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(heading("Company"))
                    .children(
                        snapshot
                            .companies
                            .iter()
                            .enumerate()
                            .map(|(index, company)| {
                                let id = company.id;
                                let selected = snapshot.active_company_id == Some(id);
                                let name = company
                                    .name
                                    .clone()
                                    .unwrap_or_else(|| format!("Company {id}"));
                                let label = if selected {
                                    format!("{name} · Current")
                                } else {
                                    name
                                };
                                button(("company", index), label, selected)
                                    .tab_index(0)
                                    .on_click(
                                        cx.listener(move |this, _, _, cx| this.company(id, cx)),
                                    )
                            }),
                    ),
            )
            .when(snapshot.active_company_id.is_some(), |view| {
                let ledger = div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(heading("General Ledger"));
                view.child(match &self.ledger {
                    Ledger::Loading => ledger.child("Reading journal lines…"),
                    state => {
                        let ledger = ledger.child(
                            button("load-ledger", "Check ledger access", false)
                                .tab_index(0)
                                .on_click(cx.listener(Self::load_ledger)),
                        );
                        match state {
                            Ledger::Result(Ok(0)) => ledger.child("No journal lines returned."),
                            Ledger::Result(Ok(count)) => {
                                ledger.child(format!("{count} journal lines returned."))
                            }
                            Ledger::Result(Err(error)) => ledger.child(error.to_string()),
                            _ => ledger,
                        }
                    }
                })
            })
            .when(snapshot.companies.is_empty(), |view| {
                view.child(div().text_sm().child("Your account has no company access."))
            })
            .when_some(self.notice.clone(), |view, message| {
                view.child(div().text_sm().text_color(rgb(0x526071)).child(message))
            })
    }
}

impl Render for DesktopWindow {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let workspace = match &self.screen {
            Screen::Workspace(snapshot) => self.workspace(snapshot, cx),
            _ => self.sign_in_card(cx),
        };
        div()
            .id("lumiere")
            .key_context("LumiereDesktop")
            .track_focus(&self.focus)
            .on_action(|_: &FocusNext, window, _| window.focus_next())
            .on_action(|_: &FocusPrevious, window, _| window.focus_prev())
            .on_action(cx.listener(|this, _: &CancelSignIn, window, cx| this.cancel(window, cx)))
            .size_full()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .items_center()
            .gap_5()
            .p_6()
            .bg(rgb(0xf7f6f3))
            .text_color(rgb(0x1d2938))
            .when(!matches!(self.screen, Screen::Workspace(_)), |view| {
                view.justify_center()
            })
            .child(div().w_full().text_center().text_2xl().child("Lumiere"))
            .child(workspace)
    }
}

fn heading(label: impl Into<gpui::SharedString>) -> Div {
    div()
        .text_lg()
        .font_weight(gpui::FontWeight::SEMIBOLD)
        .child(label.into())
}

fn button(
    id: impl Into<ElementId>,
    label: impl Into<gpui::SharedString>,
    primary: bool,
) -> Stateful<Div> {
    let (background, foreground, hover) = if primary {
        (0x16625d, 0xffffff, 0x124b48)
    } else {
        (0xffffff, 0x1d2938, 0xf0f0ed)
    };
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .rounded_md()
        .border_2()
        .border_color(rgb(0xd9d5cb))
        .bg(rgb(background))
        .text_color(rgb(foreground))
        .text_sm()
        .px_3()
        .py_2()
        .hover(move |style| style.bg(rgb(hover)))
        .focus(|style| style.border_color(rgb(0x145da0)))
        .child(label.into())
}
