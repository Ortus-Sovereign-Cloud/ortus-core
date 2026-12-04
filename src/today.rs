//! Today: one list of what needs the person across apps, what comes next
//! and what they had open lately (the Next UI start page). Each app
//! answers [`crate::app::App::today`] for one person; `GET /today` merges
//! the answers. An app that fails is left out, not the whole page.

use std::sync::Arc;

use rust_web_server::prelude::*;
use serde::Serialize;
use serde_json::{json, Value};

use crate::api::{answer, ok, ApiError, Method, Route};
use crate::auth::Access;
use crate::instance::Instance;
use crate::program::now_ms;
use crate::storage::BoxFuture;

/// How many of each the page shows.
const NEEDS: usize = 8;
const NEXT: usize = 3;
const RECENT: usize = 4;

/// Something that waits for the person: an approval, a mention, a mail
/// to answer, comments for them. `kind` names it for the dot and the
/// words ("approval", "mail", "mention", "comments", "task", "invitation").
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Item {
    pub kind: String,
    pub title: String,
    /// Who and what, short ("Sofia Reyes · € 18,400").
    pub detail: String,
    /// When it happened (ms).
    pub at: i64,
    /// When it is due, if it is (ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<i64>,
    /// Where it opens in the web client.
    pub path: String,
    /// How many (unread messages, comments), if that is the point.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<i64>,
}

/// Something coming up: an event, with its call when it has one.
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Next {
    pub title: String,
    pub start: i64,
    pub end: i64,
    pub path: String,
    /// Where its call is joined, if it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub call: Option<String>,
    /// How many people are invited.
    pub people: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
}

/// One app's answer for one person.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Today {
    pub needs: Vec<Item>,
    pub next: Vec<Next>,
    /// What they had open lately (`kind` names the thing: "document",
    /// "sheet", "folder", "room").
    pub recent: Vec<Item>,
}

/// Every app's answer for `user`, merged: needs by due time (soonest
/// first, then the newest), what is next by start, recent by time.
pub async fn gather(ortus: &Instance, user: &str, now: i64) -> Today {
    let mut all = Today::default();
    for app in &ortus.apps {
        match app.today(ortus, user, now).await {
            Ok(part) => {
                all.needs.extend(part.needs);
                all.next.extend(part.next);
                all.recent.extend(part.recent);
            }
            Err(e) => eprintln!("ortus: today: {}: {e}", app.info().id),
        }
    }
    all.needs.sort_by(|a, b| match (a.due, b.due) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => b.at.cmp(&a.at),
    });
    all.needs.truncate(NEEDS);
    all.next.retain(|n| n.end > now);
    all.next.sort_by_key(|n| n.start);
    all.next.truncate(NEXT);
    all.recent.sort_by_key(|a| std::cmp::Reverse(a.at));
    all.recent.truncate(RECENT);
    all
}

async fn show(request: &Request, ortus: &Arc<Instance>) -> Result<Response, ApiError> {
    let me = crate::auth::current(request, ortus)
        .await
        .ok_or_else(ApiError::sign_in)?;
    let today = gather(ortus, &me.user.id, now_ms()).await;
    Ok(ok(&json!(today)))
}

fn h_show(
    request: Request,
    _: PathParams,
    _: ConnectionInfo,
    ortus: Arc<Instance>,
) -> BoxFuture<'static, Response> {
    Box::pin(async move { answer(&request, show(&request, &ortus).await) })
}

fn any_object() -> Value {
    json!({"type": "object"})
}

pub fn routes() -> Vec<Route> {
    vec![Route {
        method: Method::Get,
        path: "/today",
        id: "getToday",
        tag: "today",
        summary: "What needs the signed-in person across apps (needs: kind, title, detail, at, due, path, count), what comes next (next: title, start, end, path, call, people, place) and what they had open lately (recent).",
        access: Access::Signed,
        response: any_object,
        handler: h_show,
    }]
}
