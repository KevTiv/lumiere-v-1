//! Decides which pages may load inside the app and which go to the system browser.

use url::{Host, Url};

/// What to do with a page the WebView wants to load.
#[derive(Debug, PartialEq, Eq)]
pub enum Destination {
    /// Load it in an app window.
    InApp,
    /// Hand it to the system browser or mail client.
    External,
    /// Refuse it.
    Blocked,
}

/// The hosted ERP and any sign-in pages allowed to load inside the app.
#[derive(Debug, Clone)]
pub struct Navigation {
    app_url: Url,
    sign_in_urls: Vec<Url>,
}

impl Navigation {
    /// Parses the ERP address and a comma-separated list of sign-in origins.
    pub fn new(app_url: &str, sign_in_origins: &str) -> Result<Self, String> {
        let sign_in_urls = sign_in_origins
            .split(',')
            .map(str::trim)
            .filter(|origin| !origin.is_empty())
            .map(parse_trusted_url)
            .collect::<Result<_, _>>()?;
        Ok(Self {
            app_url: parse_trusted_url(app_url)?,
            sign_in_urls,
        })
    }

    pub fn app_url(&self) -> &Url {
        &self.app_url
    }

    pub fn is_app_origin(&self, url: &Url) -> bool {
        url.origin() == self.app_url.origin()
    }

    pub fn classify(&self, url: &Url) -> Destination {
        // `blob:` URLs report the origin of the page that created them.
        if self.is_app_origin(url)
            || self.sign_in_urls.iter().any(|sign_in| sign_in.origin() == url.origin())
            || is_shell_page(url)
            || matches!(url.as_str(), "about:blank" | "about:srcdoc")
            // Exports download from `data:` links. These pages get no origin, so no commands.
            || url.scheme() == "data"
        {
            return Destination::InApp;
        }
        match url.scheme() {
            "http" | "https" | "mailto" | "tel" => Destination::External,
            _ => Destination::Blocked,
        }
    }
}

/// The bundled start page: `tauri://localhost`, or `http://tauri.localhost` on Windows.
fn is_shell_page(url: &Url) -> bool {
    if cfg!(windows) {
        url.scheme() == "http" && url.host_str() == Some("tauri.localhost")
    } else {
        url.scheme() == "tauri" && url.host_str() == Some("localhost")
    }
}

/// Requires HTTPS, except on this machine, because sessions travel in cookies.
fn parse_trusted_url(value: &str) -> Result<Url, String> {
    let url =
        Url::parse(value).map_err(|error| format!("{value:?} is not a valid URL: {error}"))?;
    let is_loopback = match url.host() {
        Some(Host::Domain(domain)) => domain == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    match url.scheme() {
        "https" => Ok(url),
        "http" if is_loopback => Ok(url),
        _ => Err(format!(
            "{value:?} must use https (http is allowed only for localhost)"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn classify(url: &str) -> Destination {
        Navigation::new("https://erp.example.com", "https://login.example.net")
            .expect("valid configuration")
            .classify(&Url::parse(url).expect("valid test URL"))
    }

    #[test]
    fn keeps_the_erp_and_sign_in_pages_in_the_app() {
        for url in [
            "https://erp.example.com/sales?tab=orders",
            "https://erp.example.com:443/",
            "https://login.example.net/authorize",
            "blob:https://erp.example.com/6c1f",
            "about:blank",
            "about:srcdoc",
            "data:text/csv,a",
        ] {
            assert_eq!(classify(url), Destination::InApp, "{url}");
        }
    }

    #[test]
    fn sends_everything_else_to_the_system_browser() {
        for url in [
            "https://example.org/",
            "http://erp.example.com/",
            "https://erp.example.com:8443/",
            "https://erp.example.com.evil.test/",
            "https://erp.example.com@evil.test/",
            "https://sub.erp.example.com/",
            "mailto:someone@example.org",
        ] {
            assert_eq!(classify(url), Destination::External, "{url}");
        }
    }

    #[test]
    fn blocks_local_and_script_schemes() {
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "blob:https://evil.test/6c1f",
            "smb://host/share",
        ] {
            assert_eq!(classify(url), Destination::Blocked, "{url}");
        }
    }

    #[test]
    fn requires_https_outside_this_machine() {
        for url in [
            "https://erp.example.com",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://[::1]:3000",
        ] {
            assert!(Navigation::new(url, "").is_ok(), "{url}");
        }
        for url in [
            "http://erp.example.com",
            "http://localhost.evil.test",
            "file:///tmp",
            "erp.example.com",
            "",
        ] {
            assert!(Navigation::new(url, "").is_err(), "{url}");
        }
        assert!(Navigation::new("https://erp.example.com", "http://login.example.net").is_err());
    }
}
