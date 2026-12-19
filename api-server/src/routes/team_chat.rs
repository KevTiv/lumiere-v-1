//! Internal chats are private to current members in the selected company.
//! Identity, membership and permissions come from the live ERP session.
use super::queries::company_staff_directory;
use crate::{
    error::ApiError,
    state::AppState,
    trusted_context::TrustedOperationContext,
    work_store::{self, db_error},
};
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};
use stdb_auth::{permission_allowed, FieldAccessContext};
use tokio_postgres::Transaction;
use tower_cookies::Cookies;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new().route("/messaging/team/chats", get(read).post(write))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Scope {
    organization_id: u64,
    company_id: u64,
    chat_id: Option<i64>,
    before: Option<i64>,
}

#[derive(Debug, Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Direct,
    Group,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    deny_unknown_fields,
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
    Create {
        kind: Kind,
        title: String,
        members: Vec<String>,
        request_key: String,
    },
    Members {
        chat_id: String,
        revision: String,
        members: Vec<String>,
    },
    Send {
        chat_id: String,
        revision: String,
        body: String,
        reply_to: Option<String>,
        request_key: String,
    },
}

#[derive(Deserialize)]
struct Person {
    id: String,
    name: String,
}

struct Viewer {
    org: String,
    company: String,
    actor: String,
    people: BTreeMap<String, String>,
    can_create: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Chat {
    id: String,
    kind: String,
    title: String,
    creator: String,
    members: Vec<String>,
    revision: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: String,
    chat_id: String,
    author: String,
    body: String,
    reply_to: Option<String>,
    reply_preview: Option<String>,
    sent_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    organization_id: String,
    company_id: String,
    actor_id: String,
    people: BTreeMap<String, String>,
    can_create: bool,
    chats: Vec<Chat>,
    messages: Vec<Message>,
    has_older: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    chat_id: String,
    message_id: Option<String>,
}

fn denied() -> ApiError {
    ApiError::Forbidden("Team chat access denied".into())
}

fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid team chat request".into())
}

fn conflict() -> ApiError {
    ApiError::Conflict("The chat changed. Refresh and review the current members.".into())
}

fn allowed(access: &FieldAccessContext, writing: bool) -> bool {
    permission_allowed(access, "mail_message", "read")
        && (!writing || permission_allowed(access, "mail_message", "create"))
}

async fn viewer(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    cookies: &Cookies,
    scope: &Scope,
    writing: bool,
) -> Result<(TrustedOperationContext, Viewer), ApiError> {
    let context = work_store::authorize(
        state,
        headers,
        cookies,
        scope.organization_id,
        scope.company_id,
    )
    .await?;
    if !allowed(context.field_access(), writing) {
        return Err(denied());
    }
    let mut people = BTreeMap::new();
    for row in company_staff_directory(&state.stdb, &context, scope.company_id).await? {
        let person: Person = serde_json::from_value(row).map_err(ApiError::internal)?;
        people.insert(person.id, person.name);
    }
    let actor = context.actor_identity().to_string();
    if !people.contains_key(&actor) {
        return Err(denied());
    }
    let user = Viewer {
        org: context.organization_id().to_string(),
        company: scope.company_id.to_string(),
        actor,
        people,
        can_create: allowed(context.field_access(), true),
    };
    context.require_current_placement(&state.organization_placements)?;
    Ok((context, user))
}

fn private<T>(value: T) -> (HeaderMap, Json<T>) {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    (headers, Json(value))
}

async fn read(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<Scope>,
) -> Result<(HeaderMap, Json<View>), ApiError> {
    if scope.chat_id.is_some_and(|id| id < 1)
        || scope
            .before
            .is_some_and(|id| id < 1 || scope.chat_id.is_none())
    {
        return Err(invalid());
    }
    let (context, user) = viewer(&state, &headers, &cookies, &scope, false).await?;
    let mut db = work_store::connection().await?;
    let tx = db.transaction().await.map_err(db_error)?;
    let result = history(&tx, &user, scope.chat_id, scope.before).await?;
    context.require_current_placement(&state.organization_placements)?;
    tx.commit().await.map_err(db_error)?;
    Ok(private(result))
}

async fn write(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<Scope>,
    Json(command): Json<Command>,
) -> Result<(HeaderMap, Json<Receipt>), ApiError> {
    if scope.chat_id.is_some() || scope.before.is_some() {
        return Err(invalid());
    }
    let (context, user) = viewer(&state, &headers, &cookies, &scope, true).await?;
    let mut db = work_store::connection().await?;
    let tx = db.transaction().await.map_err(db_error)?;
    let receipt = apply(&tx, &user, command).await?;
    context.require_current_placement(&state.organization_placements)?;
    tx.commit().await.map_err(db_error)?;
    Ok(private(receipt))
}

async fn history(
    tx: &Transaction<'_>,
    user: &Viewer,
    selected: Option<i64>,
    before: Option<i64>,
) -> Result<View, ApiError> {
    if !user.people.contains_key(&user.actor) {
        return Err(denied());
    }
    // Lock visible membership rows until the history read finishes. A removal
    // and a send also serialize on the same row.
    let rows = tx
        .query(
            "SELECT id::text, kind, title, creator, members, revision::text FROM work.team_chats
         WHERE organization_id = $1 AND company_id = $2 AND $3 = ANY(members)
         ORDER BY updated_at DESC, team_chats.id DESC FOR SHARE",
            &[&user.org, &user.company, &user.actor],
        )
        .await
        .map_err(db_error)?;
    let chats: Vec<Chat> = rows
        .iter()
        .map(|row| Chat {
            id: row.get(0),
            kind: row.get(1),
            title: row.get(2),
            creator: row.get(3),
            members: row.get(4),
            revision: row.get(5),
        })
        .collect();
    let mut messages = vec![];
    if let Some(id) = selected.filter(|id| chats.iter().any(|chat| chat.id == id.to_string())) {
        let rows = tx.query(
            "SELECT m.id::text, m.author, m.body, m.reply_to::text, left(parent.body, 140),
                to_char(m.sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
             FROM work.team_messages m
             LEFT JOIN work.team_messages parent ON parent.organization_id = m.organization_id
                AND parent.company_id = m.company_id AND parent.chat_id = m.chat_id AND parent.id = m.reply_to
             WHERE m.organization_id = $1 AND m.company_id = $2 AND m.chat_id = $3
               AND ($4::bigint IS NULL OR m.id < $4)
             ORDER BY m.id DESC LIMIT 51",
            &[&user.org, &user.company, &id, &before],
        ).await.map_err(db_error)?;
        messages = rows
            .iter()
            .map(|row| Message {
                id: row.get(0),
                chat_id: id.to_string(),
                author: row.get(1),
                body: row.get(2),
                reply_to: row.get(3),
                reply_preview: row.get(4),
                sent_at: row.get(5),
            })
            .collect();
    }
    let has_older = messages.len() > 50;
    messages.truncate(50);
    let mut people = user.people.clone();
    if !user.can_create {
        people.retain(|id, _| {
            id == &user.actor || chats.iter().any(|chat| chat.members.contains(id))
        });
    }
    Ok(View {
        organization_id: user.org.clone(),
        company_id: user.company.clone(),
        actor_id: user.actor.clone(),
        people,
        can_create: user.can_create,
        chats,
        messages,
        has_older,
    })
}

fn positive(value: &str) -> Result<i64, ApiError> {
    value
        .parse::<i64>()
        .ok()
        .filter(|id| *id > 0 && id.to_string() == value)
        .ok_or_else(invalid)
}

fn validate_key(key: &str) -> Result<(), ApiError> {
    if !(8..=96).contains(&key.len())
        || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err(invalid());
    }
    Ok(())
}

fn members(user: &Viewer, mut people: Vec<String>) -> Result<Vec<String>, ApiError> {
    if people.len() > 99 || people.iter().any(|id| !user.people.contains_key(id)) {
        return Err(invalid());
    }
    people.push(user.actor.clone());
    people.sort();
    if people.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(invalid());
    }
    Ok(people)
}

async fn create(
    tx: &Transaction<'_>,
    user: &Viewer,
    kind: Kind,
    title: &str,
    invited: Vec<String>,
    key: &str,
) -> Result<String, ApiError> {
    validate_key(key)?;
    let people = members(user, invited)?;
    let title = title.trim();
    let kind = match kind {
        Kind::Direct if people.len() == 2 && title.is_empty() => "direct",
        Kind::Group
            if people.len() >= 2
                && !title.is_empty()
                && title.chars().count() <= 100
                && !title.chars().any(char::is_control) =>
        {
            "group"
        }
        _ => return Err(invalid()),
    };
    if let Some(row) = tx
        .query_opt(
            "INSERT INTO work.team_chats
         (organization_id, company_id, creator, request_key, kind, title, initial_members, members)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7) ON CONFLICT DO NOTHING RETURNING id::text",
            &[
                &user.org,
                &user.company,
                &user.actor,
                &key,
                &kind,
                &title,
                &people,
            ],
        )
        .await
        .map_err(db_error)?
    {
        return Ok(row.get(0));
    }
    // A replay must match the original creation, even after membership edits.
    let row = tx.query_opt(
        "SELECT id::text, kind, title, initial_members FROM work.team_chats
         WHERE organization_id = $1 AND company_id = $2
           AND ((creator = $3 AND request_key = $4) OR ($5 = 'direct' AND kind = 'direct' AND members = $6))
         ORDER BY (creator = $3 AND request_key = $4) DESC LIMIT 1",
        &[&user.org, &user.company, &user.actor, &key, &kind, &people],
    ).await.map_err(db_error)?.ok_or_else(conflict)?;
    if row.get::<_, String>(1) != kind
        || row.get::<_, String>(2) != title
        || row.get::<_, Vec<String>>(3) != people
    {
        return Err(conflict());
    }
    Ok(row.get(0))
}

async fn apply(tx: &Transaction<'_>, user: &Viewer, command: Command) -> Result<Receipt, ApiError> {
    if !user.can_create || !user.people.contains_key(&user.actor) {
        return Err(denied());
    }
    let (chat_id, expected) = match &command {
        Command::Create {
            kind,
            title,
            members,
            request_key,
        } => {
            let id = create(tx, user, *kind, title, members.clone(), request_key).await?;
            return Ok(Receipt {
                chat_id: id,
                message_id: None,
            });
        }
        Command::Members {
            chat_id, revision, ..
        }
        | Command::Send {
            chat_id, revision, ..
        } => (positive(chat_id)?, positive(revision)?),
    };
    let row = tx.query_opt(
        "SELECT creator, kind, members, revision FROM work.team_chats
         WHERE organization_id = $1 AND company_id = $2 AND id = $3 AND $4 = ANY(members) FOR UPDATE",
        &[&user.org, &user.company, &chat_id, &user.actor],
    ).await.map_err(db_error)?.ok_or_else(denied)?;
    let current: Vec<String> = row.get(2);
    let revision: i64 = row.get(3);
    let mut receipt = Receipt {
        chat_id: chat_id.to_string(),
        message_id: None,
    };
    match command {
        Command::Members {
            members: invited, ..
        } => {
            if row.get::<_, String>(0) != user.actor || row.get::<_, String>(1) != "group" {
                return Err(denied());
            }
            let updated = members(user, invited)?;
            if current == updated {
                return Ok(receipt);
            }
            if expected != revision {
                return Err(conflict());
            }
            tx.execute(
                "UPDATE work.team_chats SET members = $4, revision = revision + 1, updated_at = now()
                 WHERE organization_id = $1 AND company_id = $2 AND id = $3",
                &[&user.org, &user.company, &chat_id, &updated],
            ).await.map_err(db_error)?;
        }
        Command::Send {
            body,
            reply_to,
            request_key,
            ..
        } => {
            validate_key(&request_key)?;
            let body = body.trim();
            if body.is_empty() || body.chars().count() > 4000 || body.contains('\0') {
                return Err(invalid());
            }
            let reply_to = reply_to.as_deref().map(positive).transpose()?;
            if let Some(previous) = tx.query_opt(
                "SELECT id::text, body, reply_to FROM work.team_messages
                 WHERE organization_id = $1 AND company_id = $2 AND chat_id = $3 AND author = $4 AND request_key = $5",
                &[&user.org, &user.company, &chat_id, &user.actor, &request_key],
            ).await.map_err(db_error)? {
                if previous.get::<_, String>(1) != body || previous.get::<_, Option<i64>>(2) != reply_to {
                    return Err(conflict());
                }
                receipt.message_id = Some(previous.get(0));
                return Ok(receipt);
            }
            if expected != revision
                || !current
                    .iter()
                    .any(|id| id != &user.actor && user.people.contains_key(id))
            {
                return Err(conflict());
            }
            let message = tx
                .query_opt(
                    "INSERT INTO work.team_messages
                 (organization_id, company_id, chat_id, author, request_key, body, reply_to)
                 SELECT $1,$2,$3,$4,$5,$6,$7::bigint
                 WHERE $7 IS NULL OR EXISTS (SELECT 1 FROM work.team_messages
                    WHERE organization_id = $1 AND company_id = $2 AND chat_id = $3 AND id = $7)
                 RETURNING id::text",
                    &[
                        &user.org,
                        &user.company,
                        &chat_id,
                        &user.actor,
                        &request_key,
                        &body,
                        &reply_to,
                    ],
                )
                .await
                .map_err(db_error)?
                .ok_or_else(invalid)?;
            receipt.message_id = Some(message.get(0));
            tx.execute(
                "UPDATE work.team_chats SET updated_at = now()
                 WHERE organization_id = $1 AND company_id = $2 AND id = $3",
                &[&user.org, &user.company, &chat_id],
            )
            .await
            .map_err(db_error)?;
        }
        Command::Create { .. } => unreachable!(),
    }
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn viewer_for(actor: &str) -> Viewer {
        Viewer {
            org: "chat-tests".into(),
            company: "8".into(),
            actor: actor.to_owned(),
            people: ["ada", "ben", "cam"]
                .into_iter()
                .map(|name| (name.to_owned(), name.to_owned()))
                .collect(),
            can_create: true,
        }
    }

    #[test]
    fn permission_scope_and_roster_fail_closed() {
        let mut access = FieldAccessContext {
            organization_id: 7,
            role_permissions: vec!["mail_message:create".into()],
            ..Default::default()
        };
        assert!(!allowed(&access, true));
        access.role_permissions.push("mail_message:read".into());
        assert!(allowed(&access, true));
        access.role_permissions.remove(0);
        assert!(allowed(&access, false));
        assert!(!allowed(&access, true));
        let user = viewer_for("ada");
        for bad in [vec!["ada"], vec!["ben", "ben"], vec!["outside"]] {
            assert!(members(&user, bad.into_iter().map(String::from).collect()).is_err());
        }
        let mut request = json!({"action":"send","chatId":"1","revision":"1","body":"text","requestKey":"valid-key"});
        assert!(serde_json::from_value::<Command>(request.clone()).is_ok());
        request["author"] = json!("spoof");
        assert!(serde_json::from_value::<Command>(request).is_err());
    }

    #[tokio::test]
    async fn database_team_history_authority_and_retry() {
        let Some(mut db) = work_store::test_connection().await else {
            return;
        };
        let tx = db.transaction().await.unwrap();
        let ada = viewer_for("ada");
        let ben = viewer_for("ben");
        let cam = viewer_for("cam");
        let group = || Command::Create {
            kind: Kind::Group,
            title: "Store managers".into(),
            members: vec!["ben".into()],
            request_key: "create-group".into(),
        };
        let id = apply(&tx, &ada, group()).await.unwrap().chat_id;
        assert_eq!(apply(&tx, &ada, group()).await.unwrap().chat_id, id);
        let selected = Some(positive(&id).unwrap());
        let send = |chat: &str, body: &str, reply: Option<String>| Command::Send {
            chat_id: chat.into(),
            body: body.into(),
            revision: "1".into(),
            request_key: "message-key".into(),
            reply_to: reply,
        };
        let message = apply(&tx, &ben, send(&id, "counted", None)).await.unwrap();
        let retry = apply(&tx, &ben, send(&id, "counted", None)).await.unwrap();
        assert_eq!(message.message_id, retry.message_id);
        assert!(apply(&tx, &ben, send(&id, "changed", None)).await.is_err());
        apply(&tx, &ada, send(&id, "thanks", message.message_id.clone()))
            .await
            .unwrap();
        let history_for_ben = history(&tx, &ben, selected, None).await.unwrap();
        assert_eq!(history_for_ben.messages.len(), 2);
        assert_eq!(
            history_for_ben.messages[0].reply_preview.as_deref(),
            Some("counted")
        );
        let before = Some(positive(&history_for_ben.messages[0].id).unwrap());
        assert_eq!(
            history(&tx, &ben, selected, before)
                .await
                .unwrap()
                .messages
                .len(),
            1
        );
        assert!(history(&tx, &cam, selected, None)
            .await
            .unwrap()
            .messages
            .is_empty());
        let mut reader = viewer_for("cam");
        reader.can_create = false;
        let empty = history(&tx, &reader, selected, None).await.unwrap();
        assert_eq!(empty.people.len(), 1);
        assert!(empty.people.contains_key("cam"));
        assert!(apply(&tx, &reader, group()).await.is_err());
        let mut inactive = viewer_for("ben");
        inactive.people.remove("ben");
        assert!(history(&tx, &inactive, selected, None).await.is_err());
        assert!(apply(&tx, &inactive, send(&id, "counted", None))
            .await
            .is_err());
        let mut elsewhere = viewer_for("ada");
        elsewhere.company = "11".into();
        assert!(history(&tx, &elsewhere, selected, None)
            .await
            .unwrap()
            .chats
            .is_empty());
        assert!(apply(&tx, &elsewhere, send(&id, "wrong company", None))
            .await
            .is_err());
        let dm = |peer: &str| Command::Create {
            kind: Kind::Direct,
            title: "".into(),
            members: vec![peer.to_owned()],
            request_key: "direct-key".into(),
        };
        let direct = apply(&tx, &ada, dm("cam")).await.unwrap().chat_id;
        assert_eq!(apply(&tx, &cam, dm("ada")).await.unwrap().chat_id, direct);
        assert!(
            apply(&tx, &ada, send(&direct, "cross-thread", message.message_id))
                .await
                .is_err()
        );
        let update = |chat: &str| Command::Members {
            chat_id: chat.into(),
            revision: "1".into(),
            members: vec!["cam".into()],
        };
        assert!(apply(&tx, &ada, update(&direct)).await.is_err());
        assert!(apply(&tx, &ben, update(&id)).await.is_err());
        apply(&tx, &ada, update(&id)).await.unwrap();
        apply(&tx, &ada, update(&id)).await.unwrap();
        assert!(history(&tx, &ben, selected, None)
            .await
            .unwrap()
            .messages
            .is_empty());
        assert!(apply(&tx, &ben, send(&id, "counted", None)).await.is_err());
        assert_eq!(
            history(&tx, &cam, selected, None)
                .await
                .unwrap()
                .messages
                .len(),
            2
        );
        assert!(apply(&tx, &cam, send(&id, "stale members", None))
            .await
            .is_err());
        tx.rollback().await.unwrap();
    }
}
