use std::rc::Rc;

use gpui::{
    AnyElement, App, ClickEvent, Div, FocusHandle, IntoElement, KeyBinding, ScrollHandle,
    SharedString, Stateful, Window, actions, div, prelude::*, px, relative, rgb, rgba,
};

actions!(
    lumiere_modal,
    [
        DismissModal,
        NextModalControl,
        PreviousModalControl,
        ScrollModalUp,
        ScrollModalDown
    ]
);

pub(crate) fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("escape", DismissModal, Some("LumiereModal")),
        KeyBinding::new("tab", NextModalControl, Some("LumiereModal")),
        KeyBinding::new("shift-tab", PreviousModalControl, Some("LumiereModal")),
        KeyBinding::new("pageup", ScrollModalUp, Some("LumiereModal")),
        KeyBinding::new("pagedown", ScrollModalDown, Some("LumiereModal")),
    ]);
}

pub(crate) struct ModalState {
    focus: FocusHandle,
    close_focus: FocusHandle,
    return_focus: Option<FocusHandle>,
    scroll: ScrollHandle,
}

impl ModalState {
    pub(crate) fn open(window: &mut Window, cx: &mut App) -> Self {
        let state = Self {
            focus: cx.focus_handle(),
            close_focus: cx.focus_handle(),
            return_focus: window.focused(cx),
            scroll: ScrollHandle::new(),
        };
        state.focus.focus(window);
        state
    }

    pub(crate) fn focus_initial(&self, window: &mut Window, control: Option<&FocusHandle>) {
        control.unwrap_or(&self.close_focus).focus(window);
    }

    pub(crate) fn restore_focus(&self, window: &mut Window) {
        if let Some(focus) = &self.return_focus {
            focus.focus(window);
        }
    }
}

pub(crate) struct ModalViewBuilder {
    title: SharedString,
    description: Option<SharedString>,
    body: Option<AnyElement>,
    footer: Option<AnyElement>,
    controls: Vec<FocusHandle>,
}

impl ModalViewBuilder {
    pub(crate) fn new(title: impl Into<SharedString>) -> Self {
        Self {
            title: title.into(),
            description: None,
            body: None,
            footer: None,
            controls: Vec::new(),
        }
    }

    pub(crate) fn description(mut self, description: impl Into<SharedString>) -> Self {
        self.description = Some(description.into());
        self
    }

    pub(crate) fn body(mut self, body: impl IntoElement) -> Self {
        self.body = Some(body.into_any_element());
        self
    }

    pub(crate) fn footer(mut self, footer: impl IntoElement) -> Self {
        self.footer = Some(footer.into_any_element());
        self
    }

    pub(crate) fn focus_order(mut self, controls: Vec<FocusHandle>) -> Self {
        self.controls = controls;
        self
    }

    /// Add this overlay as the last child of the full-size window root.
    pub(crate) fn build(
        mut self,
        state: &ModalState,
        on_dismiss: impl Fn(&DismissModal, &mut Window, &mut App) + 'static,
    ) -> Stateful<Div> {
        self.controls.push(state.close_focus.clone());
        let next = self.controls.clone();
        let previous = self.controls;
        let on_dismiss = Rc::new(on_dismiss);
        let dismiss_key = on_dismiss.clone();
        let scroll_up = state.scroll.clone();
        let scroll_down = state.scroll.clone();

        div()
            .id("lumiere-modal")
            .absolute()
            .inset_0()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .p_4()
            .bg(rgba(0x14252280))
            .occlude()
            .key_context("LumiereModal")
            .track_focus(&state.focus)
            .on_action(move |event, window, cx| dismiss_key(event, window, cx))
            .on_action(move |_: &NextModalControl, window, _| step(&next, window, false))
            .on_action(move |_: &PreviousModalControl, window, _| step(&previous, window, true))
            .on_action(move |_: &ScrollModalUp, window, _| scroll_page(&scroll_up, window, true))
            .on_action(move |_: &ScrollModalDown, window, _| {
                scroll_page(&scroll_down, window, false)
            })
            .child(
                div()
                    .id("lumiere-modal-panel")
                    .w_full()
                    .max_w(px(680.))
                    .max_h(relative(1.))
                    .bg(rgb(0xffffff))
                    .text_color(rgb(0x21312e))
                    .rounded_lg()
                    .border_1()
                    .border_color(rgb(0xd8dfdc))
                    .shadow_lg()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .flex()
                            .flex_shrink_0()
                            .items_start()
                            .justify_between()
                            .gap_4()
                            .px_5()
                            .pt_5()
                            .pb_3()
                            .child(
                                div()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap_1()
                                    .child(
                                        div()
                                            .text_xl()
                                            .font_weight(gpui::FontWeight::SEMIBOLD)
                                            .child(self.title),
                                    )
                                    .children(self.description.map(|description| {
                                        div().text_sm().text_color(rgb(0x566761)).child(description)
                                    })),
                            )
                            .child(modal_button(
                                "modal-close",
                                "Close",
                                &state.close_focus,
                                ModalButtonStyle::Secondary,
                                false,
                                move |window, cx| on_dismiss(&DismissModal, window, cx),
                            )),
                    )
                    .children(self.body.map(|body| {
                        div()
                            .id("lumiere-modal-body")
                            .min_h(px(0.))
                            .flex_shrink()
                            .overflow_y_scroll()
                            .track_scroll(&state.scroll)
                            .child(div().min_w_0().px_5().py_2().child(body))
                    }))
                    .children(self.footer.map(|footer| {
                        div()
                            .flex_shrink_0()
                            .border_t_1()
                            .border_color(rgb(0xe4e9e7))
                            .px_5()
                            .py_4()
                            .child(footer)
                    })),
            )
    }
}

fn scroll_page(scroll: &ScrollHandle, window: &mut Window, up: bool) {
    let mut offset = scroll.offset();
    let delta = scroll.bounds().size.height * if up { 0.9 } else { -0.9 };
    offset.y = (offset.y + delta).clamp(-scroll.max_offset().height, px(0.));
    scroll.set_offset(offset);
    window.refresh();
}

fn step(controls: &[FocusHandle], window: &mut Window, backwards: bool) {
    let active = controls.iter().position(|focus| focus.is_focused(window));
    let index = match active {
        Some(0) | None if backwards => controls.len() - 1,
        Some(index) if backwards => index - 1,
        Some(index) => (index + 1) % controls.len(),
        None => 0,
    };
    controls[index].focus(window);
}

pub(crate) enum ModalButtonStyle {
    Primary,
    Secondary,
    Destructive,
}

pub(crate) fn modal_button(
    id: impl Into<gpui::ElementId>,
    label: impl Into<SharedString>,
    focus: &FocusHandle,
    style: ModalButtonStyle,
    disabled: bool,
    on_activate: impl Fn(&mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let (background, foreground, hover) = match style {
        ModalButtonStyle::Primary => (0x165e56, 0xffffff, 0x104e47),
        ModalButtonStyle::Secondary => (0xffffff, 0x24352f, 0xf2f6f4),
        ModalButtonStyle::Destructive => (0x9d302e, 0xffffff, 0x852624),
    };
    let button = div()
        .id(id)
        .px_3()
        .py_2()
        .rounded_md()
        .text_sm()
        .font_weight(gpui::FontWeight::MEDIUM)
        .border_1()
        .border_color(rgb(0xd8dfdc))
        .bg(if disabled {
            rgb(0xebefed)
        } else {
            rgb(background)
        })
        .text_color(if disabled {
            rgb(0x62726d)
        } else {
            rgb(foreground)
        })
        .child(label.into());
    if disabled {
        return button;
    }
    button
        .track_focus(focus)
        .focus(|style| style.border_color(rgb(0x287a68)))
        .hover(move |style| style.bg(rgb(hover)).cursor_pointer())
        .on_click(move |_: &ClickEvent, window, cx| on_activate(window, cx))
}
