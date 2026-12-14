//! Pure document export and rendering helpers shared by document routes.

pub(crate) mod csv;
pub(crate) mod financial;
pub(crate) mod invoice;
pub(crate) mod pdf;
pub(crate) mod quotation;
pub(crate) mod xlsx;

pub(crate) fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod tests {
    #[test]
    fn escapes_html_text_and_quoted_attribute_values() {
        assert_eq!(super::escape(""), "");
        assert_eq!(
            super::escape("<é & \"'>&lt;"),
            "&lt;é &amp; &quot;&#39;&gt;&amp;lt;"
        );
    }
}
