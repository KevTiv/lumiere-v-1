use gpui::{
    Div, ElementId, FontWeight, IntoElement, SharedString, Stateful, Window, div, prelude::*, px,
    rgb,
};

const BACKGROUND: u32 = 0xf8f7f5;
const SURFACE: u32 = 0xfefdfa;
const SIDEBAR: u32 = 0xf5f3ef;
const INK: u32 = 0x1f2937;
const MUTED: u32 = 0x526071;
const BORDER: u32 = 0xd9d4ca;
const PRIMARY: u32 = 0x16625d;
const PRIMARY_HOVER: u32 = 0x104e49;
const ACTIVE: u32 = 0xe0eeeb;
const HOVER: u32 = 0xefede8;
const FOCUS: u32 = 0x0d746c;

pub(crate) enum ButtonKind {
    Primary,
    Secondary,
}

/// The native finance workspace frame. Page owners supply the actions and their state.
pub(crate) struct PageBuilder {
    title: SharedString,
    context: Option<SharedString>,
    navigation: Div,
    footer: Option<Div>,
    actions: Option<Div>,
    content: Div,
}

impl PageBuilder {
    pub(crate) fn new(title: impl Into<SharedString>) -> Self {
        Self {
            title: title.into(),
            context: None,
            navigation: div().flex().gap_1(),
            footer: None,
            actions: None,
            content: div().flex().flex_col().gap_4(),
        }
    }

    pub(crate) fn context(mut self, text: impl Into<SharedString>) -> Self {
        self.context = Some(text.into());
        self
    }

    pub(crate) fn navigation(mut self, item: impl IntoElement) -> Self {
        self.navigation = self.navigation.child(item);
        self
    }

    pub(crate) fn sidebar_footer(mut self, item: impl IntoElement) -> Self {
        let footer = self.footer.take().unwrap_or_else(|| div().flex().gap_2());
        self.footer = Some(footer.child(item));
        self
    }

    pub(crate) fn action(mut self, item: impl IntoElement) -> Self {
        let actions = self
            .actions
            .take()
            .unwrap_or_else(|| div().flex().flex_wrap().items_center().gap_2());
        self.actions = Some(actions.child(item));
        self
    }

    /// Use for forms and other content with a natural height.
    pub(crate) fn content(mut self, element: impl IntoElement) -> Self {
        self.content = self.content.child(element);
        self
    }

    pub(crate) fn build(self, window: &Window) -> Div {
        let compact = window.viewport_size().width < px(760.);
        let brand = div()
            .text_lg()
            .font_weight(FontWeight::SEMIBOLD)
            .px_2()
            .child("Lumiere");
        let navigation = div()
            .id("finance-workspaces")
            .min_h_0()
            .min_w_0()
            .when(!compact, |element| element.flex_1().overflow_y_scroll())
            .child(
                self.navigation
                    .when(compact, |element| element.flex_wrap())
                    .when(!compact, |element| element.flex_col()),
            );
        let sidebar = div()
            .bg(rgb(SIDEBAR))
            .border_color(rgb(BORDER))
            .flex()
            .flex_col()
            .flex_shrink_0()
            .gap_3()
            .px_4()
            .py_3();
        let sidebar = if compact {
            sidebar
                .w_full()
                .border_b_1()
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(brand)
                        .children(self.footer.map(|footer| footer.flex_wrap())),
                )
                .child(navigation)
        } else {
            sidebar
                .w(px(184.))
                .border_r_1()
                .py_4()
                .child(brand)
                .child(navigation)
                .children(self.footer.map(|footer| {
                    footer
                        .border_t_1()
                        .border_color(rgb(BORDER))
                        .pt_3()
                        .flex_col()
                }))
        };
        let header = div()
            .flex()
            .flex_shrink_0()
            .justify_between()
            .gap_3()
            .flex_wrap()
            .border_b_1()
            .border_color(rgb(BORDER))
            .px_5()
            .py_4()
            .child(
                div()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .pl_3()
                    .border_l_2()
                    .border_color(rgb(PRIMARY))
                    .child(
                        div()
                            .text_2xl()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(self.title.clone()),
                    )
                    .children(
                        self.context
                            .map(|context| div().text_sm().text_color(rgb(MUTED)).child(context)),
                    ),
            )
            .children(self.actions);

        let body = div()
            .id((self.title, 0_usize))
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .px_5()
            .py_4()
            .overflow_y_scroll()
            .child(self.content);

        div()
            .size_full()
            .min_w_0()
            .min_h_0()
            .flex()
            .bg(rgb(BACKGROUND))
            .text_color(rgb(INK))
            .when(compact, |element| element.flex_col())
            .child(sidebar)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .min_h_0()
                    .child(header)
                    .child(body),
            )
    }
}

/// A sidebar item with stable keyboard focus and a visible selected state.
pub(crate) fn nav_item(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    selected: bool,
) -> Stateful<Div> {
    div()
        .id(id)
        .tab_index(0)
        .flex()
        .items_center()
        .min_h(px(36.))
        .px_2()
        .rounded_md()
        .border_1()
        .border_color(gpui::transparent_black())
        .cursor_pointer()
        .text_sm()
        .when(selected, |element| {
            element
                .bg(rgb(ACTIVE))
                .text_color(rgb(PRIMARY))
                .font_weight(FontWeight::SEMIBOLD)
        })
        .when(!selected, |element| {
            element.hover(|style| style.bg(rgb(HOVER)))
        })
        .focus(|style| style.border_color(rgb(FOCUS)))
        .child(label.into())
}

pub(crate) fn page_button(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    kind: ButtonKind,
) -> Stateful<Div> {
    let (background, foreground, border, hover) = match kind {
        ButtonKind::Primary => (PRIMARY, 0xffffff, PRIMARY, PRIMARY_HOVER),
        ButtonKind::Secondary => (SURFACE, INK, BORDER, HOVER),
    };
    div()
        .id(id)
        .tab_index(0)
        .flex()
        .items_center()
        .justify_center()
        .min_h(px(36.))
        .px_3()
        .rounded_md()
        .border_1()
        .cursor_pointer()
        .bg(rgb(background))
        .text_color(rgb(foreground))
        .border_color(rgb(border))
        .text_sm()
        .font_weight(FontWeight::MEDIUM)
        .hover(move |style| style.bg(rgb(hover)))
        .focus(|style| style.border_color(rgb(FOCUS)).underline())
        .child(label.into())
}
