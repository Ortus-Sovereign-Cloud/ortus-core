//! Billing of hosted Ortus through Stripe Managed Payments (Stripe sells
//! to the buyer and handles VAT, receipts and disputes). Billing only
//! ever sets a workspace's plan and seats; it never deletes or locks
//! anything, and a lapsed subscription drops to the Free plan's limits.
//!
//! - A workspace's owner, on its own address: `GET /api/v1/workspace/billing`
//!   (plan, seats used and bought, status), `POST .../billing/checkout`
//!   (`{interval: month|year, seats}`: a Stripe Checkout Session for Team),
//!   `POST .../billing/portal` (Stripe's customer portal: card, invoices,
//!   cancel), `POST .../billing/storage` (`{blocks}` of 50 GB on top of a
//!   running subscription), `POST .../billing/seats` (`{seats}`: more invoiced at once,
//!   fewer from the next renewal; never below the seats in use).
//! - Stripe, at the front: `POST /api/v1/hosted/billing/stripe`. The
//!   signature (`Stripe-Signature`, HMAC-SHA256 of `"<t>.<body>"`, `t`
//!   within five minutes) is checked before anything is parsed; events
//!   count once (by id; one whose handling failed is forgotten, so Stripe's
//!   retry is applied); a subscription event applies the subscription as
//!   Stripe has it now (events come out of order); while a workspace's
//!   subscription pays, another subscription's events do not change its
//!   plan; an event of the other mode (test or live) is ignored.
//!
//! Settings: `ORTUS_HOSTED_STRIPE_KEY` (secret or restricted key),
//! `ORTUS_HOSTED_STRIPE_WEBHOOK_SECRET`, `ORTUS_HOSTED_STRIPE_LIVE=1` for
//! live mode (test mode otherwise), `ORTUS_HOSTED_STRIPE_API` (tests).
//! Prices are found by lookup key: `ortus_team_monthly`, `ortus_team_yearly`,
//! and `ortus_storage_50gb_monthly` for storage on top (€5 per 50 GB).

use std::sync::Arc;

use rust_web_server::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::api::{ok, ApiError};
use crate::hosted::Workspaces;
use crate::instance::Instance;
use crate::program::now_ms;
use crate::storage::Migration;

/// What billing keeps in the directory's database.
pub(crate) const MIGRATION: Migration = Migration {
    version: 5,
    name: "billing: each workspace's Stripe customer and subscription; events seen",
    sql: "CREATE TABLE hosted_billing (
        id TEXT PRIMARY KEY,
        customer TEXT,
        subscription TEXT,
        status TEXT NOT NULL,
        interval TEXT,
        period_end BIGINT,
        last_event BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
    );
    CREATE INDEX hosted_billing_subscription ON hosted_billing (subscription);
    CREATE TABLE hosted_billing_events (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        outcome TEXT NOT NULL,
        received_at BIGINT NOT NULL
    )",
};

/// When a cancelled subscription ends (it keeps its plan until then).
pub(crate) const MIGRATION_CANCEL_AT: Migration = Migration {
    version: 6,
    name: "billing: when a cancelled subscription ends",
    sql: "ALTER TABLE hosted_billing ADD COLUMN cancel_at BIGINT",
};

/// Where an owner manages billing, on the workspace's own address.
pub const OWNER_PREFIX: &str = "/api/v1/workspace/billing";
/// Where Stripe sends events, at the front.
pub const WEBHOOK_PATH: &str = "/api/v1/hosted/billing/stripe";

/// The price of 50 GB more storage a month, by lookup key.
const STORAGE_PRICE: &str = "ortus_storage_50gb_monthly";

/// Statuses under which a subscription keeps its plan.
const PAYING: &[&str] = &["active", "trialing", "past_due"];

struct Stripe {
    key: String,
    api: String,
    live: bool,
}

fn stripe(workspaces: &Workspaces) -> Option<Stripe> {
    let base = workspaces.base();
    Some(Stripe {
        key: base.var("ORTUS_HOSTED_STRIPE_KEY")?,
        api: base
            .var("ORTUS_HOSTED_STRIPE_API")
            .unwrap_or_else(|| "https://api.stripe.com".into())
            .trim_end_matches('/')
            .to_string(),
        live: base
            .var("ORTUS_HOSTED_STRIPE_LIVE")
            .is_some_and(|v| v == "1"),
    })
}

fn error(status: u16, code: &'static str, message: &str) -> ApiError {
    ApiError {
        status,
        code,
        message: message.into(),
    }
}

fn off() -> ApiError {
    error(
        503,
        "billing_off",
        "Buying is not open yet on this installation.",
    )
}

/// `a=1&b=2`, each name and value percent-encoded.
fn form_encode(form: &[(String, String)]) -> String {
    let encode = |text: &str| -> String {
        text.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    form.iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

impl Stripe {
    /// A form-encoded call to Stripe's API; its JSON answer.
    async fn call(
        &self,
        method: &str,
        path: &str,
        form: &[(String, String)],
    ) -> Result<Value, ApiError> {
        let client = crate::http::client().map_err(|e| {
            eprintln!("ortus: billing: {e}");
            ApiError::internal()
        })?;
        let encoded = form_encode(form);
        let request = match method {
            "GET" => client.get(format!("{}{path}?{encoded}", self.api)),
            "DELETE" => client.delete(format!("{}{path}", self.api)),
            _ => client
                .post(format!("{}{path}", self.api))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(encoded),
        };
        let response = request
            .bearer_auth(&self.key)
            .header("Stripe-Version", "2026-10-28.endive")
            .send()
            .await
            .map_err(|e| {
                eprintln!("ortus: billing: Stripe: {e}");
                error(
                    502,
                    "billing_unreachable",
                    "The payment service did not answer. Try again in a while.",
                )
            })?;
        let status = response.status();
        let body: Value = response
            .bytes()
            .await
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        if !status.is_success() {
            eprintln!(
                "ortus: billing: Stripe {path}: {status} {}",
                body["error"]["message"].as_str().unwrap_or_default()
            );
            return Err(error(
                502,
                "billing_refused",
                "The payment service refused. Try again, or write to support.",
            ));
        }
        Ok(body)
    }

    /// The price with `lookup_key`.
    async fn price(&self, lookup_key: &str) -> Result<String, ApiError> {
        let prices = self
            .call(
                "GET",
                "/v1/prices",
                &[
                    ("lookup_keys[]".into(), lookup_key.into()),
                    ("active".into(), "true".into()),
                ],
            )
            .await?;
        prices["data"][0]["id"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| {
                eprintln!("ortus: billing: no active price with lookup key {lookup_key}");
                off()
            })
    }
}

// --- The owner's side ---

/// Answers an owner's billing call on their workspace's address.
pub async fn owner(
    workspaces: &Workspaces,
    instance: &Arc<Instance>,
    request: &Request,
) -> Response {
    match owner_call(workspaces, instance, request).await {
        Ok(response) => response,
        Err(e) => e.response(request),
    }
}

async fn owner_call(
    workspaces: &Workspaces,
    instance: &Arc<Instance>,
    request: &Request,
) -> Result<Response, ApiError> {
    let session = match crate::auth::check(request, instance, crate::auth::Access::Owner).await {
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
    let id = workspace_id(instance).ok_or_else(ApiError::internal)?;
    let directory = workspaces.directory();
    let path = request
        .request_uri
        .split(['?', '#'])
        .next()
        .unwrap_or_default();
    let method = request.method.to_ascii_uppercase();
    match (method.as_str(), path.trim_start_matches(OWNER_PREFIX)) {
        ("GET", "" | "/") => {
            let plan = directory.plan(&id).await.map_err(internal)?;
            let billing = directory.billing(&id).await.map_err(internal)?;
            let used = crate::plans::seats_used(instance.store.as_ref()).await?;
            let limits = instance.limits();
            Ok(ok(&json!({
                "plan": limits.plan,
                "seats": limits.seats,
                "seats_used": used,
                "seats_bought": plan.seats,
                "storage_bytes": limits.storage_bytes,
                "stored_bytes": crate::plans::stored_bytes(instance).await,
                "status": billing.as_ref().map(|b| b.status.clone()),
                "interval": billing.as_ref().and_then(|b| b.interval.clone()),
                "period_end": billing.as_ref().and_then(|b| b.period_end),
                "cancel_at": billing.as_ref().and_then(|b| b.cancel_at),
                "storage_blocks": plan.storage_addon_gb / 50,
                "can_buy": stripe(workspaces).is_some(),
                "unlimited": limits.is_unlimited(),
            })))
        }
        ("POST", "/checkout") => {
            #[derive(Deserialize)]
            struct Buy {
                interval: String,
                seats: i64,
                /// Storage on top, in blocks of 50 GB (monthly).
                #[serde(default)]
                storage_blocks: i64,
            }
            let input: Buy = crate::api::body(request)?;
            let stripe = stripe(workspaces).ok_or_else(off)?;
            let used = crate::plans::seats_used(instance.store.as_ref()).await?;
            if input.seats < used.max(1) || input.seats > 10_000 {
                return Err(error(
                    400,
                    "seats",
                    &format!("Buy at least the {used} seats in use."),
                ));
            }
            let lookup = match input.interval.as_str() {
                "month" => "ortus_team_monthly",
                "year" => "ortus_team_yearly",
                _ => return Err(ApiError::bad_request("The interval is month or year.")),
            };
            if directory
                .billing(&id)
                .await
                .map_err(internal)?
                .is_some_and(|b| PAYING.contains(&b.status.as_str()) && b.subscription.is_some())
            {
                return Err(error(
                    409,
                    "already_paying",
                    "This workspace already has a subscription: change seats or storage instead.",
                ));
            }
            let price = stripe.price(lookup).await?;
            let contact = directory.contact(&id).await.map_err(internal)?;
            let back = format!("{}/admin/billing", instance.config.public_url);
            let mut form = vec![
                ("mode".to_string(), "subscription".to_string()),
                ("managed_payments[enabled]".into(), "true".into()),
                ("line_items[0][price]".into(), price),
                ("line_items[0][quantity]".into(), input.seats.to_string()),
                ("client_reference_id".into(), id.clone()),
                ("metadata[workspace]".into(), id.clone()),
                ("subscription_data[metadata][workspace]".into(), id.clone()),
                ("success_url".into(), format!("{back}?bought")),
                ("cancel_url".into(), back),
            ];
            if input.storage_blocks > 0 {
                if input.storage_blocks > 1000 {
                    return Err(ApiError::bad_request("At most 1,000 blocks of storage."));
                }
                let storage = stripe.price(STORAGE_PRICE).await?;
                form.push(("line_items[1][price]".into(), storage));
                form.push((
                    "line_items[1][quantity]".into(),
                    input.storage_blocks.to_string(),
                ));
            }
            if let Some(customer) = directory
                .billing(&id)
                .await
                .map_err(internal)?
                .and_then(|b| b.customer)
            {
                form.push(("customer".into(), customer));
            } else if let Some(email) = contact.or_else(|| Some(session.user.email.clone())) {
                form.push(("customer_email".into(), email));
            }
            let made = stripe.call("POST", "/v1/checkout/sessions", &form).await?;
            let url = made["url"].as_str().ok_or_else(ApiError::internal)?;
            Ok(ok(&json!({ "url": url })))
        }
        ("POST", "/seats") => {
            #[derive(Deserialize)]
            struct Seats {
                seats: i64,
            }
            let input: Seats = crate::api::body(request)?;
            let stripe = stripe(workspaces).ok_or_else(off)?;
            let used = crate::plans::seats_used(instance.store.as_ref()).await?;
            if input.seats < used.max(1) || input.seats > 10_000 {
                return Err(error(
                    400,
                    "seats",
                    &format!("Keep at least the {used} seats in use."),
                ));
            }
            let billing = directory.billing(&id).await.map_err(internal)?;
            let subscription = billing
                .filter(|b| PAYING.contains(&b.status.as_str()))
                .and_then(|b| b.subscription)
                .ok_or_else(|| {
                    error(
                        409,
                        "no_subscription",
                        "This workspace has no subscription to change: buy Team first.",
                    )
                })?;
            let current = stripe
                .call("GET", &format!("/v1/subscriptions/{subscription}"), &[])
                .await?;
            let team = item_of(&current, |k| k.starts_with("ortus_team"))
                .ok_or_else(ApiError::internal)?;
            let item = team["id"]
                .as_str()
                .ok_or_else(ApiError::internal)?
                .to_string();
            let had = team["quantity"].as_i64().unwrap_or(0);
            // More seats are invoiced at once (prorated); fewer take effect
            // with no credit, the lower price from the next renewal.
            let proration = if input.seats > had {
                "always_invoice"
            } else {
                "none"
            };
            let mut form = vec![
                ("items[0][id]".to_string(), item),
                ("items[0][quantity]".into(), input.seats.to_string()),
                ("proration_behavior".into(), proration.into()),
            ];
            if input.seats > had {
                form.push(("payment_behavior".into(), "pending_if_incomplete".into()));
            }
            let changed = stripe
                .call("POST", &format!("/v1/subscriptions/{subscription}"), &form)
                .await?;
            paid_or_pending(&changed)?;
            Ok(ok(&json!({ "seats": input.seats })))
        }
        // Storage on top of a running subscription, in blocks of 50 GB:
        // more invoiced at once (prorated), fewer or none from the renewal.
        ("POST", "/storage") => {
            #[derive(Deserialize)]
            struct Storage {
                blocks: i64,
            }
            let input: Storage = crate::api::body(request)?;
            if !(0..=1000).contains(&input.blocks) {
                return Err(ApiError::bad_request("From 0 to 1,000 blocks of storage."));
            }
            let stripe = stripe(workspaces).ok_or_else(off)?;
            let subscription = directory
                .billing(&id)
                .await
                .map_err(internal)?
                .filter(|b| PAYING.contains(&b.status.as_str()))
                .and_then(|b| b.subscription)
                .ok_or_else(|| {
                    error(
                        409,
                        "no_subscription",
                        "This workspace has no subscription to change: buy Team first.",
                    )
                })?;
            let current = stripe
                .call("GET", &format!("/v1/subscriptions/{subscription}"), &[])
                .await?;
            let existing = item_of(&current, |k| k == STORAGE_PRICE);
            let had = existing
                .as_ref()
                .and_then(|i| i["quantity"].as_i64())
                .unwrap_or(0);
            let proration = if input.blocks > had {
                "always_invoice"
            } else {
                "none"
            };
            let mut form = vec![("proration_behavior".to_string(), proration.to_string())];
            match (
                existing.and_then(|i| i["id"].as_str().map(str::to_string)),
                input.blocks,
            ) {
                (None, 0) => return Ok(ok(&json!({ "blocks": 0 }))),
                (Some(item), 0) => {
                    form.push(("items[0][id]".into(), item));
                    form.push(("items[0][deleted]".into(), "true".into()));
                }
                (Some(item), n) => {
                    form.push(("items[0][id]".into(), item));
                    form.push(("items[0][quantity]".into(), n.to_string()));
                }
                (None, n) => {
                    form.push(("items[0][price]".into(), stripe.price(STORAGE_PRICE).await?));
                    form.push(("items[0][quantity]".into(), n.to_string()));
                }
            }
            // More is only applied once it is paid: a declined card leaves
            // the subscription as it was (and not past due).
            if input.blocks > had {
                form.push(("payment_behavior".into(), "pending_if_incomplete".into()));
            }
            let changed = stripe
                .call("POST", &format!("/v1/subscriptions/{subscription}"), &form)
                .await?;
            paid_or_pending(&changed)?;
            Ok(ok(&json!({ "blocks": input.blocks })))
        }
        ("GET", "/prices") => {
            // What a seat and a block of storage cost, as Stripe has them.
            let stripe = stripe(workspaces).ok_or_else(off)?;
            let mut out = serde_json::Map::new();
            for (name, key) in [
                ("team_month", "ortus_team_monthly"),
                ("team_year", "ortus_team_yearly"),
                ("storage_month", STORAGE_PRICE),
            ] {
                let found = stripe
                    .call(
                        "GET",
                        "/v1/prices",
                        &[
                            ("lookup_keys[]".into(), key.into()),
                            ("active".into(), "true".into()),
                        ],
                    )
                    .await?;
                let price = &found["data"][0];
                if price.is_object() {
                    out.insert(
                        name.into(),
                        json!({
                            "amount": price["unit_amount"],
                            "currency": price["currency"],
                            "tax": price["tax_behavior"],
                        }),
                    );
                }
            }
            Ok(ok(&Value::Object(out)))
        }
        ("GET", "/invoices") => {
            // The last invoices with their PDFs; none before the first buy.
            let customer = directory
                .billing(&id)
                .await
                .map_err(internal)?
                .and_then(|b| b.customer);
            let Some(customer) = customer else {
                return Ok(ok(&json!({ "invoices": [] })));
            };
            let stripe = stripe(workspaces).ok_or_else(off)?;
            let found = stripe
                .call(
                    "GET",
                    "/v1/invoices",
                    &[("customer".into(), customer), ("limit".into(), "12".into())],
                )
                .await?;
            let invoices: Vec<Value> = found["data"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|i| i["status"] != "draft")
                .map(|i| {
                    json!({
                        "at": i["created"].as_i64().map(|t| t * 1000),
                        "for": i["lines"]["data"][0]["description"],
                        "amount": i["total"],
                        "currency": i["currency"],
                        "status": i["status"],
                        "pdf": i["invoice_pdf"],
                    })
                })
                .collect();
            Ok(ok(&json!({ "invoices": invoices })))
        }
        ("POST", "/portal") => {
            let stripe = stripe(workspaces).ok_or_else(off)?;
            let customer = directory
                .billing(&id)
                .await
                .map_err(internal)?
                .and_then(|b| b.customer)
                .ok_or_else(|| {
                    error(409, "no_customer", "This workspace has bought nothing yet.")
                })?;
            let made = stripe
                .call(
                    "POST",
                    "/v1/billing_portal/sessions",
                    &[
                        ("customer".into(), customer),
                        (
                            "return_url".into(),
                            format!("{}/admin/billing", instance.config.public_url),
                        ),
                    ],
                )
                .await?;
            let url = made["url"].as_str().ok_or_else(ApiError::internal)?;
            Ok(ok(&json!({ "url": url })))
        }
        _ => Err(ApiError::not_found("There is nothing here.")),
    }
}

/// The subscription item whose price's lookup key matches.
fn item_of(subscription: &Value, key: impl Fn(&str) -> bool) -> Option<Value> {
    subscription["items"]["data"]
        .as_array()?
        .iter()
        .find(|i| i["price"]["lookup_key"].as_str().is_some_and(&key))
        .cloned()
}

/// An increase made with `pending_if_incomplete` whose payment did not go
/// through: Stripe keeps it as a pending update and nothing changes.
fn paid_or_pending(subscription: &Value) -> Result<(), ApiError> {
    if subscription["pending_update"].is_object() {
        return Err(error(
            402,
            "payment_declined",
            "The payment did not go through, so nothing changed. Change the card in the billing portal and try again.",
        ));
    }
    Ok(())
}

/// Before a workspace is deleted: its paying subscription is cancelled at
/// once (nothing more is charged; the billing portal goes with the
/// workspace). An error leaves the workspace in place.
pub async fn end_for_deletion(workspaces: &Workspaces, id: &str) -> Result<(), String> {
    let Some(billing) = workspaces.directory().billing(id).await? else {
        return Ok(());
    };
    let Some(subscription) = billing
        .subscription
        .filter(|_| PAYING.contains(&billing.status.as_str()) || billing.status == "incomplete")
    else {
        return Ok(());
    };
    let stripe =
        stripe(workspaces).ok_or("billing is off, so the subscription cannot be cancelled")?;
    stripe
        .call("DELETE", &format!("/v1/subscriptions/{subscription}"), &[])
        .await
        .map(|_| ())
        .map_err(|e| format!("cancelling {subscription}: {}", e.message))
}

fn internal(e: String) -> ApiError {
    eprintln!("ortus: billing: {e}");
    ApiError::internal()
}

/// A hosted workspace's id: its data directory's name.
fn workspace_id(instance: &Instance) -> Option<String> {
    instance
        .config
        .data_dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_string)
}

// --- Stripe's side ---

/// Whether `header` (`t=…,v1=…`) signs `body` with `secret`, within five
/// minutes of `now_ms`.
pub fn signed(header: &str, body: &[u8], secret: &str, now_ms: i64) -> bool {
    let mut at = None;
    let mut signatures = Vec::new();
    for part in header.split(',') {
        match part.trim().split_once('=') {
            Some(("t", t)) => at = t.parse::<i64>().ok(),
            Some(("v1", v)) => signatures.push(v.to_string()),
            _ => {}
        }
    }
    let Some(at) = at else { return false };
    if (now_ms / 1000 - at).abs() > 300 {
        return false;
    }
    let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, secret.as_bytes());
    let mut signed_payload = format!("{at}.").into_bytes();
    signed_payload.extend_from_slice(body);
    let expected = hex::encode(aws_lc_rs::hmac::sign(&key, &signed_payload).as_ref());
    signatures.iter().any(|s| {
        s.len() == expected.len()
            && s.bytes()
                .zip(expected.bytes())
                .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                == 0
    })
}

/// Answers one delivery from Stripe at the front.
pub async fn webhook(workspaces: &Workspaces, request: &Request) -> Response {
    let answer = |status: u16, outcome: &str| {
        Response::get_response(
            if status == 200 {
                STATUS_CODE_REASON_PHRASE.n200_ok
            } else if status == 400 {
                STATUS_CODE_REASON_PHRASE.n400_bad_request
            } else {
                STATUS_CODE_REASON_PHRASE.n500_internal_server_error
            },
            None,
            Some(vec![rust_web_server::range::Range::get_content_range(
                json!({ "outcome": outcome }).to_string().into_bytes(),
                "application/json".into(),
            )]),
        )
    };
    let (Some(stripe), Some(secret)) = (
        stripe(workspaces),
        workspaces.base().var("ORTUS_HOSTED_STRIPE_WEBHOOK_SECRET"),
    ) else {
        return answer(400, "billing_off");
    };
    let header = request
        .headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case("stripe-signature"))
        .map(|h| h.value.to_string())
        .unwrap_or_default();
    let body = request.body.as_bytes();
    // Before anything is parsed.
    if !signed(&header, body, &secret, now_ms()) {
        return answer(400, "bad_signature");
    }
    let Ok(event) = serde_json::from_slice::<Value>(body) else {
        return answer(400, "bad_event");
    };
    match apply(workspaces, &stripe, &event).await {
        Ok(outcome) => answer(200, outcome),
        Err(e) => {
            // Stripe sends it again: forget it, so the retry is applied
            // (applying is idempotent: the subscription is read afresh).
            eprintln!("ortus: billing: {e}");
            if let Some(id) = event["id"].as_str() {
                let _ = workspaces.directory().forget_event(id).await;
            }
            answer(500, "error")
        }
    }
}

/// Applies one verified event; answers what came of it.
async fn apply(
    workspaces: &Workspaces,
    stripe: &Stripe,
    event: &Value,
) -> Result<&'static str, String> {
    let directory = workspaces.directory();
    let id = event["id"].as_str().unwrap_or_default();
    let kind = event["type"].as_str().unwrap_or_default();
    let created = event["created"].as_i64().unwrap_or(0);
    if event["livemode"].as_bool() != Some(stripe.live) {
        return Ok("other_mode");
    }
    if !directory.first_time(id, kind, now_ms()).await? {
        return Ok("duplicate");
    }
    let object = &event["data"]["object"];
    let outcome = match kind {
        "checkout.session.completed" => {
            let ws = object["client_reference_id"].as_str().unwrap_or_default();
            if !directory.exists(ws).await? {
                return directory
                    .outcome(id, "unmatched")
                    .await
                    .map(|_| "unmatched");
            }
            directory
                .link_billing(
                    ws,
                    object["customer"].as_str(),
                    object["subscription"].as_str(),
                    now_ms(),
                )
                .await?;
            "linked"
        }
        k if k.starts_with("customer.subscription.") => {
            let subscription = object["id"].as_str().unwrap_or_default();
            // Events can arrive out of order (and several in one second):
            // apply the subscription as it is now, not as the event saw it.
            let fresh = if subscription.is_empty() {
                Value::Null
            } else {
                stripe
                    .call("GET", &format!("/v1/subscriptions/{subscription}"), &[])
                    .await
                    .map_err(|e| format!("reading {subscription}: {}", e.message))?
            };
            let current = fresh["id"].as_str() == Some(subscription) && fresh["status"].is_string();
            let (object, created) = if current {
                // As it is now: later than any event.
                (&fresh, now_ms() / 1000)
            } else {
                (object, created)
            };
            let named = object["metadata"]["workspace"]
                .as_str()
                .or(event["data"]["object"]["metadata"]["workspace"].as_str())
                .unwrap_or_default();
            let ws = if directory.exists(named).await? {
                Some(named.to_string())
            } else {
                directory.by_subscription(subscription).await?
            };
            let Some(ws) = ws else {
                return directory
                    .outcome(id, "unmatched")
                    .await
                    .map(|_| "unmatched");
            };
            let status = match (k, object["status"].as_str()) {
                (_, Some("canceled")) | ("customer.subscription.deleted", None) => "canceled",
                (_, Some("paused")) | ("customer.subscription.paused", None) => "paused",
                (_, Some(status)) => status,
                (_, None) => "incomplete",
            };
            // One subscription per workspace: while it pays, another one's
            // events (a second purchase, now ending) do not change the plan.
            if let Some(linked) = directory.billing(&ws).await? {
                let other = linked
                    .subscription
                    .as_deref()
                    .is_some_and(|s| s != subscription);
                if other && PAYING.contains(&linked.status.as_str()) && !PAYING.contains(&status) {
                    return directory
                        .outcome(id, "other_subscription")
                        .await
                        .map(|_| "other_subscription");
                }
            }
            // The Team price's quantity is the seats; the storage price's,
            // blocks of 50 GB on top.
            let items = object["items"]["data"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let by_key = |key: &str| {
                items
                    .iter()
                    .find(|i| i["price"]["lookup_key"].as_str() == Some(key))
                    .cloned()
            };
            let item = items
                .iter()
                .find(|i| {
                    i["price"]["lookup_key"]
                        .as_str()
                        .is_some_and(|k| k.starts_with("ortus_team"))
                })
                .cloned()
                .unwrap_or_else(|| object["items"]["data"][0].clone());
            let item = &item;
            let seats = item["quantity"].as_i64().unwrap_or(1);
            let storage_gb = by_key(STORAGE_PRICE)
                .and_then(|i| i["quantity"].as_i64())
                .unwrap_or(0)
                * 50;
            let interval = item["price"]["recurring"]["interval"].as_str();
            let period_end = item["current_period_end"]
                .as_i64()
                .or(object["current_period_end"].as_i64())
                .map(|s| s * 1000);
            // Cancelled for later: it ends then (keeping its plan till then).
            let cancel_at = object["cancel_at"].as_i64().map(|s| s * 1000).or_else(|| {
                object["cancel_at_period_end"]
                    .as_bool()
                    .filter(|c| *c)
                    .and(period_end)
            });
            if !directory
                .subscription_update(
                    &ws,
                    object["customer"].as_str(),
                    subscription,
                    status,
                    interval,
                    period_end,
                    cancel_at,
                    created,
                    now_ms(),
                )
                .await?
            {
                return directory.outcome(id, "stale").await.map(|_| "stale");
            }
            let paying = PAYING.contains(&status);
            directory
                .set_plan_by_id(
                    &ws,
                    if paying { "team" } else { "free" },
                    if paying { seats } else { 0 },
                    if paying { storage_gb } else { 0 },
                )
                .await?;
            workspaces.refresh_limits(&ws, now_ms()).await?;
            if paying {
                "team"
            } else {
                "free"
            }
        }
        // A declined increase (a pending update) changes nothing: the
        // subscription stays as it was, and is not past due.
        "invoice.payment_failed"
            if object["billing_reason"].as_str() == Some("subscription_update") =>
        {
            "pending_change"
        }
        "invoice.payment_failed" | "invoice.paid" => {
            let subscription = object["subscription"]
                .as_str()
                .or(object["parent"]["subscription_details"]["subscription"].as_str())
                .unwrap_or_default();
            match directory.by_subscription(subscription).await? {
                Some(ws) => {
                    directory
                        .set_billing_status(
                            &ws,
                            if kind == "invoice.paid" {
                                "active"
                            } else {
                                "past_due"
                            },
                            now_ms(),
                        )
                        .await?;
                    "status"
                }
                None => "unmatched",
            }
        }
        _ => "ignored",
    };
    directory.outcome(id, outcome).await?;
    Ok(outcome)
}

/// A workspace's billing row.
#[derive(Clone, Debug)]
pub struct Billing {
    pub customer: Option<String>,
    pub subscription: Option<String>,
    pub status: String,
    pub interval: Option<String>,
    pub period_end: Option<i64>,
    /// When a cancelled subscription ends (ms).
    pub cancel_at: Option<i64>,
}
