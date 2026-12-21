//! Apple iCloud Calendar (CalDAV) self-service connection, credential encryption,
//! and CalDAV principal/calendar-home/calendar discovery.
//!
//! Apple iCloud Calendar does NOT support OAuth 2.0 for third-party CalDAV clients;
//! it requires an Apple ID and an Apple-generated app-specific password over HTTPS Basic Auth.

use crate::{
    auth_password::{decrypt_token, encrypt_token},
    error::ApiError,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::fmt;
use url::Url;

pub const ICLOUD_CALDAV_ENTRY_URL: &str = "https://caldav.icloud.com/";

const PROPFIND_PRINCIPAL_XML: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:current-user-principal/>
  </D:prop>
</D:propfind>"#;

const PROPFIND_CALENDAR_HOME_XML: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <C:calendar-home-set/>
  </D:prop>
</D:propfind>"#;

const PROPFIND_CALENDARS_XML: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <CS:getctag/>
    <C:supported-calendar-component-set/>
  </D:prop>
</D:propfind>"#;

/// Discovered iCloud VEVENT calendar collection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredIcloudCalendar {
    pub calendar_url: String,
    pub display_name: String,
    pub ctag: Option<String>,
}

/// Encrypted-at-rest iCloud CalDAV credentials (Apple ID + app-specific password).
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IcloudCredentials {
    pub apple_id: String,
    pub app_password: String,
    pub calendar_url: String,
    pub calendar_name: String,
    pub time_zone: String,
}

impl fmt::Debug for IcloudCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IcloudCredentials")
            .field("apple_id", &self.apple_id)
            .field("app_password", &"[REDACTED]")
            .field("calendar_url", &self.calendar_url)
            .field("calendar_name", &self.calendar_name)
            .field("time_zone", &self.time_zone)
            .finish()
    }
}

impl IcloudCredentials {
    pub fn new(
        apple_id: impl Into<String>,
        app_password: impl Into<String>,
        calendar_url: impl Into<String>,
        calendar_name: impl Into<String>,
        time_zone: impl Into<String>,
    ) -> Result<Self, ApiError> {
        let apple_id = validate_apple_id(&apple_id.into())?;
        let app_password = validate_app_specific_password(&app_password.into())?;
        let calendar_url = validate_icloud_calendar_url(&calendar_url.into())?;
        let time_zone = validate_time_zone(&time_zone.into())?;
        let calendar_name = sanitize_display_name(&calendar_name.into());
        Ok(Self {
            apple_id,
            app_password,
            calendar_url,
            calendar_name,
            time_zone,
        })
    }

    pub fn encrypt(&self, key: &[u8; 32]) -> Result<String, ApiError> {
        let payload = serde_json::to_string(self).map_err(ApiError::internal)?;
        encrypt_token(key, &payload)
    }

    pub fn decrypt(key: &[u8; 32], ciphertext: &str) -> Result<Self, ApiError> {
        let plain = decrypt_token(key, ciphertext).map_err(|_| ApiError::Unauthorized)?;
        serde_json::from_str(&plain).map_err(|_| ApiError::Unauthorized)
    }
}

pub fn validate_apple_id(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 254
        || trimmed.contains(':')
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
        || !trimmed.contains('@')
    {
        return Err(ApiError::BadRequest(
            "Enter a valid Apple ID email address".into(),
        ));
    }
    let mut parts = trimmed.split('@');
    let local = parts.next().unwrap_or("");
    let domain = parts.next().unwrap_or("");
    if parts.next().is_some() || local.is_empty() || !domain.contains('.') {
        return Err(ApiError::BadRequest(
            "Enter a valid Apple ID email address".into(),
        ));
    }
    Ok(trimmed.to_owned())
}

pub fn validate_app_specific_password(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.len() < 8 || trimmed.len() > 128 || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err(ApiError::BadRequest(
            "Enter a valid Apple app-specific password".into(),
        ));
    }
    Ok(trimmed.to_owned())
}

pub fn validate_time_zone(raw: &str) -> Result<String, ApiError> {
    let trimmed = if raw.trim().is_empty() {
        "UTC"
    } else {
        raw.trim()
    };
    trimmed
        .parse::<chrono_tz::Tz>()
        .map_err(|_| ApiError::BadRequest("Invalid IANA time zone".into()))?;
    Ok(trimmed.to_owned())
}

fn sanitize_display_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    if cleaned.is_empty() {
        "iCloud Calendar".into()
    } else {
        cleaned
    }
}

/// Validates that a CalDAV host belongs strictly to Apple's iCloud CalDAV domain
/// (`caldav.icloud.com` or `p{1..999}-caldav.icloud.com`) with HTTPS and no credentials.
pub fn validate_icloud_caldav_host(url: &Url) -> Result<(), ApiError> {
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(ApiError::BadRequest("Invalid iCloud CalDAV URL".into()));
    }
    let host = url
        .host_str()
        .ok_or_else(|| ApiError::BadRequest("Invalid iCloud CalDAV host".into()))?;
    let valid_host = if host == "caldav.icloud.com" {
        true
    } else if let Some(prefix) = host.strip_suffix("-caldav.icloud.com") {
        if let Some(digits) = prefix.strip_prefix('p') {
            !digits.is_empty() && digits.len() <= 3 && digits.bytes().all(|b| b.is_ascii_digit())
        } else {
            false
        }
    } else {
        false
    };
    if !valid_host {
        return Err(ApiError::BadRequest(
            "iCloud CalDAV URL must target caldav.icloud.com".into(),
        ));
    }
    Ok(())
}

/// Validates a resolved iCloud calendar collection URL (`/{principal}/calendars/{collection}/`).
pub fn validate_icloud_calendar_url(raw: &str) -> Result<String, ApiError> {
    let url = Url::parse(raw.trim())
        .map_err(|_| ApiError::BadRequest("Invalid iCloud calendar collection URL".into()))?;
    validate_icloud_caldav_host(&url)?;
    let path = url.path();
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() != 3
        || !segments[0].bytes().all(|b| b.is_ascii_digit())
        || segments[1] != "calendars"
        || segments[2].is_empty()
        || !segments[2]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-'))
    {
        return Err(ApiError::BadRequest(
            "Invalid iCloud calendar collection path".into(),
        ));
    }
    let normalized = format!(
        "{}/{}/{}/{}/",
        url.origin().ascii_serialization(),
        segments[0],
        segments[1],
        segments[2]
    );
    Ok(normalized)
}

/// Resolves a CalDAV href (absolute or relative) against `base_url` while enforcing
/// the iCloud CalDAV host allowlist to prevent SSRF.
pub fn resolve_icloud_href(base_url: &Url, href: &str) -> Result<Url, ApiError> {
    let trimmed = href.trim();
    if trimmed.is_empty() {
        return Err(ApiError::BadRequest("Empty CalDAV href".into()));
    }
    let resolved = base_url
        .join(trimmed)
        .map_err(|_| ApiError::BadRequest("Malformed CalDAV href".into()))?;
    validate_icloud_caldav_host(&resolved)?;
    Ok(resolved)
}

fn reject_unsafe_xml(xml: &str) -> Result<(), ApiError> {
    let upper = xml.to_ascii_uppercase();
    if upper.contains("<!DOCTYPE") || upper.contains("<!ENTITY") {
        return Err(ApiError::BadRequest(
            "Unsupported XML document type in CalDAV response".into(),
        ));
    }
    Ok(())
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// Extracts the inner XML of the first matching element by local tag name (ignoring namespace prefix).
fn extract_first_element<'a>(xml: &'a str, local_name: &str) -> Option<&'a str> {
    let bytes = xml.as_bytes();
    let mut pos = 0;
    while pos < bytes.len() {
        let rel_open = xml[pos..].find('<')?;
        let open_idx = pos + rel_open;
        let rest = &xml[open_idx + 1..];
        if rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('!') {
            pos = open_idx + 1;
            continue;
        }
        let end_tag = rest.find('>')?;
        let tag_header = &rest[..end_tag];
        let self_closing = tag_header.ends_with('/');
        let tag_name = tag_header
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let tag_local = tag_name.rsplit(':').next().unwrap_or(tag_name);
        let content_start = open_idx + 1 + end_tag + 1;
        if tag_local.eq_ignore_ascii_case(local_name) {
            if self_closing {
                return Some("");
            }
            let close_needle = format!("</{tag_name}>");
            if let Some(close_rel) = xml[content_start..].find(&close_needle) {
                return Some(&xml[content_start..content_start + close_rel]);
            }
            // Fallback: match closing tag with any matching local name.
            let mut search_pos = content_start;
            while let Some(c_rel) = xml[search_pos..].find("</") {
                let c_idx = search_pos + c_rel;
                let after = &xml[c_idx + 2..];
                if let Some(gt) = after.find('>') {
                    let close_name = after[..gt].trim();
                    let close_local = close_name.rsplit(':').next().unwrap_or(close_name);
                    if close_local.eq_ignore_ascii_case(local_name) {
                        return Some(&xml[content_start..c_idx]);
                    }
                    search_pos = c_idx + 2 + gt + 1;
                } else {
                    break;
                }
            }
            return None;
        }
        pos = content_start;
    }
    None
}

/// Extracts all matching `<...response>...</...response>` blocks from a multistatus XML payload.
fn extract_all_elements<'a>(xml: &'a str, local_name: &str) -> Vec<&'a str> {
    let mut results = Vec::new();
    let mut cursor = xml;
    while !cursor.is_empty() {
        let Some(open_rel) = cursor.find('<') else {
            break;
        };
        let rest = &cursor[open_rel + 1..];
        if rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('!') {
            cursor = &cursor[open_rel + 1..];
            continue;
        }
        let Some(gt) = rest.find('>') else {
            break;
        };
        let tag_header = &rest[..gt];
        let self_closing = tag_header.ends_with('/');
        let tag_name = tag_header
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let tag_local = tag_name.rsplit(':').next().unwrap_or(tag_name);
        let content_start = open_rel + 1 + gt + 1;
        if tag_local.eq_ignore_ascii_case(local_name) {
            if self_closing {
                results.push("");
                cursor = &cursor[content_start..];
                continue;
            }
            let mut search_pos = content_start;
            let mut found_end = None;
            while let Some(c_rel) = cursor[search_pos..].find("</") {
                let c_idx = search_pos + c_rel;
                let after = &cursor[c_idx + 2..];
                if let Some(c_gt) = after.find('>') {
                    let close_name = after[..c_gt].trim();
                    let close_local = close_name.rsplit(':').next().unwrap_or(close_name);
                    if close_local.eq_ignore_ascii_case(local_name) {
                        found_end = Some((c_idx, c_idx + 2 + c_gt + 1));
                        break;
                    }
                    search_pos = c_idx + 2 + c_gt + 1;
                } else {
                    break;
                }
            }
            if let Some((body_end, next_pos)) = found_end {
                results.push(&cursor[content_start..body_end]);
                cursor = &cursor[next_pos..];
                continue;
            }
        }
        cursor = &cursor[content_start..];
    }
    results
}

/// Parses `<current-user-principal><href>...</href></current-user-principal>` from a CalDAV PROPFIND.
pub fn parse_current_user_principal_href(xml: &str) -> Result<String, ApiError> {
    reject_unsafe_xml(xml)?;
    let principal = extract_first_element(xml, "current-user-principal")
        .ok_or_else(|| ApiError::Unavailable("iCloud CalDAV principal not found".into()))?;
    let href = extract_first_element(principal, "href")
        .ok_or_else(|| ApiError::Unavailable("iCloud CalDAV principal href missing".into()))?;
    let decoded = decode_xml_entities(href.trim());
    if decoded.is_empty() {
        return Err(ApiError::Unavailable(
            "Empty iCloud CalDAV principal href".into(),
        ));
    }
    Ok(decoded)
}

/// Parses `<calendar-home-set><href>...</href></calendar-home-set>` from a CalDAV PROPFIND.
pub fn parse_calendar_home_href(xml: &str) -> Result<String, ApiError> {
    reject_unsafe_xml(xml)?;
    let home = extract_first_element(xml, "calendar-home-set")
        .ok_or_else(|| ApiError::Unavailable("iCloud CalDAV calendar-home-set not found".into()))?;
    let href = extract_first_element(home, "href")
        .ok_or_else(|| ApiError::Unavailable("iCloud CalDAV home href missing".into()))?;
    let decoded = decode_xml_entities(href.trim());
    if decoded.is_empty() {
        return Err(ApiError::Unavailable(
            "Empty iCloud CalDAV home href".into(),
        ));
    }
    Ok(decoded)
}

/// Parses calendar collections from a `Depth: 1` PROPFIND on `calendar-home-set`,
/// keeping only VEVENT-capable calendar collections on allowlisted iCloud hosts.
pub fn parse_discovered_calendars(
    xml: &str,
    home_url: &Url,
) -> Result<Vec<DiscoveredIcloudCalendar>, ApiError> {
    reject_unsafe_xml(xml)?;
    let mut calendars = Vec::new();
    for response in extract_all_elements(xml, "response") {
        let Some(href_raw) = extract_first_element(response, "href") else {
            continue;
        };
        let Some(resourcetype) = extract_first_element(response, "resourcetype") else {
            continue;
        };
        if extract_first_element(resourcetype, "calendar").is_none() {
            continue;
        }
        // Require VEVENT support when supported-calendar-component-set is present.
        if let Some(comp_set) = extract_first_element(response, "supported-calendar-component-set")
        {
            let upper = comp_set.to_ascii_uppercase();
            if !upper.contains("NAME=\"VEVENT\"") && !upper.contains("NAME='VEVENT'") {
                continue;
            }
        }
        let Ok(resolved) = resolve_icloud_href(home_url, &decode_xml_entities(href_raw.trim()))
        else {
            continue;
        };
        let Ok(calendar_url) = validate_icloud_calendar_url(resolved.as_str()) else {
            continue;
        };
        let display_name = extract_first_element(response, "displayname")
            .map(|s| sanitize_display_name(&decode_xml_entities(s)))
            .unwrap_or_else(|| "iCloud Calendar".into());
        let ctag = extract_first_element(response, "getctag")
            .map(|s| decode_xml_entities(s.trim()))
            .filter(|s| !s.is_empty());
        calendars.push(DiscoveredIcloudCalendar {
            calendar_url,
            display_name,
            ctag,
        });
    }
    Ok(calendars)
}

async fn send_propfind(
    http: &reqwest::Client,
    url: &Url,
    auth_header: &str,
    depth: &str,
    body: &'static str,
) -> Result<String, ApiError> {
    let method = Method::from_bytes(b"PROPFIND")
        .map_err(|_| ApiError::Internal("Invalid HTTP method".into()))?;
    let resp = http
        .request(method, url.clone())
        .header(reqwest::header::AUTHORIZATION, auth_header)
        .header("Depth", depth)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/xml; charset=utf-8",
        )
        .body(body)
        .send()
        .await
        .map_err(|_| ApiError::Unavailable("Unable to reach iCloud CalDAV server".into()))?;
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(ApiError::Unauthorized);
    }
    if status != 207 && !resp.status().is_success() {
        return Err(ApiError::Unavailable(
            "iCloud CalDAV discovery failed".into(),
        ));
    }
    resp.text()
        .await
        .map_err(|_| ApiError::Unavailable("Unable to read iCloud CalDAV response".into()))
}

/// Runs live 3-step CalDAV principal -> calendar-home-set -> calendar collection discovery
/// against iCloud (or an allowlisted entry URL) to verify the Apple ID + app-specific password.
pub async fn discover_icloud_calendars(
    http: &reqwest::Client,
    apple_id: &str,
    app_password: &str,
) -> Result<Vec<DiscoveredIcloudCalendar>, ApiError> {
    let apple_id = validate_apple_id(apple_id)?;
    let app_password = validate_app_specific_password(app_password)?;
    let auth = format!(
        "Basic {}",
        STANDARD.encode(format!("{apple_id}:{app_password}"))
    );
    let entry = Url::parse(ICLOUD_CALDAV_ENTRY_URL)
        .map_err(|_| ApiError::Internal("Invalid iCloud entry URL".into()))?;
    validate_icloud_caldav_host(&entry)?;

    let step1_xml = send_propfind(http, &entry, &auth, "0", PROPFIND_PRINCIPAL_XML).await?;
    let principal_href = parse_current_user_principal_href(&step1_xml)?;
    let principal_url = resolve_icloud_href(&entry, &principal_href)?;

    let step2_xml =
        send_propfind(http, &principal_url, &auth, "0", PROPFIND_CALENDAR_HOME_XML).await?;
    let home_href = parse_calendar_home_href(&step2_xml)?;
    let home_url = resolve_icloud_href(&principal_url, &home_href)?;

    let step3_xml = send_propfind(http, &home_url, &auth, "1", PROPFIND_CALENDARS_XML).await?;
    let calendars = parse_discovered_calendars(&step3_xml, &home_url)?;
    if calendars.is_empty() {
        return Err(ApiError::NotFound(
            "No writable VEVENT calendars were found on this iCloud account".into(),
        ));
    }
    Ok(calendars)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_apple_id_app_password_and_icloud_hosts() {
        assert!(validate_apple_id("alice@icloud.com").is_ok());
        assert!(validate_apple_id("not-an-email").is_err());
        assert!(validate_apple_id("bad:user@icloud.com").is_err());

        let sample = ["test"; 4].join("-");
        assert_eq!(validate_app_specific_password(&sample).unwrap(), sample);
        assert!(validate_app_specific_password("short").is_err());

        assert_eq!(
            validate_icloud_calendar_url("https://p42-caldav.icloud.com/123456/calendars/home")
                .unwrap(),
            "https://p42-caldav.icloud.com/123456/calendars/home/"
        );
        // SSRF / non-iCloud hosts rejected
        assert!(
            validate_icloud_calendar_url("https://evil.example.com/123/calendars/home/").is_err()
        );
        assert!(
            validate_icloud_calendar_url("http://caldav.icloud.com/123/calendars/home/").is_err()
        );
        assert!(validate_icloud_calendar_url(
            "https://p42-caldav.icloud.com:8443/123/calendars/home/"
        )
        .is_err());
    }

    #[test]
    fn parses_three_step_icloud_caldav_discovery_and_filters_vevent_collections() {
        let step1 = r#"<?xml version="1.0" encoding="UTF-8"?>
        <multistatus xmlns="DAV:">
          <response>
            <href>/</href>
            <propstat>
              <prop>
                <current-user-principal><href>/123456789/principal/</href></current-user-principal>
              </prop>
              <status>HTTP/1.1 200 OK</status>
            </propstat>
          </response>
        </multistatus>"#;
        let principal = parse_current_user_principal_href(step1).unwrap();
        assert_eq!(principal, "/123456789/principal/");

        let step2 = r#"<?xml version="1.0" encoding="UTF-8"?>
        <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
          <D:response>
            <D:propstat>
              <D:prop>
                <C:calendar-home-set>
                  <D:href>https://p11-caldav.icloud.com/123456789/calendars/</D:href>
                </C:calendar-home-set>
              </D:prop>
            </D:propstat>
          </D:response>
        </D:multistatus>"#;
        let home_href = parse_calendar_home_href(step2).unwrap();
        let home_url =
            resolve_icloud_href(&Url::parse(ICLOUD_CALDAV_ENTRY_URL).unwrap(), &home_href).unwrap();
        assert_eq!(
            home_url.as_str(),
            "https://p11-caldav.icloud.com/123456789/calendars/"
        );

        let step3 = r#"<?xml version="1.0" encoding="UTF-8"?>
        <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
          <D:response>
            <D:href>/123456789/calendars/home/</D:href>
            <D:propstat>
              <D:prop>
                <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                <D:displayname>Work &amp; Operations</D:displayname>
                <CS:getctag>ctag-101</CS:getctag>
                <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
              </D:prop>
            </D:propstat>
          </D:response>
          <D:response>
            <D:href>/123456789/calendars/reminders/</D:href>
            <D:propstat>
              <D:prop>
                <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                <D:displayname>Reminders Only</D:displayname>
                <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
              </D:prop>
            </D:propstat>
          </D:response>
        </D:multistatus>"#;
        let found = parse_discovered_calendars(step3, &home_url).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(
            found[0],
            DiscoveredIcloudCalendar {
                calendar_url: "https://p11-caldav.icloud.com/123456789/calendars/home/".into(),
                display_name: "Work & Operations".into(),
                ctag: Some("ctag-101".into()),
            }
        );
    }

    #[test]
    fn rejects_doctype_xxe_and_redacts_app_password_in_debug() {
        let evil = "<!DOCTYPE foo [<!ENTITY xxe SYSTEM 'file:///etc/passwd'>]><multistatus/>";
        assert!(parse_current_user_principal_href(evil).is_err());

        let key = [11u8; 32];
        let creds = IcloudCredentials::new(
            "alice@icloud.com",
            "xxxx-yyyy-zzzz-wwww",
            "https://p11-caldav.icloud.com/123456/calendars/home/",
            "Home",
            "Africa/Kigali",
        )
        .unwrap();
        let debug = format!("{creds:?}");
        assert!(!debug.contains("xxxx-yyyy-zzzz-wwww"));
        assert!(debug.contains("[REDACTED]"));

        let enc = creds.encrypt(&key).unwrap();
        assert!(!enc.contains("xxxx-yyyy-zzzz-wwww"));
        let dec = IcloudCredentials::decrypt(&key, &enc).unwrap();
        assert_eq!(dec, creds);
    }
}
