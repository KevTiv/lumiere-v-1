use std::{borrow::Cow, collections::HashMap, ops::Range};

use gpui::{
    App, Bounds, ClipboardItem, ContentMask, Context, CursorStyle, Div, Element, ElementId,
    ElementInputHandler, Entity, EntityInputHandler, FocusHandle, GlobalElementId, KeyBinding,
    LayoutId, MouseButton, MouseDownEvent, PaintQuad, Pixels, Point, ScrollHandle, ShapedLine,
    SharedString, Style, TextRun, UTF16Selection, UnderlineStyle, Window, actions, div, fill,
    point, prelude::*, px, relative, rgb, rgba, size,
};
use unicode_segmentation::UnicodeSegmentation;

use super::modal::DismissModal;

actions!(
    lumiere_form,
    [
        DeletePrevious,
        DeleteNext,
        MoveLeft,
        MoveRight,
        ExtendLeft,
        ExtendRight,
        MoveStart,
        MoveEnd,
        ExtendStart,
        ExtendEnd,
        SelectAll,
        Copy,
        Cut,
        Paste,
        SelectPrevious,
        SelectNext,
        CommitSelect,
    ]
);

pub(crate) fn bind_keys(cx: &mut App) {
    let text = Some("LumiereFormText");
    let select = Some("LumiereFormSelect");
    let system = if cfg!(target_os = "macos") {
        "cmd"
    } else {
        "ctrl"
    };
    cx.bind_keys([
        KeyBinding::new("backspace", DeletePrevious, text),
        KeyBinding::new("delete", DeleteNext, text),
        KeyBinding::new("left", MoveLeft, text),
        KeyBinding::new("right", MoveRight, text),
        KeyBinding::new("shift-left", ExtendLeft, text),
        KeyBinding::new("shift-right", ExtendRight, text),
        KeyBinding::new("home", MoveStart, text),
        KeyBinding::new("end", MoveEnd, text),
        KeyBinding::new("shift-home", ExtendStart, text),
        KeyBinding::new("shift-end", ExtendEnd, text),
        KeyBinding::new(&format!("{system}-a"), SelectAll, text),
        KeyBinding::new(&format!("{system}-c"), Copy, text),
        KeyBinding::new(&format!("{system}-x"), Cut, text),
        KeyBinding::new(&format!("{system}-v"), Paste, text),
        KeyBinding::new("up", SelectPrevious, select),
        KeyBinding::new("down", SelectNext, select),
        KeyBinding::new("enter", CommitSelect, select),
        KeyBinding::new("space", CommitSelect, select),
    ]);
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-left", MoveStart, text),
            KeyBinding::new("cmd-right", MoveEnd, text),
            KeyBinding::new("cmd-shift-left", ExtendStart, text),
            KeyBinding::new("cmd-shift-right", ExtendEnd, text),
        ]);
    }
}

pub(crate) struct SelectOption {
    value: String,
    label: SharedString,
}

impl SelectOption {
    pub(crate) fn new(value: impl Into<String>, label: impl Into<SharedString>) -> Self {
        Self {
            value: value.into(),
            label: label.into(),
        }
    }
}

#[derive(Clone, Copy)]
enum Format {
    Text,
    Decimal,
    Date,
    Select,
}

pub(crate) struct FormField {
    id: &'static str,
    label: SharedString,
    format: Format,
    placeholder: SharedString,
    initial: String,
    required: bool,
    choices: Vec<SelectOption>,
}

impl FormField {
    pub(crate) fn text(id: &'static str, label: impl Into<SharedString>) -> Self {
        Self {
            id,
            label: label.into(),
            format: Format::Text,
            placeholder: "".into(),
            initial: String::new(),
            required: false,
            choices: Vec::new(),
        }
    }

    pub(crate) fn decimal(id: &'static str, label: impl Into<SharedString>) -> Self {
        Self {
            format: Format::Decimal,
            ..Self::text(id, label)
        }
        .placeholder("0.00")
    }

    pub(crate) fn date(id: &'static str, label: impl Into<SharedString>) -> Self {
        Self {
            format: Format::Date,
            ..Self::text(id, label)
        }
        .placeholder("YYYY-MM-DD")
    }

    pub(crate) fn select(
        id: &'static str,
        label: impl Into<SharedString>,
        choices: Vec<SelectOption>,
    ) -> Self {
        Self {
            format: Format::Select,
            choices,
            ..Self::text(id, label)
        }
        .placeholder("Select…")
    }

    pub(crate) fn placeholder(mut self, placeholder: impl Into<SharedString>) -> Self {
        self.placeholder = placeholder.into();
        self
    }

    pub(crate) fn default_value(mut self, value: impl Into<String>) -> Self {
        self.initial = value.into();
        self
    }

    pub(crate) fn required(mut self) -> Self {
        self.required = true;
        self
    }
}

#[derive(Default)]
pub(crate) struct FormErrors(HashMap<&'static str, SharedString>);

impl FormErrors {
    pub(crate) fn set(&mut self, field: &'static str, message: impl Into<SharedString>) {
        self.0.insert(field, message.into());
    }
}

pub(crate) struct FormValues(HashMap<&'static str, String>);

impl FormValues {
    pub(crate) fn get(&self, field: &str) -> Option<&str> {
        self.0.get(field).map(String::as_str)
    }
}

pub(crate) struct FormBuilder(Vec<FormField>);

impl FormBuilder {
    pub(crate) fn new() -> Self {
        Self(Vec::new())
    }

    pub(crate) fn field(mut self, field: FormField) -> Self {
        self.0.push(field);
        self
    }

    pub(crate) fn build(self, cx: &mut App) -> Form {
        let fields = self
            .0
            .into_iter()
            .map(|field| {
                let control = match field.format {
                    Format::Select => {
                        let active = field
                            .choices
                            .iter()
                            .position(|choice| choice.value == field.initial);
                        Control::Select(cx.new(|cx| ChoiceEntry {
                            focus: cx.focus_handle(),
                            placeholder: field.placeholder,
                            choices: field.choices,
                            active,
                            open: false,
                            highlighted: 0,
                            scroll: ScrollHandle::new(),
                        }))
                    }
                    _ => Control::Text(
                        cx.new(|cx| TextEntry::new(field.initial, field.placeholder, cx)),
                    ),
                };
                FieldView {
                    id: field.id,
                    label: field.label,
                    format: field.format,
                    required: field.required,
                    control,
                }
            })
            .collect();
        Form { fields }
    }
}

enum Control {
    Text(Entity<TextEntry>),
    Select(Entity<ChoiceEntry>),
}

struct FieldView {
    id: &'static str,
    label: SharedString,
    format: Format,
    required: bool,
    control: Control,
}

impl FieldView {
    fn value<'a>(&'a self, cx: &'a App) -> &'a str {
        match &self.control {
            Control::Text(entity) => entity.read(cx).value.as_str(),
            Control::Select(entity) => entity.read(cx).value(),
        }
    }

    fn focus(&self, cx: &App) -> FocusHandle {
        match &self.control {
            Control::Text(entity) => entity.read(cx).focus.clone(),
            Control::Select(entity) => entity.read(cx).focus.clone(),
        }
    }
}

pub(crate) struct Form {
    fields: Vec<FieldView>,
}

impl Form {
    pub(crate) fn render(&self, cx: &App, errors: Option<&FormErrors>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap_3()
            .children(self.fields.iter().map(|field| {
                let error = errors.and_then(|errors| errors.0.get(field.id));
                let handle = field.focus(cx);
                let label = if field.required {
                    format!("{} *", field.label).into()
                } else {
                    field.label.clone()
                };
                let control = match &field.control {
                    Control::Text(entity) => entity.clone().into_any_element(),
                    Control::Select(entity) => entity.clone().into_any_element(),
                };
                div()
                    .id(field.id)
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .id("label")
                            .text_sm()
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .on_click(move |_, window, _| handle.focus(window))
                            .child(label),
                    )
                    .child(control)
                    .children(error.map(|message| {
                        div()
                            .text_sm()
                            .text_color(rgb(0x9d302e))
                            .child(message.clone())
                    }))
            }))
    }

    pub(crate) fn values(&self, cx: &App) -> Result<FormValues, FormErrors> {
        let mut errors = FormErrors::default();
        let mut values = HashMap::with_capacity(self.fields.len());
        for field in &self.fields {
            let raw = field.value(cx);
            let trimmed = raw.trim();
            if trimmed.is_empty() && field.required {
                errors.set(field.id, format!("{} is required", field.label));
            } else if !trimmed.is_empty() {
                match field.format {
                    Format::Decimal if !valid_decimal(trimmed) => {
                        errors.set(field.id, "Enter a decimal amount, such as 12.50");
                    }
                    Format::Date if !valid_date(trimmed) => {
                        errors.set(field.id, "Enter a calendar date in YYYY-MM-DD format");
                    }
                    _ => {}
                }
            }
            let value = match field.format {
                Format::Date | Format::Decimal => trimmed,
                _ => raw,
            };
            values.insert(field.id, value.to_owned());
        }
        if errors.0.is_empty() {
            Ok(FormValues(values))
        } else {
            Err(errors)
        }
    }

    pub(crate) fn value(&self, id: &str, cx: &App) -> Option<String> {
        self.fields
            .iter()
            .find(|field| field.id == id)
            .map(|field| field.value(cx).to_owned())
    }

    pub(crate) fn focus_handles(&self, cx: &App) -> Vec<FocusHandle> {
        self.fields.iter().map(|field| field.focus(cx)).collect()
    }
}

fn valid_decimal(value: &str) -> bool {
    let unsigned = value.strip_prefix(['-', '+']).unwrap_or(value);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    !whole.is_empty()
        && whole.bytes().all(|byte| byte.is_ascii_digit())
        && (!unsigned.contains('.') || !fraction.is_empty())
        && fraction.bytes().all(|byte| byte.is_ascii_digit())
}

fn valid_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[..4]
            .iter()
            .chain(&bytes[5..7])
            .chain(&bytes[8..])
            .all(u8::is_ascii_digit)
    {
        return false;
    }
    let parse = |digits: &[u8]| {
        digits
            .iter()
            .fold(0_u16, |n, digit| n * 10 + u16::from(digit - b'0'))
    };
    let year = parse(&bytes[..4]);
    let month = parse(&bytes[5..7]);
    let day = parse(&bytes[8..]);
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let last_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    year != 0 && (1..=last_day).contains(&day)
}

struct ChoiceEntry {
    focus: FocusHandle,
    placeholder: SharedString,
    choices: Vec<SelectOption>,
    active: Option<usize>,
    open: bool,
    highlighted: usize,
    scroll: ScrollHandle,
}

impl ChoiceEntry {
    fn value(&self) -> &str {
        self.active
            .and_then(|index| self.choices.get(index))
            .map_or("", |item| &item.value)
    }

    fn open(&mut self, cx: &mut Context<Self>) {
        if !self.choices.is_empty() {
            self.open = true;
            self.highlighted = self.active.unwrap_or_default();
            self.scroll.scroll_to_item(self.highlighted);
            cx.notify();
        }
    }

    fn commit(&mut self, index: usize, cx: &mut Context<Self>) {
        self.active = Some(index);
        self.open = false;
        cx.notify();
    }

    fn step(&mut self, previous: bool, cx: &mut Context<Self>) {
        if !self.open {
            self.open(cx);
            return;
        }
        self.highlighted = if previous {
            self.highlighted.saturating_sub(1)
        } else {
            (self.highlighted + 1).min(self.choices.len() - 1)
        };
        self.scroll.scroll_to_item(self.highlighted);
        cx.notify();
    }
}

impl Render for ChoiceEntry {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.focus.is_focused(window) {
            self.open = false;
        }
        let label = self.active.map(|index| self.choices[index].label.clone());
        div()
            .id("choice")
            .flex()
            .flex_col()
            .key_context("LumiereFormSelect")
            .track_focus(&self.focus)
            .on_action(cx.listener(|this, _: &SelectPrevious, _, cx| this.step(true, cx)))
            .on_action(cx.listener(|this, _: &SelectNext, _, cx| this.step(false, cx)))
            .on_action(cx.listener(|this, _: &CommitSelect, _, cx| {
                if this.open {
                    this.commit(this.highlighted, cx);
                } else {
                    this.open(cx);
                }
            }))
            .on_action(cx.listener(|this, _: &DismissModal, _, cx| {
                if this.open {
                    this.open = false;
                    cx.notify();
                } else {
                    cx.propagate();
                }
            }))
            .child(
                div()
                    .id("choice-trigger")
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .px_3()
                    .py_2()
                    .rounded_md()
                    .border_1()
                    .border_color(if self.focus.is_focused(window) {
                        rgb(0x287a68)
                    } else {
                        rgb(0xcfdad6)
                    })
                    .text_color(if label.is_some() {
                        rgb(0x21312e)
                    } else {
                        rgb(0x687972)
                    })
                    .child(label.unwrap_or_else(|| self.placeholder.clone()))
                    .child(if self.open { "▴" } else { "▾" })
                    .hover(|style| style.bg(rgb(0xf6f9f8)).cursor_pointer())
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.focus.focus(window);
                        if this.open {
                            this.open = false;
                            cx.notify();
                        } else {
                            this.open(cx);
                        }
                    })),
            )
            .when(self.open, |entry| {
                entry.child(
                    div()
                        .id("choice-options")
                        .mt_1()
                        .rounded_md()
                        .bg(rgb(0xf9fbfa))
                        .border_1()
                        .border_color(rgb(0xd8dfdc))
                        .max_h(px(180.))
                        .overflow_y_scroll()
                        .track_scroll(&self.scroll)
                        .children(self.choices.iter().enumerate().map(|(index, choice)| {
                            div()
                                .id(("option", index))
                                .px_3()
                                .py_2()
                                .flex()
                                .justify_between()
                                .gap_2()
                                .child(choice.label.clone())
                                .when(self.active == Some(index), |row| row.child("✓"))
                                .when(index == self.highlighted, |row| row.bg(rgb(0xddeee8)))
                                .hover(|style| style.bg(rgb(0xe4f0eb)).cursor_pointer())
                                .on_click(cx.listener(move |this, _, _, cx| this.commit(index, cx)))
                        })),
                )
            })
    }
}

struct TextEntry {
    focus: FocusHandle,
    placeholder: SharedString,
    value: String,
    anchor: usize,
    caret: usize,
    marked: Option<Range<usize>>,
    selecting: bool,
    measured: Option<MeasuredText>,
}

impl TextEntry {
    fn new(value: String, placeholder: SharedString, cx: &mut Context<Self>) -> Self {
        let value = single_line(&value).into_owned();
        let caret = value.len();
        Self {
            focus: cx.focus_handle(),
            placeholder,
            value,
            anchor: caret,
            caret,
            marked: None,
            selecting: false,
            measured: None,
        }
    }

    fn selection(&self) -> Range<usize> {
        ordered_range(self.anchor, self.caret)
    }

    fn place(&mut self, position: usize, extend: bool, cx: &mut Context<Self>) {
        self.caret = position;
        if !extend {
            self.anchor = position;
        }
        cx.notify();
    }

    fn move_by_cluster(&mut self, right: bool, extend: bool, cx: &mut Context<Self>) {
        let range = self.selection();
        let position = if !extend && !range.is_empty() {
            if right { range.end } else { range.start }
        } else {
            adjacent_cluster(&self.value, self.caret, right)
        };
        self.place(position, extend, cx);
    }

    fn delete_by_cluster(&mut self, right: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.selection().is_empty() && self.marked.is_none() {
            self.anchor = adjacent_cluster(&self.value, self.caret, right);
        }
        self.replace_text_in_range(None, "", window, cx);
    }

    fn copy(&self, cx: &mut Context<Self>) {
        let range = self.selection();
        if !range.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(self.value[range].to_owned()));
        }
    }

    fn point_index(&self, point: Point<Pixels>) -> usize {
        let Some(measured) = self.measured.as_ref() else {
            return 0;
        };
        if self.value.is_empty() {
            return 0;
        }
        let x = point.x - measured.bounds.origin.x + measured.scroll;
        let index = measured.line.closest_index_for_x(x);
        if index >= self.value.len() {
            return self.value.len();
        }
        if self
            .value
            .grapheme_indices(true)
            .any(|(start, _)| start == index)
        {
            index
        } else {
            let left = adjacent_cluster(&self.value, index, false);
            let right = adjacent_cluster(&self.value, index, true);
            if (measured.line.x_for_index(left) - x).abs()
                <= (measured.line.x_for_index(right) - x).abs()
            {
                left
            } else {
                right
            }
        }
    }

    fn on_mouse_down(
        &mut self,
        event: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.focus.focus(window);
        self.selecting = true;
        self.place(self.point_index(event.position), event.modifiers.shift, cx);
    }

    fn replace(&mut self, range_utf16: Option<Range<usize>>, new_text: &str) -> Range<usize> {
        let range = range_utf16
            .map(|range| utf16_range(&self.value, range))
            .or_else(|| self.marked.take())
            .unwrap_or_else(|| self.selection());
        let inserted = range.start..range.start + new_text.len();
        self.value.replace_range(range, new_text);
        self.anchor = inserted.end;
        self.caret = inserted.end;
        self.marked = None;
        inserted
    }
}

impl Render for TextEntry {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("text-entry")
            .key_context("LumiereFormText")
            .track_focus(&self.focus)
            .cursor(CursorStyle::IBeam)
            .px_3()
            .py_2()
            .rounded_md()
            .border_1()
            .line_height(px(22.))
            .text_sm()
            .border_color(if self.focus.is_focused(window) {
                rgb(0x287a68)
            } else {
                rgb(0xcfdad6)
            })
            .on_action(
                cx.listener(|this, _: &MoveLeft, _, cx| this.move_by_cluster(false, false, cx)),
            )
            .on_action(
                cx.listener(|this, _: &MoveRight, _, cx| this.move_by_cluster(true, false, cx)),
            )
            .on_action(
                cx.listener(|this, _: &ExtendLeft, _, cx| this.move_by_cluster(false, true, cx)),
            )
            .on_action(
                cx.listener(|this, _: &ExtendRight, _, cx| this.move_by_cluster(true, true, cx)),
            )
            .on_action(cx.listener(|this, _: &MoveStart, _, cx| this.place(0, false, cx)))
            .on_action(
                cx.listener(|this, _: &MoveEnd, _, cx| this.place(this.value.len(), false, cx)),
            )
            .on_action(cx.listener(|this, _: &ExtendStart, _, cx| this.place(0, true, cx)))
            .on_action(
                cx.listener(|this, _: &ExtendEnd, _, cx| this.place(this.value.len(), true, cx)),
            )
            .on_action(cx.listener(|this, _: &SelectAll, _, cx| {
                this.anchor = 0;
                this.place(this.value.len(), true, cx);
            }))
            .on_action(cx.listener(|this, _: &DeletePrevious, window, cx| {
                this.delete_by_cluster(false, window, cx)
            }))
            .on_action(cx.listener(|this, _: &DeleteNext, window, cx| {
                this.delete_by_cluster(true, window, cx)
            }))
            .on_action(cx.listener(|this, _: &Copy, _, cx| this.copy(cx)))
            .on_action(cx.listener(|this, _: &Cut, window, cx| {
                if !this.selection().is_empty() {
                    this.copy(cx);
                    this.replace_text_in_range(None, "", window, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &Paste, window, cx| {
                if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                    this.replace_text_in_range(None, &text, window, cx);
                }
            }))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, _| this.selecting = false),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|this, _, _, _| this.selecting = false),
            )
            .on_mouse_move(cx.listener(|this, event: &gpui::MouseMoveEvent, _, cx| {
                if this.selecting {
                    this.place(this.point_index(event.position), true, cx);
                }
            }))
            .child(TextSurface(cx.entity()))
    }
}

impl EntityInputHandler for TextEntry {
    fn text_for_range(
        &mut self,
        range_utf16: Range<usize>,
        actual_range: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let range = utf16_range(&self.value, range_utf16);
        *actual_range = Some(to_utf16_range(&self.value, range.clone()));
        Some(self.value[range].to_owned())
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: to_utf16_range(&self.value, self.selection()),
            reversed: self.caret < self.anchor,
        })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked
            .clone()
            .map(|range| to_utf16_range(&self.value, range))
    }

    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        cx.notify();
    }

    fn replace_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.replace(range_utf16, &single_line(new_text));
        window.invalidate_character_coordinates();
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        selection_utf16: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let new_text = single_line(new_text);
        let inserted = self.replace(range_utf16, &new_text);
        if let Some(range) = selection_utf16 {
            self.anchor = inserted.start + utf8_offset(&new_text, range.start);
            self.caret = inserted.start + utf8_offset(&new_text, range.end);
        }
        if !inserted.is_empty() {
            self.marked = Some(inserted);
        }
        window.invalidate_character_coordinates();
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        range_utf16: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        Some(
            self.measured
                .as_ref()?
                .range_bounds(utf16_range(&self.value, range_utf16)),
        )
    }

    fn character_index_for_point(
        &mut self,
        position: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        self.measured.as_ref()?.bounds.localize(&position)?;
        Some(
            self.value[..self.point_index(position)]
                .encode_utf16()
                .count(),
        )
    }
}

fn ordered_range(start: usize, end: usize) -> Range<usize> {
    start.min(end)..start.max(end)
}

fn single_line(text: &str) -> Cow<'_, str> {
    if text.contains(['\n', '\r']) {
        Cow::Owned(text.replace(['\n', '\r'], " "))
    } else {
        Cow::Borrowed(text)
    }
}

fn adjacent_cluster(text: &str, position: usize, right: bool) -> usize {
    if right {
        text.grapheme_indices(true)
            .find(|(index, _)| *index > position)
            .map_or(text.len(), |(index, _)| index)
    } else {
        text.grapheme_indices(true)
            .rev()
            .find(|(index, _)| *index < position)
            .map_or(0, |(index, _)| index)
    }
}

fn utf8_offset(text: &str, utf16_offset: usize) -> usize {
    let mut consumed = 0;
    for (index, ch) in text.char_indices() {
        consumed += ch.len_utf16();
        if consumed > utf16_offset {
            return index;
        }
    }
    text.len()
}

fn utf16_range(text: &str, range: Range<usize>) -> Range<usize> {
    ordered_range(utf8_offset(text, range.start), utf8_offset(text, range.end))
}

fn to_utf16_range(text: &str, range: Range<usize>) -> Range<usize> {
    text[..range.start].encode_utf16().count()..text[..range.end].encode_utf16().count()
}

struct MeasuredText {
    line: ShapedLine,
    bounds: Bounds<Pixels>,
    scroll: Pixels,
}

impl MeasuredText {
    fn range_bounds(&self, range: Range<usize>) -> Bounds<Pixels> {
        let start = self.line.x_for_index(range.start) - self.scroll;
        let end = self.line.x_for_index(range.end) - self.scroll;
        Bounds::new(
            point(self.bounds.left() + start.min(end), self.bounds.top()),
            size((end - start).abs().max(px(1.)), self.bounds.size.height),
        )
    }
}

struct TextSurface(Entity<TextEntry>);

impl IntoElement for TextSurface {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl Element for TextSurface {
    type RequestLayoutState = ();
    type PrepaintState = Option<(MeasuredText, Option<PaintQuad>)>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        style.size.height = window.line_height().into();
        (window.request_layout(style, [], cx), ())
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let entry = self.0.read(cx);
        let style = window.text_style();
        let display = if entry.value.is_empty() {
            entry.placeholder.clone()
        } else {
            entry.value.clone().into()
        };
        let text_style = TextRun {
            len: display.len(),
            font: style.font(),
            color: if entry.value.is_empty() {
                rgb(0x687972).into()
            } else {
                style.color
            },
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        let runs = if let Some(marked) = &entry.marked {
            vec![
                TextRun {
                    len: marked.start,
                    ..text_style.clone()
                },
                TextRun {
                    len: marked.len(),
                    underline: Some(UnderlineStyle {
                        color: Some(text_style.color),
                        thickness: px(1.),
                        wavy: false,
                    }),
                    ..text_style.clone()
                },
                TextRun {
                    len: display.len() - marked.end,
                    ..text_style
                },
            ]
            .into_iter()
            .filter(|run| run.len > 0)
            .collect()
        } else {
            vec![text_style]
        };
        let line = window.text_system().shape_line(
            display,
            style.font_size.to_pixels(window.rem_size()),
            &runs,
            None,
        );
        let caret = line.x_for_index(entry.caret);
        let scroll = if entry.value.is_empty() {
            px(0.)
        } else {
            let viewport = (bounds.size.width - px(2.)).max(px(0.));
            let prior = entry
                .measured
                .as_ref()
                .map_or(px(0.), |position| position.scroll);
            prior
                .max(caret - viewport)
                .min(caret)
                .min((line.width - viewport).max(px(0.)))
        };
        let measured = MeasuredText {
            line,
            bounds,
            scroll,
        };
        let selection = entry.selection();
        let decoration = entry.focus.is_focused(window).then(|| {
            let color = if selection.is_empty() {
                rgba(0x287a68ff)
            } else {
                rgba(0x287a6844)
            };
            fill(measured.range_bounds(selection), color)
        });
        Some((measured, decoration))
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let Some((measured, decoration)) = prepaint.take() else {
            return;
        };
        let focus = self.0.read(cx).focus.clone();
        window.handle_input(&focus, ElementInputHandler::new(bounds, self.0.clone()), cx);
        let line_height = window.line_height();
        window.with_content_mask(Some(ContentMask { bounds }), |window| {
            if let Some(decoration) = decoration {
                window.paint_quad(decoration);
            }
            let origin = point(bounds.left() - measured.scroll, bounds.top());
            let _ = measured.line.paint(origin, line_height, window, cx);
        });
        self.0
            .update(cx, |entry, _| entry.measured = Some(measured));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_exact_decimal_and_calendar_formats() {
        for value in ["0", "12.5000", "-12.50", "9007199254740993.01"] {
            assert!(valid_decimal(value), "{value}");
        }
        for value in ["", "NaN", "1e9", "2,500", ".", "4.", "12.50.5", "①"] {
            assert!(!valid_decimal(value), "{value}");
        }
        for value in ["2024-02-29", "2000-02-29", "2026-12-06"] {
            assert!(valid_date(value), "{value}");
        }
        for value in [
            "1900-02-29",
            "2026-02-29",
            "2026-04-31",
            "2026-8-16",
            "0000-01-01",
        ] {
            assert!(!valid_date(value), "{value}");
        }
    }

    #[test]
    fn keeps_keyboard_boundaries_and_platform_selection_unicode_safe() {
        let text = "e\u{301}👩🏾‍💻定";
        assert_eq!(adjacent_cluster(text, 0, true), "e\u{301}".len());
        assert_eq!(
            adjacent_cluster(text, text.len(), false),
            text.len() - "定".len()
        );
        assert_eq!(utf16_range("a😀b", 1..3), 1..5);
        assert_eq!(to_utf16_range("a😀b", 1..5), 1..3);
        assert_eq!(utf8_offset("a😀b", 2), 1);
        assert_eq!(single_line("a\r\nb"), "a  b");
    }
}
