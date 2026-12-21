//! Read the same company register as Tasks. Do not copy document references,
//! names or free text into model input, activity indexes or provider logs.
use super::{ActorCredentials, AppState, BriefingContextRequest, BriefingSection, BriefingSource};
use serde::Deserialize;

#[derive(Deserialize)]
struct Register {
    actor: String,
    data: Vec<Duty>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Duty {
    id: String,
    due_micros: String,
    state: String,
}

fn select(
    mut page: Register,
    actor: &str,
    req: &BriefingContextRequest,
    limit: usize,
) -> Option<(BriefingSection, Vec<BriefingSource>)> {
    if page.actor != actor.trim_start_matches("0x") {
        return None;
    }
    let mut entries = page
        .data
        .drain(..)
        .filter_map(|d| {
            let id = d.id.parse::<u64>().ok()?;
            let due = d.due_micros.parse::<i64>().ok()?;
            if !matches!(d.state.as_str(), "Open" | "InReview")
                || req.since_micros.is_some_and(|t| due < t)
                || req.until_micros.is_some_and(|t| due > t)
            {
                return None;
            }
            let at = chrono::DateTime::from_timestamp_micros(due)?;
            let text = format!(
                "Duty #{id} · {} · {} UTC",
                if d.state == "InReview" {
                    "In review"
                } else {
                    "Open"
                },
                at.format("%Y-%m-%d %H:%M")
            );
            Some(BriefingSource {
                source_type: "erp_record".into(),
                entity_type: "formal_occurrence".into(),
                entity_id: id.to_string(),
                score: 1.0,
                text_snippet: text,
                timestamp: due,
            })
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|row| row.timestamp);
    entries.truncate(limit);
    if entries.is_empty() {
        return None;
    }
    let items = entries
        .iter()
        .map(|row| row.text_snippet.clone())
        .collect::<Vec<_>>();
    Some((
        BriefingSection {
            title: "Formalities".into(),
            summary: items.join(" · "),
            items,
        },
        entries,
    ))
}

pub(super) async fn load(
    state: &AppState,
    actor: &ActorCredentials,
    req: &BriefingContextRequest,
    limit: usize,
) -> Option<(BriefingSection, Vec<BriefingSource>)> {
    if !super::module_allowed("formalities", &req.allowed_modules) {
        return None;
    }
    let base = state
        .config
        .api_server_url
        .as_deref()?
        .trim_end_matches('/');
    let mut response = state
        .http
        .get(format!("{base}/v1/query/formalities"))
        .bearer_auth(&actor.stdb_token)
        .header("x-stdb-identity", &actor.identity_hex)
        .header("x-lumiere-organization-id", req.org_id.to_string())
        .header(
            "x-lumiere-expected-actor",
            actor.identity_hex.trim_start_matches("0x"),
        )
        .query(&[
            ("organizationId", req.org_id),
            ("companyId", req.company_id),
        ])
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > 2 * 1024 * 1024 {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    select(
        serde_json::from_slice(&body).ok()?,
        &actor.identity_hex,
        req,
        limit,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_open_scoped_cases_enter_the_briefing() {
        let req = BriefingContextRequest {
            org_id: 1,
            company_id: 2,
            since_micros: None,
            until_micros: Some(100),
            allowed_modules: vec![],
            activity_query: None,
            top_k: None,
        };
        let register = || Register {
            actor: "ab".into(),
            data: ["Open", "Verified", "InReview"]
                .into_iter()
                .enumerate()
                .map(|(i, state)| Duty {
                    id: (i + 1).to_string(),
                    due_micros: "80".into(),
                    state: state.into(),
                })
                .collect(),
        };
        assert!(select(register(), "cd", &req, 3).is_none());
        let (section, sources) = select(register(), "ab", &req, 3).unwrap();
        assert_eq!(section.items.len(), 2);
        assert_eq!(sources[1].entity_id, "3");
    }
}
