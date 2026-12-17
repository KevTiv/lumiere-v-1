use std::{net::SocketAddr, time::Duration};

use chrono::Utc;
use serde_json::{json, Value};

use crate::{
    providers::web_search::{
        domain_allowed, extract_host, filter_hits, hits_to_json, is_disallowed_host, is_public_ip,
        parse_ip_literal, strip_html_basic, WebSearchRequest,
    },
    tools::types::{SkillCitation, ToolContext, ToolOutput, ToolResult},
};

const DEFAULT_MAX_RESULTS: u32 = 8;
const WEB_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const WEB_FETCH_MAX_REDIRECTS: usize = 5;

pub async fn execute_search(ctx: &ToolContext, input: &Value) -> ToolResult {
    crate::providers::privacy::require_web(
        &ctx.state,
        ctx.org_id,
        ctx.company_id,
        ctx.actor.as_ref(),
    )
    .await?;
    let query = input
        .get("query")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("query is required"))?
        .to_string();

    let max_results = input
        .get("max_results")
        .and_then(|v| v.as_u64())
        .map(|n| n as u32)
        .or_else(|| {
            ctx.config_json
                .get("max_web_results")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32)
        })
        .unwrap_or(DEFAULT_MAX_RESULTS);

    let preferred = string_list(&ctx.config_json, "preferred_supplier_domains");
    let blocked = string_list(&ctx.config_json, "blocked_domains");

    let hits = ctx
        .state
        .providers
        .web_search
        .search(WebSearchRequest {
            query: query.clone(),
            max_results,
        })
        .await?;

    let filtered = filter_hits(hits, &preferred, &blocked);
    let citations = filtered
        .iter()
        .map(|hit| web_citation(hit.title.clone(), hit.url.clone(), hit.snippet.clone()))
        .collect();

    let mut data = hits_to_json(&filtered);
    if let Some(obj) = data.as_object_mut() {
        obj.insert("query".to_string(), json!(query));
        obj.insert(
            "provider".to_string(),
            json!(ctx.state.providers.web_search.name()),
        );
    }

    Ok(ToolOutput {
        summary: format!(
            "Web search returned {} result(s) for '{}'",
            filtered.len(),
            query
        ),
        data,
        citations,
        row_count: Some(filtered.len() as u32),
    })
}

pub async fn execute_fetch(ctx: &ToolContext, input: &Value) -> ToolResult {
    crate::providers::privacy::require_web(
        &ctx.state,
        ctx.org_id,
        ctx.company_id,
        ctx.actor.as_ref(),
    )
    .await?;
    let url = input
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("url is required"))?
        .to_string();

    let preferred = string_list(&ctx.config_json, "preferred_supplier_domains");
    let blocked = string_list(&ctx.config_json, "blocked_domains");

    let configured_max = ctx.state.config.web_fetch_max_bytes;
    let max_bytes = match input.get("max_bytes").and_then(|v| v.as_u64()) {
        Some(0) => anyhow::bail!("max_bytes must be greater than 0"),
        Some(n) => usize::try_from(n).unwrap_or(usize::MAX).min(configured_max),
        None => configured_max,
    };
    if max_bytes == 0 {
        anyhow::bail!("web fetch max_bytes must be greater than 0");
    }

    let mut current_url = reqwest::Url::parse(&url).map_err(|_| anyhow::anyhow!("invalid URL"))?;
    let mut redirects = 0usize;
    let mut response = loop {
        if !matches!(current_url.scheme(), "http" | "https") {
            anyhow::bail!("only http(s) URLs are allowed");
        }
        if !current_url.username().is_empty() || current_url.password().is_some() {
            anyhow::bail!("URLs with embedded credentials are not allowed");
        }
        if !domain_allowed(current_url.as_str(), &preferred, &blocked) {
            anyhow::bail!("URL domain is not allowed by skill configuration");
        }
        let (host, pinned_addrs) = resolve_public_target(&current_url).await?;

        let mut builder = reqwest::Client::builder()
            .timeout(WEB_FETCH_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none());
        if let Some(addrs) = pinned_addrs.as_deref() {
            builder = builder.resolve_to_addrs(&host, addrs);
        }
        let http = builder
            .build()
            .map_err(|_| anyhow::anyhow!("web fetch client unavailable"))?;

        let resp = http
            .get(current_url.clone())
            .header("User-Agent", "Lumiere-AI-Gateway/1.0")
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("web fetch request failed"))?;

        if resp.status().is_redirection() {
            if redirects >= WEB_FETCH_MAX_REDIRECTS {
                anyhow::bail!("web fetch exceeded maximum redirects");
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| anyhow::anyhow!("web fetch redirect missing location"))?;
            current_url = current_url
                .join(location)
                .map_err(|_| anyhow::anyhow!("web fetch redirect target is invalid"))?;
            redirects += 1;
            continue;
        }

        break resp;
    };

    if !response.status().is_success() {
        anyhow::bail!("fetch url returned HTTP {}", response.status());
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if response
        .content_length()
        .is_some_and(|len| len > max_bytes as u64)
    {
        anyhow::bail!("response exceeds max size ({max_bytes} bytes)");
    }

    let mut bytes = Vec::with_capacity(max_bytes.min(64 * 1024));
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("web fetch response could not be read"))?
    {
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            anyhow::bail!("response exceeds max size ({max_bytes} bytes)");
        }
        bytes.extend_from_slice(&chunk);
    }

    let raw = String::from_utf8_lossy(&bytes);
    let text = if content_type.contains("html") {
        strip_html_basic(&raw)
    } else {
        raw.chars().take(8_000).collect()
    };

    let title = extract_host(&url).unwrap_or_else(|| "web page".to_string());
    let citation = web_citation(title.clone(), url.clone(), text.chars().take(280).collect());

    Ok(ToolOutput {
        summary: format!("Fetched {} bytes from {url}", bytes.len()),
        data: json!({
            "url": url,
            "content_type": content_type,
            "bytes": bytes.len(),
            "text": text.chars().take(8_000).collect::<String>(),
        }),
        citations: vec![citation],
        row_count: Some(1),
    })
}

async fn resolve_public_target(url: &reqwest::Url) -> anyhow::Result<(String, Option<Vec<SocketAddr>>)> {
    if !matches!(url.scheme(), "http" | "https") {
        anyhow::bail!("only http(s) URLs are allowed");
    }
    if !url.username().is_empty() || url.password().is_some() {
        anyhow::bail!("URLs with embedded credentials are not allowed");
    }
    let host = url
        .host_str()
        .map(str::to_ascii_lowercase)
        .filter(|h| !h.is_empty())
        .ok_or_else(|| anyhow::anyhow!("URL host is required"))?;
    if is_disallowed_host(&host) {
        anyhow::bail!("URL host is not allowed");
    }
    if parse_ip_literal(&host).is_some() {
        return Ok((host, None));
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| anyhow::anyhow!("URL port could not be determined"))?;
    let addrs: Vec<SocketAddr> =
        tokio::time::timeout(WEB_FETCH_TIMEOUT, tokio::net::lookup_host((host.as_str(), port)))
            .await
            .map_err(|_| anyhow::anyhow!("URL host resolution timed out"))?
            .map_err(|_| anyhow::anyhow!("URL host could not be resolved"))?
            .collect();
    if addrs.is_empty() {
        anyhow::bail!("URL host could not be resolved");
    }
    if addrs.iter().any(|addr| !is_public_ip(addr.ip())) {
        anyhow::bail!("URL resolves to a disallowed IP address");
    }
    Ok((host, Some(addrs)))
}

fn string_list(config: &Value, key: &str) -> Vec<String> {
    config
        .get(key)
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| {
                    v.as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default()
}

fn web_citation(title: String, url: String, snippet: String) -> SkillCitation {
    SkillCitation {
        kind: "web".to_string(),
        trust: "retrieved".to_string(),
        content_type: None,
        entity_id: None,
        score: None,
        text_snippet: Some(snippet),
        label: Some(title),
        snapshot_at: Some(Utc::now().to_rfc3339()),
        url: Some(url),
        title: None,
        fetched_at: None,
    }
}
