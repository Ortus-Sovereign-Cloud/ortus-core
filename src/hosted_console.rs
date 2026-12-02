//! The owner console of hosted Ortus: the operators' own workspace (named
//! by `ORTUS_HOSTED_CONSOLE`) answers, to its owners, a few more calls on
//! its own address: every workspace with its plan, people, storage and
//! state; setting a plan, Unlimited and suspension; a summary. Its owners
//! sign in as anyone does there (passkeys, step-up), and every change is
//! in its audit log.

use serde::Deserialize;
use serde_json::{json, Value};

use crate::api::{ok, ApiError};
use crate::hosted::Workspaces;
use std::sync::Arc;

use crate::instance::Instance;
use crate::program::now_ms;

/// Where the console's calls live.
pub const PREFIX: &str = "/api/v1/console/";

fn error(status: u16, code: &'static str, message: &str) -> ApiError {
    ApiError {
        status,
        code,
        message: message.into(),
    }
}

/// Answers a console call from `console` (the operators' workspace).
pub async fn answer(
    workspaces: &Workspaces,
    console: &Arc<Instance>,
    request: &Request,
) -> Response {
    match handle(workspaces, console, request).await {
        Ok(response) => response,
        Err(e) => e.response(request),
    }
}

use rust_web_server::prelude::*;

async fn handle(
    workspaces: &Workspaces,
    console: &Arc<Instance>,
    request: &Request,
) -> Result<Response, ApiError> {
    // The console's owners, and for a change a recent proof that it is them.
    let session = match crate::auth::check(request, console, crate::auth::Access::Owner).await {
        Ok(Some(session)) => session,
        Ok(None) | Err(crate::auth::Refusal::SignIn) => return Err(ApiError::sign_in()),
        Err(crate::auth::Refusal::NotFromClient) => {
            return Err(error(
                403,
                "not_from_client",
                "Changes must come from the Ortus client (X-Requested-With: ortus).",
            ))
        }
        Err(_) => return Err(ApiError::forbidden()),
    };
    let method = request.method.to_ascii_uppercase();
    if method != "GET" {
        crate::auth::step_up::require(console.store.as_ref(), &session).await?;
    }
    let path = request
        .request_uri
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .strip_prefix(PREFIX)
        .unwrap_or_default()
        .to_string();
    let parts: Vec<&str> = path.split('/').collect();
    let directory = workspaces.directory();
    let me = &session.user;
    match (method.as_str(), parts.as_slice()) {
        ("GET", ["workspaces"]) => {
            let query = request
                .request_uri
                .split_once("?q=")
                .map(|(_, q)| q.split('&').next().unwrap_or_default().to_ascii_lowercase())
                .unwrap_or_default();
            Ok(ok(
                &json!({ "workspaces": directory.list(&query, 500).await.map_err(internal)? }),
            ))
        }
        ("GET", ["summary"]) => Ok(ok(&directory.summary(now_ms()).await.map_err(internal)?)),
        ("POST", ["workspaces", name, "plan"]) => {
            #[derive(Deserialize)]
            struct Plan {
                plan: String,
                #[serde(default)]
                seats: i64,
                #[serde(default)]
                storage_addon_gb: i64,
            }
            let input: Plan = crate::api::body(request)?;
            let id = directory
                .set_plan(name, &input.plan, input.seats, input.storage_addon_gb)
                .await
                .map_err(|e| error(400, "bad_plan", &e))?;
            workspaces
                .refresh_limits(&id, now_ms())
                .await
                .map_err(internal)?;
            audit(console, me, "console.plan", name, json!({"plan": input.plan, "seats": input.seats, "storage_addon_gb": input.storage_addon_gb})).await;
            Ok(ok(&json!({ "workspace": name })))
        }
        ("POST", ["workspaces", name, "unlimited"]) => {
            let on = flag(request)?;
            let id = directory
                .set_unlimited(name, on, &me.email, now_ms())
                .await
                .map_err(|e| error(404, "not_found", &e))?;
            workspaces
                .refresh_limits(&id, now_ms())
                .await
                .map_err(internal)?;
            audit(console, me, "console.unlimited", name, json!({"on": on})).await;
            Ok(ok(&json!({ "workspace": name, "unlimited": on })))
        }
        ("POST", ["workspaces", name, "suspended"]) => {
            let on = flag(request)?;
            if Some(*name) == console_name(workspaces).as_deref() {
                return Err(error(
                    409,
                    "console",
                    "The console's own workspace is never suspended.",
                ));
            }
            directory
                .set_suspended(name, on)
                .await
                .map_err(|e| error(404, "not_found", &e))?;
            if on {
                workspaces.close_by_name(name);
            }
            audit(console, me, "console.suspended", name, json!({"on": on})).await;
            Ok(ok(&json!({ "workspace": name, "suspended": on })))
        }
        ("GET", ["workspaces", name, "points"]) => {
            let points = workspaces
                .points_of(name)
                .await
                .map_err(|e| error(404, "not_found", &e))?;
            Ok(ok(&json!({ "workspace": name, "points": points })))
        }
        // Back to a restore point: only a suspended workspace (closed, so
        // nothing writes to it); what it held is moved aside, not deleted.
        ("POST", ["workspaces", name, "restore"]) => {
            #[derive(Deserialize)]
            struct Point {
                point: String,
            }
            let input: Point = crate::api::body(request)?;
            let aside = workspaces
                .restore(name, &input.point, now_ms())
                .await
                .map_err(|e| error(409, "not_restored", &e))?;
            audit(
                console,
                me,
                "console.restore",
                name,
                json!({"point": input.point, "aside": aside.display().to_string()}),
            )
            .await;
            Ok(ok(&json!({ "workspace": name, "point": input.point })))
        }
        ("POST", ["people", "unlimited"]) => {
            #[derive(Deserialize)]
            struct Person {
                email: String,
                on: bool,
            }
            let input: Person = crate::api::body(request)?;
            if !input.email.contains('@') {
                return Err(ApiError::bad_request("Give an email address."));
            }
            directory
                .set_unlimited_person(&input.email, input.on, &me.email, now_ms())
                .await
                .map_err(internal)?;
            for id in directory.owned_by(&input.email).await.map_err(internal)? {
                workspaces
                    .refresh_limits(&id, now_ms())
                    .await
                    .map_err(internal)?;
            }
            audit(
                console,
                me,
                "console.unlimited_person",
                &input.email,
                json!({"on": input.on}),
            )
            .await;
            Ok(ok(
                &json!({ "email": input.email.to_ascii_lowercase(), "unlimited": input.on }),
            ))
        }
        _ => Err(ApiError::not_found("There is nothing here.")),
    }
}

fn internal(e: String) -> ApiError {
    eprintln!("ortus: console: {e}");
    ApiError::internal()
}

fn flag(request: &Request) -> Result<bool, ApiError> {
    #[derive(Deserialize)]
    struct On {
        on: bool,
    }
    Ok(crate::api::body::<On>(request)?.on)
}

async fn audit(
    console: &Instance,
    me: &crate::auth::accounts::User,
    action: &str,
    target: &str,
    detail: Value,
) {
    crate::auth::audit(
        console,
        crate::audit::Event::new(action, crate::audit::Outcome::Done)
            .by(&me.id)
            .on(target)
            .with(detail),
    )
    .await;
}

/// The console workspace's name, if there is a console.
pub fn console_name(workspaces: &Workspaces) -> Option<String> {
    workspaces
        .base()
        .var("ORTUS_HOSTED_CONSOLE")
        .map(|n| n.trim().to_ascii_lowercase())
}
