use std::rc::Rc;

use gpui::{
    App, ClickEvent, Div, ElementId, FontWeight, SharedString, Window, div, prelude::*, px, rgb,
};

#[derive(Clone, Copy)]
pub(crate) enum ColumnKind {
    Text,
    Money,
    Date,
    Status,
}

pub(crate) struct Column {
    label: SharedString,
    kind: ColumnKind,
    width: f32,
}

impl Column {
    pub(crate) fn new(label: impl Into<SharedString>, kind: ColumnKind, width: f32) -> Self {
        Self {
            label: label.into(),
            kind,
            width,
        }
    }

    fn cell(&self, value: SharedString, heading: bool) -> Div {
        let text = div()
            .w_full()
            .min_w_0()
            .truncate()
            .when(matches!(self.kind, ColumnKind::Money), |element| {
                element.text_right()
            })
            .child(value);
        let cell = div()
            .w(px(self.width))
            .flex_none()
            .h_full()
            .flex()
            .items_center()
            .px_3()
            .overflow_hidden();

        if !heading && matches!(self.kind, ColumnKind::Status) {
            cell.child(
                div()
                    .max_w_full()
                    .rounded_full()
                    .bg(rgb(0xeaf0ed))
                    .text_color(rgb(0x364c43))
                    .text_xs()
                    .px_2()
                    .py_1()
                    .child(text),
            )
        } else {
            cell.child(text)
        }
    }
}

pub(crate) struct ViewRow {
    id: u64,
    cells: Vec<SharedString>,
}

impl ViewRow {
    pub(crate) fn new(id: u64, cells: impl IntoIterator<Item = impl Into<SharedString>>) -> Self {
        Self {
            id,
            cells: cells.into_iter().map(Into::into).collect(),
        }
    }
}

/// Renders a bounded set of records. Callers own filtering, paging, and selection.
pub(crate) struct ViewBuilder {
    id: ElementId,
    columns: Vec<Column>,
    rows: Vec<ViewRow>,
    selected: Option<u64>,
    empty: SharedString,
}

type OpenRow = dyn Fn(u64, &ClickEvent, &mut Window, &mut App);

impl ViewBuilder {
    pub(crate) fn new(id: impl Into<ElementId>, columns: Vec<Column>) -> Self {
        Self {
            id: id.into(),
            columns,
            rows: Vec::new(),
            selected: None,
            empty: "No records found".into(),
        }
    }

    pub(crate) fn rows(mut self, rows: Vec<ViewRow>) -> Self {
        self.rows = rows;
        self
    }

    pub(crate) fn selected(mut self, id: Option<u64>) -> Self {
        self.selected = id;
        self
    }

    pub(crate) fn empty(mut self, message: impl Into<SharedString>) -> Self {
        self.empty = message.into();
        self
    }

    pub(crate) fn message(title: impl Into<SharedString>, detail: impl Into<SharedString>) -> Div {
        let detail = detail.into();
        surface()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap_2()
            .min_h(px(128.))
            .px_5()
            .py_6()
            .text_center()
            .child(
                div()
                    .text_sm()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title.into()),
            )
            .when(!detail.is_empty(), |element| {
                element.child(div().text_sm().text_color(rgb(0x526071)).child(detail))
            })
    }

    pub(crate) fn build(
        self,
        on_open: impl Fn(u64, &ClickEvent, &mut Window, &mut App) + 'static,
    ) -> Div {
        self.render(Some(Rc::new(on_open)))
    }

    pub(crate) fn build_read_only(self) -> Div {
        self.render(None)
    }

    fn render(self, on_open: Option<Rc<OpenRow>>) -> Div {
        if self.rows.is_empty() {
            return Self::message(self.empty, "");
        }

        let selected = self.selected;
        let width = self.columns.iter().map(|column| column.width).sum::<f32>();
        let header = div()
            .h(px(36.))
            .w_full()
            .flex()
            .flex_none()
            .border_b_1()
            .border_color(rgb(0xdcd9d2))
            .bg(rgb(0xf7f6f3))
            .text_color(rgb(0x526071))
            .text_xs()
            .font_weight(FontWeight::SEMIBOLD)
            .children(
                self.columns
                    .iter()
                    .map(|column| column.cell(column.label.clone(), true)),
            );
        let mut body = div()
            .id("view-rows")
            .w_full()
            .max_h(px(420.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .text_sm()
            .children(self.rows.into_iter().map(|row| {
                let id = row.id;
                let mut values = row.cells.into_iter();

                div()
                    .id(("view-row", id))
                    .w_full()
                    .h(px(38.))
                    .flex()
                    .flex_none()
                    .border_b_1()
                    .border_color(rgb(0xe9e6df))
                    .when(selected == Some(id), |element| element.bg(rgb(0xe8f1ee)))
                    .when_some(on_open.clone(), |element, on_open| {
                        element
                            .tab_index(0)
                            .cursor_pointer()
                            .hover(|style| style.bg(rgb(0xf1f5f2)))
                            .focus(|style| style.bg(rgb(0xe0efea)).border_color(rgb(0x16625d)))
                            .on_click(move |event, window, cx| on_open(id, event, window, cx))
                    })
                    .children(self.columns.iter().map(|column| {
                        column.cell(values.next().unwrap_or_else(|| "—".into()), false)
                    }))
            }));

        body.style().restrict_scroll_to_axis = Some(true);
        let mut viewport = div().id(self.id).w_full().overflow_x_scroll().child(
            div()
                .flex()
                .flex_col()
                .w_full()
                .min_w(px(width))
                .child(header)
                .child(body),
        );
        viewport.style().restrict_scroll_to_axis = Some(true);
        surface().child(viewport)
    }
}

fn surface() -> Div {
    div()
        .w_full()
        .min_w_0()
        .overflow_hidden()
        .rounded_lg()
        .border_1()
        .border_color(rgb(0xdcd9d2))
        .bg(rgb(0xffffff))
}

/// Renders record fields supplied by the owning view inside a page or modal.
pub(crate) struct DetailBuilder {
    columns: u16,
    fields: Vec<(SharedString, SharedString)>,
}

impl DetailBuilder {
    pub(crate) fn new() -> Self {
        Self {
            columns: 1,
            fields: Vec::new(),
        }
    }

    pub(crate) fn columns(mut self, count: u16) -> Self {
        self.columns = count.max(1);
        self
    }

    pub(crate) fn field(
        mut self,
        label: impl Into<SharedString>,
        value: impl Into<SharedString>,
    ) -> Self {
        self.fields.push((label.into(), value.into()));
        self
    }

    pub(crate) fn build(self) -> Div {
        div()
            .w_full()
            .grid()
            .grid_cols(self.columns)
            .gap_x_4()
            .children(self.fields.into_iter().map(|(label, value)| {
                div()
                    .w_full()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .border_b_1()
                    .border_color(rgb(0xe9e6df))
                    .py_2()
                    .child(div().text_xs().text_color(rgb(0x526071)).child(label))
                    .child(div().text_sm().child(value))
            }))
    }
}
