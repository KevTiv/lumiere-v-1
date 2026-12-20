use anyhow::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WebSearchHit {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub score: Option<f32>,
}

#[derive(Clone, Debug)]
pub struct WebSearchRequest {
    pub query: String,
    pub max_results: u32,
}

#[async_trait]
pub trait WebSearchProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn search(&self, req: WebSearchRequest) -> Result<Vec<WebSearchHit>>;
}

pub struct TavilyWebSearch {
    http: reqwest::Client,
    api_key: String,
}

impl TavilyWebSearch {
    pub fn new(api_key: String) -> Result<Self> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { http, api_key })
    }
}

#[derive(Deserialize)]
struct TavilyResponse {
    results: Vec<TavilyResult>,
}

#[derive(Deserialize)]
struct TavilyResult {
    title: String,
    url: String,
    content: Option<String>,
    score: Option<f64>,
}

#[async_trait]
impl WebSearchProvider for TavilyWebSearch {
    fn name(&self) -> &'static str {
        "tavily"
    }

    async fn search(&self, req: WebSearchRequest) -> Result<Vec<WebSearchHit>> {
        let max_results = req.max_results.clamp(1, 20);
        let body = serde_json::json!({
            "api_key": self.api_key,
            "query": req.query,
            "search_depth": "basic",
            "include_answer": false,
            "max_results": max_results,
        });
        let response = self
            .http
            .post("https://api.tavily.com/search")
            .json(&body)
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("tavily search request failed"))?;
        if !response.status().is_success() {
            anyhow::bail!("tavily search failed ({})", response.status());
        }
        let parsed: TavilyResponse = response
            .json()
            .await
            .map_err(|_| anyhow::anyhow!("invalid tavily search envelope"))?;
        Ok(parsed
            .results
            .into_iter()
            .map(|row| WebSearchHit {
                title: row.title,
                url: row.url,
                snippet: row.content.unwrap_or_default(),
                score: row.score.map(|s| s as f32),
            })
            .collect())
    }
}

/// Explicitly fails when no web search provider is configured.
pub struct DisabledWebSearch;

#[async_trait]
impl WebSearchProvider for DisabledWebSearch {
    fn name(&self) -> &'static str {
        "disabled"
    }

    async fn search(&self, _req: WebSearchRequest) -> Result<Vec<WebSearchHit>> {
        Err(anyhow::anyhow!(
            "web search provider is not configured (set WEB_SEARCH_API_KEY and a supported WEB_SEARCH_PROVIDER)"
        ))
    }
}

pub fn build_web_search(
    provider: &str,
    api_key: Option<&str>,
) -> Result<Box<dyn WebSearchProvider>> {
    match provider {
        "tavily" => {
            if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
                return Ok(Box::new(TavilyWebSearch::new(key.to_string())?));
            }
        }
        _ => {}
    }
    Ok(Box::new(DisabledWebSearch))
}

pub fn filter_hits(
    hits: Vec<WebSearchHit>,
    preferred_domains: &[String],
    blocked_domains: &[String],
) -> Vec<WebSearchHit> {
    hits.into_iter()
        .filter(|hit| domain_allowed(&hit.url, preferred_domains, blocked_domains))
        .collect()
}

pub fn domain_allowed(url: &str, preferred_domains: &[String], blocked_domains: &[String]) -> bool {
    let Some(host) = extract_host(url) else {
        return false;
    };
    if is_disallowed_host(&host) {
        return false;
    }
    if blocked_domains
        .iter()
        .any(|blocked| host_matches(&host, blocked))
    {
        return false;
    }
    if preferred_domains.is_empty() {
        return true;
    }
    preferred_domains
        .iter()
        .any(|preferred| host_matches(&host, preferred))
}

pub fn parse_ip_literal(host: &str) -> Option<std::net::IpAddr> {
    let bare = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    bare.parse::<std::net::IpAddr>().ok()
}

pub fn is_disallowed_host(host: &str) -> bool {
    let trimmed = host.trim_end_matches('.');
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("localhost")
        || trimmed.to_ascii_lowercase().ends_with(".localhost")
    {
        return true;
    }
    parse_ip_literal(trimmed).is_some_and(|ip| !is_public_ip(ip))
}

pub fn is_public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => is_public_ipv4(v4),
        std::net::IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn is_public_ipv4(ip: std::net::Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    let is_this_network = a == 0;
    let is_shared_cgnat = a == 100 && (b & 0b1100_0000) == 64;
    let is_ietf_protocol = a == 192 && b == 0 && c == 0;
    let is_benchmarking = a == 198 && (b & 0b1111_1110) == 18;
    let is_reserved = a >= 240;

    !(ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_documentation()
        || is_this_network
        || is_shared_cgnat
        || is_ietf_protocol
        || is_benchmarking
        || is_reserved)
}

fn is_public_ipv6(ip: std::net::Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_ipv4(v4);
    }
    let segments = ip.segments();
    let is_unique_local = (segments[0] & 0xfe00) == 0xfc00;
    let is_link_local = (segments[0] & 0xffc0) == 0xfe80;
    let is_site_local = (segments[0] & 0xffc0) == 0xfec0;
    let is_documentation = segments[0] == 0x2001 && segments[1] == 0x0db8;
    let is_ipv4_compatible = segments[..6] == [0, 0, 0, 0, 0, 0];

    !(ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || is_unique_local
        || is_link_local
        || is_site_local
        || is_documentation
        || is_ipv4_compatible)
}

fn host_matches(host: &str, pattern: &str) -> bool {
    let pattern = pattern.trim().to_lowercase();
    if pattern.is_empty() {
        return false;
    }
    let pattern = pattern.strip_prefix("https://").unwrap_or(&pattern);
    let pattern = pattern.strip_prefix("http://").unwrap_or(pattern);
    let pattern = pattern.split('/').next().unwrap_or(&pattern);
    host == pattern || host.ends_with(&format!(".{pattern}"))
}

pub fn extract_host(url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.host_str().map(str::to_ascii_lowercase)
}

pub fn strip_html_basic(html: &str) -> String {
    let mut out = String::with_capacity(html.len().min(16_384));
    let mut in_tag = false;
    for ch in html.chars().take(50_000) {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn hits_to_json(hits: &[WebSearchHit]) -> Value {
    serde_json::json!({
        "results": hits.iter().map(|hit| serde_json::json!({
            "title": hit.title,
            "url": hit.url,
            "snippet": hit.snippet,
            "score": hit.score,
        })).collect::<Vec<_>>()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::IpAddr;

    #[test]
    fn public_ip_rejects_internal_and_reserved_ranges() {
        for blocked in [
            "0.0.0.0",
            "0.1.2.3",
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "100.127.255.254",
            "192.0.2.1",
            "198.18.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:100.64.0.1",
            "::8.8.8.8",
        ] {
            let ip: IpAddr = blocked.parse().expect("valid IP literal");
            assert!(!is_public_ip(ip), "expected {blocked} to be rejected");
        }

        for allowed in ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:2800:220:1::"] {
            let ip: IpAddr = allowed.parse().expect("valid IP literal");
            assert!(is_public_ip(ip), "expected {allowed} to be allowed");
        }
    }

    #[test]
    fn domain_allowed_blocks_non_public_literals_and_localhost() {
        let preferred = vec!["127.0.0.1".to_string(), "localhost".to_string()];
        for url in [
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://169.254.169.254/latest/meta-data/",
            "http://localhost:8080/",
            "http://sub.localhost./",
            "https://user:pass@8.8.8.8/",
            "file:///etc/passwd",
        ] {
            assert!(
                !domain_allowed(url, &preferred, &[]),
                "expected {url} rejected"
            );
        }
        assert!(domain_allowed("https://8.8.8.8/", &[], &[]));
        assert!(domain_allowed("https://example.com/path", &[], &[]));
    }

    #[tokio::test]
    async fn disabled_web_search_fails_closed() {
        let provider = build_web_search("disabled", None).expect("builds disabled provider");
        assert_eq!(provider.name(), "disabled");
        let err = provider
            .search(WebSearchRequest {
                query: "lumiere".to_string(),
                max_results: 5,
            })
            .await
            .expect_err("disabled web search must return Err");
        assert!(
            err.to_string()
                .contains("web search provider is not configured"),
            "unexpected error: {err}"
        );
    }
}
