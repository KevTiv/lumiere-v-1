use std::{io::Cursor, sync::Arc};

use gpui::{ObjectFit, RenderImage, SharedString, img, px};
use image::{Frame, ImageFormat, ImageReader, Limits};
use lumiere_desktop_client::documents::{OfficeDocumentPreview, OfficeWordBlock};

use super::*;

const TEXT_PAGE_BYTES: usize = 8_000;
const TABLE_PAGE_ROWS: usize = 25;
const WORD_PAGE_BLOCKS: usize = 12;
const MAX_CSV_ROWS: usize = 200;
const MAX_COLUMNS: usize = 20;
const MAX_CELL_BYTES: usize = 500;
const MAX_IMAGE_DIMENSION: u32 = 4096;
const MAX_IMAGE_PIXELS: u64 = 8_000_000;
const MAX_IMAGE_ALLOCATION: u64 = 64 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Text,
    Csv,
    Image(ImageFormat),
    Word,
    Workbook,
}

impl Format {
    fn from_mime(mime: &str) -> Option<Self> {
        match mime.to_ascii_lowercase().as_str() {
            "text/plain" | "text/markdown" | "application/json" => Some(Self::Text),
            "text/csv" | "application/csv" => Some(Self::Csv),
            "image/png" => Some(Self::Image(ImageFormat::Png)),
            "image/jpeg" => Some(Self::Image(ImageFormat::Jpeg)),
            "image/webp" => Some(Self::Image(ImageFormat::WebP)),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
                Some(Self::Word)
            }
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => {
                Some(Self::Workbook)
            }
            _ => None,
        }
    }

    fn office(self) -> bool {
        matches!(self, Self::Word | Self::Workbook)
    }
}

pub(crate) enum Content {
    Text(Vec<SharedString>),
    Csv {
        rows: Vec<Vec<String>>,
        columns: usize,
        truncated: bool,
    },
    Image(Arc<RenderImage>),
    Office(OfficeDocumentPreview),
}

pub(super) struct DocumentPreview {
    ticket: Uuid,
    file_name: String,
    content: Load<Content>,
    page: usize,
    sheet: usize,
    sheet_form: Option<Form>,
}

impl DesktopWindow {
    fn open_document_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((service, session)) = self.workspace_session() else {
            return;
        };
        let Some(editor) = self.document_editor() else {
            return;
        };
        if editor.transfer.busy() {
            return;
        }
        let Some(selection) = editor.download_selection() else {
            return;
        };
        let Some(format) = Format::from_mime(selection.mime_type) else {
            return;
        };
        let id = editor.id;
        let version = selection.version;
        let file_name = selection.file_name.to_owned();
        let mime = selection.mime_type.to_owned();
        let size = selection.size;
        let ticket = Uuid::new_v4();
        editor.preview = Some(DocumentPreview {
            ticket,
            file_name: file_name.clone(),
            content: Load::Loading,
            page: 0,
            sheet: 0,
            sheet_form: None,
        });
        if let Some(dialog) = &self.workspace.dialog {
            dialog.state.focus_initial(window, dialog.actions.first());
        }
        self.run(cx, window, |send| async move {
            let result = if format.office() {
                match service.client.preview_document_office(id, version).await {
                    Ok(response)
                        if matches!(
                            (&response.data, format),
                            (OfficeDocumentPreview::Word { .. }, Format::Word)
                                | (OfficeDocumentPreview::Workbook { .. }, Format::Workbook),
                        ) =>
                    {
                        Ok(Content::Office(response.data))
                    }
                    Ok(_) => {
                        Err("The file changed. Refresh its details before previewing it.".into())
                    }
                    Err(error) => Err(error.to_string()),
                }
            } else {
                match service.client.download_document(id, version).await {
                    Ok(file)
                        if file.data.file_name == file_name
                            && file.data.mime_type.eq_ignore_ascii_case(&mime)
                            && file.data.bytes.len() as u64 == size =>
                    {
                        tokio::task::spawn_blocking(move || parse_file(format, file.data.bytes))
                            .await
                            .unwrap_or_else(|_| Err("The preview could not be prepared.".into()))
                    }
                    Ok(_) => {
                        Err("The file changed. Refresh its details before previewing it.".into())
                    }
                    Err(error) => Err(error.to_string()),
                }
            };
            send_workspace(
                service,
                session,
                WorkspaceEvent::Documents(DocumentsEvent::Preview { ticket, result }),
                send,
            )
            .await;
        });
        cx.notify();
    }

    pub(super) fn apply_document_preview(
        &mut self,
        ticket: Uuid,
        result: Result<Content, String>,
        cx: &mut Context<Self>,
    ) {
        let Some(preview) = self
            .document_editor()
            .and_then(|editor| editor.preview.as_mut())
        else {
            return;
        };
        if preview.ticket != ticket {
            return;
        }
        if let Ok(Content::Office(OfficeDocumentPreview::Workbook { sheets })) = &result {
            let choices = sheets
                .iter()
                .enumerate()
                .map(|(index, sheet)| SelectOption::new(index.to_string(), sheet.name.clone()))
                .collect();
            preview.sheet_form = Some(
                FormBuilder::new()
                    .field(FormField::select("sheet", "Worksheet", choices).default_value("0"))
                    .build(cx),
            );
        }
        preview.content = Load::from_result(result);
        cx.notify();
    }

    fn close_document_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(dialog) = &mut self.workspace.dialog
            && let DialogBody::Document(editor) = &mut dialog.body
            && let Some(preview) = editor.preview.take()
        {
            if matches!(preview.content, Load::Loading) {
                self.task = None;
            }
            dialog.state.focus_initial(window, dialog.actions.get(3));
            cx.notify();
        }
    }

    fn select_preview_sheet(&mut self, cx: &mut Context<Self>) {
        let Some(preview) = self
            .document_editor()
            .and_then(|editor| editor.preview.as_mut())
        else {
            return;
        };
        let Load::Ready(Content::Office(OfficeDocumentPreview::Workbook { sheets })) =
            &preview.content
        else {
            return;
        };
        let selected = preview
            .sheet_form
            .as_ref()
            .and_then(|form| form.value("sheet", cx))
            .and_then(|value| value.parse::<usize>().ok());
        if let Some(index) = selected.filter(|index| *index < sheets.len()) {
            preview.sheet = index;
            preview.page = 0;
            cx.notify();
        }
    }

    fn change_preview_page(&mut self, direction: isize, cx: &mut Context<Self>) {
        if let Some(preview) = self
            .document_editor()
            .and_then(|editor| editor.preview.as_mut())
        {
            preview.page = preview
                .page
                .saturating_add_signed(direction)
                .min(preview.page_count().saturating_sub(1));
            cx.notify();
        }
    }

    pub(super) fn document_preview_button(
        &self,
        dialog: &Dialog,
        editor: &DocumentEditor,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> Option<Stateful<Div>> {
        let selection = editor.download_selection()?;
        Format::from_mime(selection.mime_type)?;
        let busy = editor.transfer.busy();
        if !busy {
            focus.push(dialog.actions[3].clone());
        }
        let host = cx.entity().downgrade();
        Some(modal_button(
            "preview-document",
            "Preview",
            &dialog.actions[3],
            ModalButtonStyle::Secondary,
            busy,
            move |window, cx| {
                let _ = host.update(cx, |this, cx| this.open_document_preview(window, cx));
            },
        ))
    }

    pub(super) fn document_preview_dialog(
        &self,
        dialog: &Dialog,
        preview: &DocumentPreview,
        focus: &mut Vec<FocusHandle>,
        cx: &Context<Self>,
    ) -> ModalViewBuilder {
        let host = cx.entity().downgrade();
        let back = host.clone();
        let mut footer = div()
            .flex()
            .flex_wrap()
            .gap_2()
            .items_center()
            .child(modal_button(
                "leave-document-preview",
                "File details",
                &dialog.actions[0],
                ModalButtonStyle::Secondary,
                false,
                move |window, cx| {
                    let _ = back.update(cx, |this, cx| this.close_document_preview(window, cx));
                },
            ));
        focus.push(dialog.actions[0].clone());
        let mut body = div().flex().flex_col().gap_3();
        if let Some(form) = &preview.sheet_form {
            focus.splice(..0, form.focus_handles(cx));
            focus.push(dialog.actions[3].clone());
            let host = host.clone();
            body = body.child(form.render(cx, None)).child(modal_button(
                "view-worksheet",
                "Show worksheet",
                &dialog.actions[3],
                ModalButtonStyle::Secondary,
                false,
                move |_, cx| {
                    let _ = host.update(cx, |this, cx| this.select_preview_sheet(cx));
                },
            ));
        }
        body = body.child(match &preview.content {
            Load::Ready(content) => content.render(preview.sheet, preview.page),
            other => load_message(other, "Loading preview…", "Preview unavailable"),
        });
        if matches!(preview.content, Load::Failed(_)) {
            focus.push(dialog.actions[3].clone());
            let retry = host.clone();
            footer = footer.child(modal_button(
                "retry-document-preview",
                "Retry",
                &dialog.actions[3],
                ModalButtonStyle::Primary,
                false,
                move |window, cx| {
                    let _ = retry.update(cx, |this, cx| this.open_document_preview(window, cx));
                },
            ));
        }
        let count = preview.page_count();
        if count > 1 {
            footer = footer.child(
                div()
                    .text_sm()
                    .child(format!("Page {} of {count}", preview.page + 1)),
            );
            for (index, label, direction, enabled) in [
                (1, "Previous", -1, preview.page > 0),
                (2, "Next", 1, preview.page + 1 < count),
            ] {
                if enabled {
                    focus.push(dialog.actions[index].clone());
                }
                let host = host.clone();
                footer = footer.child(modal_button(
                    ("preview-pagination", index),
                    label,
                    &dialog.actions[index],
                    ModalButtonStyle::Secondary,
                    !enabled,
                    move |_, cx| {
                        let _ = host.update(cx, |this, cx| this.change_preview_page(direction, cx));
                    },
                ));
            }
        }
        ModalViewBuilder::new("Preview")
            .description(preview.file_name.clone())
            .body(body)
            .footer(footer)
    }
}

impl DocumentPreview {
    fn page_count(&self) -> usize {
        match &self.content {
            Load::Ready(content) => content.page_count(self.sheet),
            _ => 1,
        }
    }
}

impl Content {
    fn page_count(&self, sheet: usize) -> usize {
        match self {
            Self::Text(pages) => pages.len(),
            Self::Csv { rows, .. } => rows.len().div_ceil(TABLE_PAGE_ROWS),
            Self::Office(OfficeDocumentPreview::Workbook { sheets }) => sheets
                .get(sheet)
                .map_or(0, |sheet| sheet.rows.len().div_ceil(TABLE_PAGE_ROWS)),
            Self::Office(OfficeDocumentPreview::Word { blocks, .. }) => {
                blocks.len().div_ceil(WORD_PAGE_BLOCKS)
            }
            Self::Image(_) => 1,
        }
        .max(1)
    }

    fn render(&self, sheet: usize, page: usize) -> Div {
        match self {
            Self::Text(pages) => {
                let Some(content) = pages.get(page) else {
                    return ViewBuilder::message("No text to display", "");
                };
                div()
                    .min_w_0()
                    .p_3()
                    .bg(rgb(0xf7f6f3))
                    .rounded_md()
                    .font_family("monospace")
                    .text_sm()
                    .whitespace_normal()
                    .child(content.clone())
            }
            Self::Csv {
                rows,
                columns,
                truncated,
            } => table_preview("preview-csv", rows, *columns, page, *truncated),
            Self::Office(OfficeDocumentPreview::Workbook { sheets }) => {
                sheets.get(sheet).map_or_else(
                    || ViewBuilder::message("No worksheets to display", ""),
                    |sheet| {
                        table_preview(
                            "preview-worksheet",
                            &sheet.rows,
                            sheet.columns,
                            page,
                            sheet.truncated,
                        )
                    },
                )
            }
            Self::Office(OfficeDocumentPreview::Word { blocks, truncated }) => div()
                .flex()
                .flex_col()
                .min_w_0()
                .gap_3()
                .when(*truncated, |body| body.child(preview_limit()))
                .children(
                    blocks
                        .iter()
                        .skip(page * WORD_PAGE_BLOCKS)
                        .take(WORD_PAGE_BLOCKS)
                        .enumerate()
                        .map(|(index, block)| match block {
                            OfficeWordBlock::Paragraph { text } => div()
                                .min_w_0()
                                .text_sm()
                                .whitespace_normal()
                                .child(text.clone()),
                            OfficeWordBlock::Table { rows } => {
                                let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
                                preview_grid(("preview-word-table", index), rows, columns, 0)
                            }
                        }),
                )
                .when(blocks.is_empty(), |body| {
                    body.child(ViewBuilder::message("No text to display", ""))
                }),
            Self::Image(image) => div()
                .flex()
                .justify_center()
                .items_center()
                .overflow_hidden()
                .bg(rgb(0xf7f6f3))
                .child(
                    img(image.clone())
                        .w_full()
                        .h(px(420.))
                        .object_fit(ObjectFit::Contain),
                ),
        }
    }
}

fn table_preview(
    id: &'static str,
    rows: &[Vec<String>],
    columns: usize,
    page: usize,
    truncated: bool,
) -> Div {
    let start = page * TABLE_PAGE_ROWS;
    let end = (start + TABLE_PAGE_ROWS).min(rows.len());
    let visible = rows.get(start..end).unwrap_or_default();
    div()
        .flex()
        .flex_col()
        .min_w_0()
        .gap_3()
        .when(truncated, |body| body.child(preview_limit()))
        .child(preview_grid(id, visible, columns, start))
}

fn preview_grid(
    id: impl Into<gpui::ElementId>,
    rows: &[Vec<String>],
    columns: usize,
    offset: usize,
) -> Div {
    let columns = columns.min(MAX_COLUMNS);
    let headers: Vec<_> = std::iter::once(Column::new("#", ColumnKind::Text, 62.))
        .chain((0..columns).map(|column| {
            Column::new(
                ((b'A' + column as u8) as char).to_string(),
                ColumnKind::Text,
                180.,
            )
        }))
        .collect();
    ViewBuilder::new(id, headers)
        .rows(
            rows.iter()
                .enumerate()
                .map(|(row, cells)| {
                    let number = offset + row + 1;
                    ViewRow::new(
                        number as u64,
                        std::iter::once(number.to_string()).chain(
                            (0..columns)
                                .map(|column| cells.get(column).cloned().unwrap_or_default()),
                        ),
                    )
                })
                .collect(),
        )
        .empty("No rows to display.")
        .build_read_only()
}

fn preview_limit() -> Div {
    div()
        .text_sm()
        .text_color(rgb(0x526071))
        .child("Preview shows a limited excerpt.")
}

fn parse_file(format: Format, bytes: Vec<u8>) -> Result<Content, String> {
    match format {
        Format::Text => {
            let text = String::from_utf8(bytes)
                .map_err(|_| "The file could not be read as UTF-8 text.")?;
            Ok(Content::Text(text_pages(
                text.strip_prefix('\u{feff}').unwrap_or(&text),
            )))
        }
        Format::Csv => parse_csv(&bytes),
        Format::Image(format) => render_image(format, &bytes).map(Content::Image),
        _ => Err("This file requires the Office preview service.".into()),
    }
}

fn text_pages(mut text: &str) -> Vec<SharedString> {
    let mut pages = Vec::new();
    while !text.is_empty() {
        let limit = text.floor_char_boundary(text.len().min(TEXT_PAGE_BYTES));
        let end = if limit == text.len() {
            limit
        } else {
            text[..limit]
                .rfind('\n')
                .filter(|position| *position >= limit / 2)
                .map_or(limit, |position| position + 1)
        };
        let (page, rest) = text.split_at(end);
        pages.push(SharedString::from(page.to_owned()));
        text = rest;
    }
    pages
}

fn parse_csv(bytes: &[u8]) -> Result<Content, String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_reader(bytes);
    let mut rows = Vec::new();
    let mut columns = 0;
    let mut truncated = false;
    for record in reader.records() {
        if rows.len() == MAX_CSV_ROWS {
            truncated = true;
            break;
        }
        let record = record.map_err(|_| "The CSV could not be read as UTF-8 records.")?;
        columns = columns.max(record.len().min(MAX_COLUMNS));
        truncated |= record.len() > MAX_COLUMNS;
        rows.push(
            record
                .iter()
                .take(MAX_COLUMNS)
                .map(|cell| {
                    truncated |= cell.len() > MAX_CELL_BYTES;
                    cell[..cell.floor_char_boundary(cell.len().min(MAX_CELL_BYTES))].to_owned()
                })
                .collect(),
        );
    }
    Ok(Content::Csv {
        rows,
        columns,
        truncated,
    })
}

fn render_image(format: ImageFormat, bytes: &[u8]) -> Result<Arc<RenderImage>, String> {
    let make_reader = || {
        let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
        let mut limits = Limits::default();
        limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
        limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
        limits.max_alloc = Some(MAX_IMAGE_ALLOCATION);
        reader.limits(limits);
        reader
    };
    let (width, height) = make_reader()
        .into_dimensions()
        .map_err(|_| "The image could not be read within the preview limits.")?;
    if width == 0
        || height == 0
        || width > MAX_IMAGE_DIMENSION
        || height > MAX_IMAGE_DIMENSION
        || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS
    {
        return Err("The image exceeds the preview dimensions.".into());
    }
    let mut rgba = make_reader()
        .decode()
        .map_err(|_| "The image could not be read within the preview limits.")?
        .into_rgba8();
    for pixel in rgba.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Ok(Arc::new(RenderImage::new([Frame::new(rgba)])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_pages_preserve_exact_utf8() {
        let source = format!("{}\n{}", "é".repeat(4_001), "日本語".repeat(5_000));
        let pages = text_pages(&source);
        assert!(pages.iter().all(|page| page.len() <= TEXT_PAGE_BYTES));
        assert_eq!(
            pages.iter().map(|page| page.as_ref()).collect::<String>(),
            source
        );
    }

    #[test]
    fn preview_csv_preserves_quoted_fields_and_formula_text() {
        let Content::Csv {
            rows,
            columns,
            truncated,
        } = parse_csv(b"item,note\n\"coffee, ground\",\"first\nsecond\"\n=1+1,done\n")
            .expect("CSV")
        else {
            panic!("expected CSV");
        };
        assert_eq!(columns, 2);
        assert!(!truncated);
        assert_eq!(rows[1], ["coffee, ground", "first\nsecond"]);
        assert_eq!(rows[2][0], "=1+1");
    }

    #[test]
    fn image_preview_refuses_bad_source_and_accepts_static_png() {
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(2, 1)
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        let image = render_image(ImageFormat::Png, &png.into_inner()).expect("PNG");
        assert_eq!(image.frame_count(), 1);
        assert_eq!(image.as_bytes(0).expect("frame").len(), 8);
        assert!(render_image(ImageFormat::Jpeg, b"not an image").is_err());

        let mut wide_png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(MAX_IMAGE_DIMENSION + 1, 1)
            .write_to(&mut wide_png, ImageFormat::Png)
            .unwrap();
        assert!(render_image(ImageFormat::Png, &wide_png.into_inner()).is_err());
    }
}
