use super::inspection;
use crate::error::ApiError;

/// Limit decoded pixels before giving an image to Chromium. Only PNG and JPEG
/// signatures with bounded dimensions are admitted; SVG, HTML and remote assets never are.
pub(super) fn validate_branding_raster(content_type: &str, bytes: &[u8]) -> Result<(), ApiError> {
    let (width, height) = png_or_jpeg_dimensions(content_type, bytes, false)?;
    if width == 0
        || height == 0
        || width > 4096
        || height > 4096
        || u64::from(width) * u64::from(height) > 4_000_000
    {
        return Err(ApiError::Unprocessable(
            "invoice logo must be a valid PNG or JPEG within 4096px and 4 megapixels".into(),
        ));
    }
    Ok(())
}

pub(super) fn png_or_jpeg_dimensions(
    content_type: &str,
    bytes: &[u8],
    require_jpeg_scan: bool,
) -> Result<(u32, u32), ApiError> {
    match content_type {
        "image/png"
            if bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                && bytes.get(8..16) == Some(&b"\0\0\0\rIHDR"[..])
                && bytes.len() >= 45
                && bytes.ends_with(b"\0\0\0\0IEND\xaeB`\x82") =>
        {
            inspection::validate_static_png(bytes)?;
            let width = bytes
                .get(16..20)
                .and_then(|value| <[u8; 4]>::try_from(value).ok())
                .map(u32::from_be_bytes);
            let height = bytes
                .get(20..24)
                .and_then(|value| <[u8; 4]>::try_from(value).ok())
                .map(u32::from_be_bytes);
            width.zip(height)
        }
        "image/jpeg" if bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9]) => {
            jpeg_dimensions(bytes, require_jpeg_scan)
        }
        _ => None,
    }
    .ok_or_else(|| ApiError::Unprocessable("invalid PNG or JPEG image".into()))
}

pub(super) fn jpeg_dimensions(bytes: &[u8], require_scan: bool) -> Option<(u32, u32)> {
    let mut offset = 2;
    let mut frame = None;
    while offset < bytes.len() {
        if bytes.get(offset) != Some(&0xff) {
            return None;
        }
        while bytes.get(offset) == Some(&0xff) {
            offset += 1;
        }
        let marker = *bytes.get(offset)?;
        offset += 1;
        if marker == 0xd9 {
            return None;
        }
        if matches!(marker, 0x01 | 0xd0..=0xd8) {
            continue;
        }
        let length = u16::from_be_bytes([*bytes.get(offset)?, *bytes.get(offset + 1)?]) as usize;
        if length < 2 {
            return None;
        }
        let segment = bytes.get(offset..offset.checked_add(length)?)?;
        if marker == 0xda {
            // A start-of-scan segment must follow the frame with a component
            // table and leave space for image data before the EOI marker.
            let components = usize::from(*segment.get(2)?);
            if !(1..=4).contains(&components)
                || length != 6 + 2 * components
                || bytes.len() - offset - length <= 2
            {
                return None;
            }
            return frame;
        }
        if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
            if segment.len() < 8 || frame.is_some() {
                return None;
            }
            frame = Some((
                u32::from(u16::from_be_bytes([segment[5], segment[6]])),
                u32::from(u16::from_be_bytes([segment[3], segment[4]])),
            ));
            if !require_scan {
                return frame;
            }
            let components = usize::from(segment[7]);
            if !(1..=4).contains(&components) || length != 8 + 3 * components {
                return None;
            }
        }
        offset += length;
    }
    None
}
