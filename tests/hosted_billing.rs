//! Billing of hosted Ortus through Stripe (a fake Stripe here): the owner
//! buys Team; Stripe's signed events set the plan and seats, at once, once
//! each and in order; a lapsed subscription drops to Free, nothing lost.

use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

use ortus_core::auth::accounts::Role;
use ortus_core::config::{Config, Vars};
use ortus_core::hosted::{HostedApp, Settings, Workspaces};
use ortus_core::instance::testing_auth::signed_in;
use rust_web_server::test_client::{TestClient, TestResponse};
use serde_json::{json, Value};

const SECRET: &str = "whsec_test_secret";

/// A fake of Stripe's API: canned answers, and what it was sent.
fn fake_stripe() -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            // The head, then the body by its length.
            loop {
                let n = stream.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let length = head
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if body.len() >= length {
                        break;
                    }
                }
            }
            let text = String::from_utf8_lossy(&buf).to_string();
            let first = text.lines().next().unwrap_or_default().to_string();
            log.lock().unwrap().push(text.clone());
            let answer = if first.starts_with("GET /v1/prices") && first.contains("storage") {
                json!({"data": [{"id": "price_storage_50", "unit_amount": 500, "currency": "eur", "tax_behavior": "exclusive"}]})
            } else if first.starts_with("GET /v1/prices") && first.contains("yearly") {
                json!({"data": [{"id": "price_team_year", "unit_amount": 6000, "currency": "eur", "tax_behavior": "exclusive"}]})
            } else if first.starts_with("GET /v1/prices") {
                json!({"data": [{"id": "price_team_month", "unit_amount": 600, "currency": "eur", "tax_behavior": "exclusive"}]})
            } else if first.starts_with("GET /v1/invoices") {
                json!({"data": [
                    {"created": 1_796_000_000, "total": 110_700, "currency": "eur", "status": "paid", "invoice_pdf": "https://pay.stripe.test/i/1.pdf", "lines": {"data": [{"description": "15 × Ortus Team (yearly)"}]}},
                    {"created": 1_795_000_000, "total": 0, "currency": "eur", "status": "draft", "lines": {"data": []}}
                ]})
            } else if first.starts_with("POST /v1/checkout/sessions") {
                json!({"id": "cs_1", "url": "https://checkout.stripe.test/cs_1"})
            } else if first.starts_with("GET /v1/subscriptions/sub_fresh") {
                // Stripe's current state, newer than the event that named it.
                json!({"id": "sub_fresh", "customer": "cus_1", "status": "active",
                "items": {"data": [
                    {"id": "si_f", "quantity": 7, "current_period_end": 1_900_000_000, "price": {"lookup_key": "ortus_team_monthly", "recurring": {"interval": "month"}}}
                ]}})
            } else if first.starts_with("GET /v1/subscriptions/sub_broken") {
                json!({"error": {"message": "down"}})
            } else if first.starts_with("GET /v1/subscriptions/sub_1") {
                json!({"id": "sub_1", "items": {"data": [
                    {"id": "si_storage", "quantity": 2, "price": {"lookup_key": "ortus_storage_50gb_monthly"}},
                    {"id": "si_1", "quantity": 5, "price": {"lookup_key": "ortus_team_monthly"}}
                ]}})
            } else if first.starts_with("POST /v1/subscriptions/sub_1")
                && text.contains("quantity%5D=99")
            {
                // A declined card on an increase: kept as a pending update.
                json!({"id": "sub_1", "pending_update": {"expires_at": 1}})
            } else if first.starts_with("POST /v1/subscriptions/sub_1") {
                json!({"id": "sub_1"})
            } else if first.starts_with("POST /v1/billing_portal/sessions") {
                json!({"url": "https://billing.stripe.test/portal"})
            } else {
                json!({})
            };
            let body = answer.to_string();
            let status = if first.contains("sub_broken") {
                "500 Internal Server Error"
            } else {
                "200 OK"
            };
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (port, seen)
}

fn signature(body: &str) -> String {
    let t = ortus_core::program::now_ms() / 1000;
    let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, SECRET.as_bytes());
    let tag = aws_lc_rs::hmac::sign(&key, format!("{t}.{body}").as_bytes());
    format!("t={t},v1={}", hex::encode(tag.as_ref()))
}

#[test]
fn an_owner_buys_team_and_stripes_events_set_the_plan() {
    let (port, seen) = fake_stripe();
    let root = std::env::temp_dir().join(format!(
        "ortus-hosted-billing-{}",
        ortus_core::auth::random_hex(6)
    ));
    let dir = root.to_string_lossy().to_string();
    let mut base = Config::load(None, &|name| match name {
        "ORTUS_DATA_DIR" => Some(dir.clone()),
        "ORTUS_APPS_OFF" => Some("none".into()),
        _ => None,
    })
    .unwrap();
    base.vars = Vars::Own(
        [
            ("ORTUS_HOSTED_STRIPE_KEY", "sk_test_fake".to_string()),
            ("ORTUS_HOSTED_STRIPE_WEBHOOK_SECRET", SECRET.to_string()),
            (
                "ORTUS_HOSTED_STRIPE_API",
                format!("http://127.0.0.1:{port}"),
            ),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect(),
    );
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let workspaces = rt
        .block_on(Workspaces::new(base, settings, Vec::new()))
        .unwrap();
    let (ws, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let owner = signed_in(&alpha, "olena@alpha.ortus.test", Role::Owner);
    let member = signed_in(&alpha, "taras@alpha.ortus.test", Role::Member);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let json_of =
        |r: &TestResponse| -> Value { serde_json::from_str(r.body_text()).unwrap_or(Value::Null) };
    let owner_call = |method: &str, token: &str, path: &str, body: &str| {
        let request = if method == "GET" {
            client.get(path)
        } else {
            client.post(path)
        };
        request
            .header("Host", "alpha.ortus.test")
            .header("Cookie", &format!("ortus={token}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(body)
            .send()
    };
    let deliver = |event: &Value, signed: bool| {
        let body = event.to_string();
        client
            .post("/api/v1/hosted/billing/stripe")
            .header("Host", "app.ortus.test")
            .header("Content-Type", "application/json")
            .header(
                "Stripe-Signature",
                &if signed {
                    signature(&body)
                } else {
                    "t=1,v1=00".into()
                },
            )
            .body_text(&body)
            .send()
    };
    let outcome = |r: TestResponse| {
        json_of(&r)["outcome"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    };

    // The owner sees the plan and can buy; a member cannot.
    let status = json_of(&owner_call("GET", &owner, "/api/v1/workspace/billing", ""));
    assert_eq!(
        ("free", true),
        (
            status["plan"].as_str().unwrap(),
            status["can_buy"].as_bool().unwrap()
        ),
        "{status}"
    );
    assert_eq!(
        403,
        owner_call("GET", &member, "/api/v1/workspace/billing", "").status()
    );

    // Checkout: Team, for at least the seats in use, through Managed Payments.
    let too_few = owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/checkout",
        r#"{"interval":"month","seats":1}"#,
    );
    assert_eq!(400, too_few.status(), "two people use seats");
    let made = owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/checkout",
        r#"{"interval":"month","seats":3,"storage_blocks":2}"#,
    );
    assert_eq!(200, made.status(), "{}", made.body_text());
    assert_eq!("https://checkout.stripe.test/cs_1", json_of(&made)["url"]);
    let sent = seen
        .lock()
        .unwrap()
        .iter()
        .find(|r| r.starts_with("POST /v1/checkout/sessions"))
        .cloned()
        .unwrap();
    for part in [
        "mode=subscription",
        "managed_payments%5Benabled%5D=true",
        "line_items%5B0%5D%5Bprice%5D=price_team_month",
        "line_items%5B0%5D%5Bquantity%5D=3",
        "line_items%5B1%5D%5Bprice%5D=price_storage_50",
        "line_items%5B1%5D%5Bquantity%5D=2",
        &format!("client_reference_id={}", ws.id),
        "Bearer sk_test_fake",
    ] {
        assert!(sent.contains(part), "{part} in {sent}");
    }

    // Stripe's events: signed, once each, in order, of this mode only.
    let event = |id: &str, kind: &str, created: i64, object: Value| json!({"id": id, "type": kind, "created": created, "livemode": false, "data": {"object": object}});
    let subscription = |status: &str, quantity: i64| {
        json!({"id": "sub_1", "customer": "cus_1", "status": status, "metadata": {"workspace": ws.id},
        "items": {"data": [
            {"quantity": quantity, "current_period_end": 1_900_000_000, "price": {"lookup_key": "ortus_team_monthly", "recurring": {"interval": "month"}}},
            {"quantity": 2, "price": {"lookup_key": "ortus_storage_50gb_monthly", "recurring": {"interval": "month"}}}
        ]}})
    };
    let completed = event(
        "evt_1",
        "checkout.session.completed",
        90,
        json!({"client_reference_id": ws.id, "customer": "cus_1", "subscription": "sub_1"}),
    );
    assert_eq!(
        400,
        deliver(&completed, false).status(),
        "a bad signature, before anything is read"
    );
    assert_eq!("linked", outcome(deliver(&completed, true)));
    let active = event(
        "evt_2",
        "customer.subscription.created",
        100,
        subscription("active", 3),
    );
    assert_eq!("team", outcome(deliver(&active, true)));
    assert_eq!(
        ("team", Some(3)),
        (alpha.limits().plan.as_str(), alpha.limits().seats),
        "at once"
    );
    let gb = 1024 * 1024 * 1024i64;
    assert_eq!(
        Some((20 * 3 + 100) * gb),
        alpha.limits().storage_bytes,
        "20 GB a seat and two blocks of 50 GB"
    );
    assert_eq!("duplicate", outcome(deliver(&active, true)));
    let older = event(
        "evt_3",
        "customer.subscription.updated",
        50,
        subscription("canceled", 3),
    );
    assert_eq!("stale", outcome(deliver(&older, true)));
    assert_eq!("team", alpha.limits().plan);
    let mut live = event(
        "evt_4",
        "customer.subscription.deleted",
        300,
        subscription("canceled", 3),
    );
    live["livemode"] = json!(true);
    assert_eq!("other_mode", outcome(deliver(&live, true)));
    assert_eq!("team", alpha.limits().plan);
    let more = event(
        "evt_5",
        "customer.subscription.updated",
        150,
        subscription("active", 5),
    );
    assert_eq!("team", outcome(deliver(&more, true)));
    assert_eq!(Some(5), alpha.limits().seats);

    let failed = event(
        "evt_6",
        "invoice.payment_failed",
        160,
        json!({"subscription": "sub_1"}),
    );
    assert_eq!("status", outcome(deliver(&failed, true)));
    let status = json_of(&owner_call("GET", &owner, "/api/v1/workspace/billing", ""));
    assert_eq!("past_due", status["status"], "{status}");
    assert_eq!(
        "team", status["plan"],
        "the plan is kept while payment is retried"
    );

    // Seats: never below those in use; more are invoiced at once.
    assert_eq!(
        400,
        owner_call(
            "POST",
            &owner,
            "/api/v1/workspace/billing/seats",
            r#"{"seats":1}"#
        )
        .status()
    );
    let more = owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/seats",
        r#"{"seats":8}"#,
    );
    assert_eq!(200, more.status(), "{}", more.body_text());
    let sent = seen
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|r| r.starts_with("POST /v1/subscriptions/sub_1"))
        .cloned()
        .unwrap();
    for part in [
        "items%5B0%5D%5Bid%5D=si_1",
        "items%5B0%5D%5Bquantity%5D=8",
        "proration_behavior=always_invoice",
    ] {
        assert!(sent.contains(part), "{part} in {sent}");
    }
    assert!(
        sent.contains("payment_behavior=pending_if_incomplete"),
        "{sent}"
    );
    // A declined card: nothing changed, and the owner is told so.
    let declined = owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/seats",
        r#"{"seats":99}"#,
    );
    assert_eq!(402, declined.status(), "{}", declined.body_text());
    assert_eq!("payment_declined", json_of(&declined)["error"]["code"]);
    let pending = event(
        "evt_6a",
        "invoice.payment_failed",
        170,
        json!({"subscription": "sub_1", "billing_reason": "subscription_update"}),
    );
    assert_eq!("pending_change", outcome(deliver(&pending, true)));
    owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/seats",
        r#"{"seats":3}"#,
    );
    let sent = seen
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|r| r.starts_with("POST /v1/subscriptions/sub_1"))
        .cloned()
        .unwrap();
    assert!(
        sent.contains("proration_behavior=none") && !sent.contains("payment_behavior"),
        "fewer: from the next renewal"
    );

    // Storage on a running subscription: the storage item (found by its
    // price, wherever it is), more at once, none removes it.
    let last_change = || {
        seen.lock()
            .unwrap()
            .iter()
            .rev()
            .find(|r| r.starts_with("POST /v1/subscriptions/sub_1"))
            .cloned()
            .unwrap()
    };
    let more = owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/storage",
        r#"{"blocks":3}"#,
    );
    assert_eq!(200, more.status(), "{}", more.body_text());
    let sent = last_change();
    for part in [
        "items%5B0%5D%5Bid%5D=si_storage",
        "items%5B0%5D%5Bquantity%5D=3",
        "proration_behavior=always_invoice",
        "payment_behavior=pending_if_incomplete",
    ] {
        assert!(sent.contains(part), "{part} in {sent}");
    }
    owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/storage",
        r#"{"blocks":0}"#,
    );
    let sent = last_change();
    assert!(
        sent.contains("items%5B0%5D%5Bdeleted%5D=true") && sent.contains("proration_behavior=none"),
        "{sent}"
    );
    assert_eq!(
        400,
        owner_call(
            "POST",
            &owner,
            "/api/v1/workspace/billing/storage",
            r#"{"blocks":-1}"#
        )
        .status()
    );

    // Cancelled for the end of the period: the plan stays, and says when it ends.
    let mut later = subscription("active", 3);
    later["cancel_at_period_end"] = json!(true);
    let ending = event("evt_6b", "customer.subscription.updated", 350, later);
    assert_eq!("team", outcome(deliver(&ending, true)));
    let status = json_of(&owner_call("GET", &owner, "/api/v1/workspace/billing", ""));
    assert_eq!(status["period_end"], status["cancel_at"], "{status}");
    assert_eq!("team", status["plan"]);

    // The portal for card, invoices and cancelling.
    let portal = owner_call("POST", &owner, "/api/v1/workspace/billing/portal", "{}");
    assert_eq!(
        "https://billing.stripe.test/portal",
        json_of(&portal)["url"],
        "{}",
        portal.body_text()
    );

    // Cancelled: Free limits, nothing lost.
    let gone = event(
        "evt_7",
        "customer.subscription.deleted",
        400,
        subscription("canceled", 5),
    );
    assert_eq!("free", outcome(deliver(&gone, true)));
    assert_eq!("free", alpha.limits().plan);
    assert_eq!(
        200,
        owner_call("GET", &member, "/api/v1/me", "").status(),
        "everyone still in"
    );

    // Out of order: an older event of a new subscription applies the
    // subscription as Stripe has it now.
    let early = event(
        "evt_8",
        "customer.subscription.updated",
        10,
        json!({"id": "sub_fresh", "customer": "cus_1", "status": "incomplete", "metadata": {"workspace": ws.id},
        "items": {"data": [{"quantity": 1, "price": {"lookup_key": "ortus_team_monthly", "recurring": {"interval": "month"}}}]}}),
    );
    assert_eq!("team", outcome(deliver(&early, true)));
    assert_eq!(Some(7), alpha.limits().seats);
    // Paying: no second subscription.
    let again = owner_call(
        "POST",
        &owner,
        "/api/v1/workspace/billing/checkout",
        r#"{"interval":"month","seats":3}"#,
    );
    assert_eq!(409, again.status(), "{}", again.body_text());
    assert_eq!("already_paying", json_of(&again)["error"]["code"]);
    // Another subscription ending does not end the paying one's plan.
    let other = event(
        "evt_9",
        "customer.subscription.deleted",
        500,
        subscription("canceled", 3),
    );
    assert_eq!("other_subscription", outcome(deliver(&other, true)));
    assert_eq!("team", alpha.limits().plan);
    // An event whose handling failed is not a duplicate when Stripe retries.
    let broken = event(
        "evt_10",
        "customer.subscription.updated",
        600,
        json!({"id": "sub_broken", "status": "active", "metadata": {"workspace": ws.id}}),
    );
    assert_eq!(500, deliver(&broken, true).status());
    assert_eq!("error", outcome(deliver(&broken, true)), "tried again");

    // Deleting the workspace cancels the paying subscription first.
    rt.block_on(ortus_core::hosted_billing::end_for_deletion(
        &workspaces,
        &ws.id,
    ))
    .unwrap();
    assert!(
        seen.lock()
            .unwrap()
            .iter()
            .any(|r| r.starts_with("DELETE /v1/subscriptions/sub_fresh ")),
        "cancelled at Stripe"
    );

    // Prices as Stripe has them, and the invoices (drafts left out).
    let prices = json_of(&owner_call(
        "GET",
        &owner,
        "/api/v1/workspace/billing/prices",
        "",
    ));
    assert_eq!(json!(600), prices["team_month"]["amount"], "{prices}");
    assert_eq!(json!(6000), prices["team_year"]["amount"]);
    assert_eq!(json!(500), prices["storage_month"]["amount"]);
    let invoices = json_of(&owner_call(
        "GET",
        &owner,
        "/api/v1/workspace/billing/invoices",
        "",
    ));
    assert_eq!(
        1,
        invoices["invoices"].as_array().unwrap().len(),
        "{invoices}"
    );
    assert_eq!(
        json!("https://pay.stripe.test/i/1.pdf"),
        invoices["invoices"][0]["pdf"]
    );
    assert_eq!(json!(1_796_000_000_000i64), invoices["invoices"][0]["at"]);
    assert_eq!(
        403,
        owner_call("GET", &member, "/api/v1/workspace/billing/invoices", "").status()
    );

    drop(alpha);
    std::fs::remove_dir_all(&root).ok();
}
