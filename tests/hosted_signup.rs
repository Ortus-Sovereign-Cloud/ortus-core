//! Hosted Ortus: signing up for a new workspace at `app.<domain>`. Closed
//! unless opened; a proof of work that works once; limits; a code to the
//! person's own address (through Mailpit, a test mail server); then the
//! workspace, its owner at their mailbox there, and a one-time link that
//! signs them in. A name taken meanwhile keeps the code good.
//!
//! The mail part runs when ORTUS_TEST_SMTP and ORTUS_TEST_MAILPIT are set
//! (CI sets ORTUS_REQUIRE_SMTP=1).

use std::sync::Arc;

use ortus_core::config::{Config, Vars};
use ortus_core::hosted::{HostedApp, Settings, Workspaces};
use rust_web_server::test_client::{TestClient, TestResponse};
use serde_json::{json, Value};

fn mail_server() -> Option<(String, String)> {
    let Ok(smtp) = std::env::var("ORTUS_TEST_SMTP") else {
        assert!(
            std::env::var("ORTUS_REQUIRE_SMTP").is_err(),
            "ORTUS_REQUIRE_SMTP is set but ORTUS_TEST_SMTP is not"
        );
        eprintln!("skipped: set ORTUS_TEST_SMTP and ORTUS_TEST_MAILPIT");
        return None;
    };
    Some((
        smtp,
        std::env::var("ORTUS_TEST_MAILPIT").expect("ORTUS_TEST_MAILPIT"),
    ))
}

/// A plain HTTP GET of JSON, with the standard library only.
fn get_json(url: &str) -> Value {
    use std::io::{Read, Write};
    let rest = url.strip_prefix("http://").unwrap();
    let (host, path) = rest.split_once('/').unwrap();
    let mut stream = std::net::TcpStream::connect(host).unwrap();
    write!(
        stream,
        "GET /{path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut text = String::new();
    stream.read_to_string(&mut text).unwrap();
    let body = text.split_once("\r\n\r\n").unwrap().1;
    let start = body.find('{').unwrap();
    let end = body.rfind('}').unwrap();
    serde_json::from_str(&body[start..=end]).unwrap()
}

/// The newest message to `to`: (subject, text).
fn last_mail(api: &str, to: &str) -> (String, String) {
    let search = get_json(&format!("{api}/api/v1/search?query=to:{to}"));
    let id = search["messages"][0]["ID"]
        .as_str()
        .unwrap_or_else(|| panic!("no mail to {to}: {search}"))
        .to_string();
    let message = get_json(&format!("{api}/api/v1/message/{id}"));
    (
        message["Subject"].as_str().unwrap().to_string(),
        message["Text"].as_str().unwrap().to_string(),
    )
}

fn code_in(text: &str) -> String {
    text.split_whitespace()
        .find(|w| w.len() == 6 && w.chars().all(|c| c.is_ascii_digit()))
        .unwrap()
        .to_string()
}

fn hosted(open: bool, smtp: Option<&str>) -> (Arc<Workspaces>, std::path::PathBuf) {
    hosted_with(open, smtp, &[])
}

fn hosted_with(
    open: bool,
    smtp: Option<&str>,
    extra: &[(&str, &str)],
) -> (Arc<Workspaces>, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ortus-hosted-signup-{}",
        ortus_core::auth::random_hex(6)
    ));
    let dir = root.to_string_lossy().to_string();
    let (host, port) = smtp
        .and_then(|s| s.split_once(':'))
        .map(|(h, p)| (h.to_string(), p.to_string()))
        .unzip();
    let mut base = Config::load(None, &|name| match name {
        "ORTUS_DATA_DIR" => Some(dir.clone()),
        "ORTUS_APPS_OFF" => Some("none".into()),
        "ORTUS_MAIL_HOST" => host.clone(),
        "ORTUS_MAIL_PORT" => port.clone(),
        "ORTUS_MAIL_SECURITY" => smtp.map(|_| "none".into()),
        "ORTUS_MAIL_FROM" => smtp.map(|_| "Ortus <noreply@ortus.test>".into()),
        _ => None,
    })
    .unwrap();
    let mut vars = std::collections::BTreeMap::new();
    vars.insert("ORTUS_HOSTED_POW_BITS".to_string(), "8".to_string());
    if open {
        vars.insert("ORTUS_HOSTED_SIGNUP".to_string(), "open".to_string());
    }
    for (k, v) in extra {
        vars.insert(k.to_string(), v.to_string());
    }
    base.vars = Vars::Own(vars);
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces =
        ortus_core::runtime::block_on(Workspaces::new(base, settings, Vec::new())).unwrap();
    (workspaces, root)
}

fn post(client: &TestClient<HostedApp>, path: &str, body: &Value) -> TestResponse {
    client
        .post(path)
        .header("Host", "app.ortus.test")
        .header("X-Requested-With", "ortus")
        .header("Content-Type", "application/json")
        .body_text(&body.to_string())
        .send()
}

fn json_of(r: &TestResponse) -> Value {
    serde_json::from_str(r.body_text()).unwrap_or(Value::Null)
}

/// A solved challenge: (id, nonce).
fn solved(client: &TestClient<HostedApp>) -> (String, String) {
    let c = json_of(&post(client, "/api/v1/hosted/challenge", &json!({})));
    let (id, salt, bits) = (
        c["id"].as_str().unwrap().to_string(),
        c["salt"].as_str().unwrap().to_string(),
        c["bits"].as_i64().unwrap(),
    );
    let nonce = (0u64..)
        .map(|n| n.to_string())
        .find(|n| ortus_core::hosted_front::solves(&salt, n, bits))
        .unwrap();
    (id, nonce)
}

#[test]
fn signing_up_is_closed_unless_opened() {
    let (workspaces, root) = hosted(false, None);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let about = client
        .get("/api/v1/hosted")
        .header("Host", "app.ortus.test")
        .send();
    assert_eq!(200, about.status());
    assert_eq!(false, json_of(&about)["signup_open"]);
    let r = post(&client, "/api/v1/hosted/challenge", &json!({}));
    assert_eq!(403, r.status());
    assert_eq!("signup_closed", json_of(&r)["error"]["code"]);
    let r = post(&client, "/api/v1/hosted/signup", &json!({}));
    assert_eq!(403, r.status());
    // The front is not a workspace, and app is no workspace's name.
    assert_eq!(
        404,
        client
            .get("/api/v1/me")
            .header("Host", "app.ortus.test")
            .send()
            .status()
    );
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn a_person_signs_up_for_a_workspace_and_lands_in_it() {
    let Some((smtp, api)) = mail_server() else {
        return;
    };
    let (workspaces, root) = hosted(true, Some(&smtp));
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let me = format!("olena-{}@outside.example", ortus_core::auth::random_hex(4));
    let form = |challenge: &(String, String), workspace: &str| {
        json!({
            "challenge": challenge.0, "nonce": challenge.1,
            "email": me, "name": "Olena Bondar",
            "workspace": workspace, "mailbox": "olena",
            "language": "en", "accept_terms": true,
        })
    };

    // Not from the client; an unsolved challenge; a used one.
    let c = solved(&client);
    let r = client
        .post("/api/v1/hosted/signup")
        .header("Host", "app.ortus.test")
        .header("Content-Type", "application/json")
        .body_text(&form(&c, "acme").to_string())
        .send();
    assert_eq!(403, r.status(), "{}", r.body_text());
    let r = post(
        &client,
        "/api/v1/hosted/signup",
        &form(&(c.0.clone(), "nope".into()), "acme"),
    );
    assert_eq!("challenge_failed", json_of(&r)["error"]["code"]);
    let r = post(&client, "/api/v1/hosted/signup", &form(&c, "acme"));
    assert_eq!(
        "challenge_failed",
        json_of(&r)["error"]["code"],
        "used once"
    );

    // Names: reserved, taken, malformed.
    ortus_core::runtime::block_on(workspaces.create("taken", 0)).unwrap();
    for (name, code) in [
        ("admin", "bad_workspace_name"),
        ("taken", "name_taken"),
        ("No Spaces", "bad_workspace_name"),
    ] {
        let r = post(
            &client,
            "/api/v1/hosted/signup",
            &form(&solved(&client), name),
        );
        assert_eq!(code, json_of(&r)["error"]["code"], "{name}");
    }
    let available = |name: &str| {
        json_of(
            &client
                .get(&format!("/api/v1/hosted/names/{name}"))
                .header("Host", "app.ortus.test")
                .send(),
        )["available"]
            .clone()
    };
    assert_eq!(false, available("taken"));
    assert_eq!(true, available("acme"));

    // The code goes to her own address, with the spam-folder line.
    let r = post(
        &client,
        "/api/v1/hosted/signup",
        &form(&solved(&client), "acme"),
    );
    assert_eq!(200, r.status(), "{}", r.body_text());
    let ticket = json_of(&r)["ticket"].as_str().unwrap().to_string();
    assert!(
        !root.join("workspaces").exists()
            || std::fs::read_dir(root.join("workspaces")).unwrap().count() == 1,
        "nothing made before the code (only `taken`)"
    );
    let (subject, text) = last_mail(&api, &me);
    assert!(subject.contains("Ortus"), "{subject}");
    assert!(text.contains("spam folder"), "{text}");
    let code = code_in(&text);

    let r = post(
        &client,
        "/api/v1/hosted/signup/verify",
        &json!({"ticket": ticket, "code": "000000"}),
    );
    assert_eq!("wrong_code", json_of(&r)["error"]["code"]);

    // Someone takes the name meanwhile: the same code works with another.
    ortus_core::runtime::block_on(workspaces.create("acme", 0)).unwrap();
    let r = post(
        &client,
        "/api/v1/hosted/signup/verify",
        &json!({"ticket": ticket, "code": code}),
    );
    assert_eq!(
        "name_taken",
        json_of(&r)["error"]["code"],
        "{}",
        r.body_text()
    );
    let r = post(
        &client,
        "/api/v1/hosted/signup/verify",
        &json!({"ticket": ticket, "code": code, "workspace": "acme-flood"}),
    );
    assert_eq!(200, r.status(), "{}", r.body_text());
    let made = json_of(&r);
    assert_eq!("acme-flood", made["workspace"]);
    assert_eq!("olena@acme-flood.ortus.test", made["address"]);
    let url = made["url"].as_str().unwrap();
    assert!(
        url.starts_with("http://acme-flood.ortus.test/session/web#t="),
        "{url}"
    );
    let web_ticket = url.split("#t=").nth(1).unwrap().split('&').next().unwrap();

    // The link signs her in there, as its owner, once.
    let used = client
        .post("/api/v1/session/web-ticket")
        .header("Host", "acme-flood.ortus.test")
        .header("X-Requested-With", "ortus")
        .header("Content-Type", "application/json")
        .body_text(&json!({ "ticket": web_ticket }).to_string())
        .send();
    assert_eq!(200, used.status(), "{}", used.body_text());
    let cookie = used
        .header("Set-Cookie")
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let me_there = client
        .get("/api/v1/me")
        .header("Host", "acme-flood.ortus.test")
        .header("Cookie", &cookie)
        .send();
    let body = json_of(&me_there);
    assert_eq!("olena@acme-flood.ortus.test", body["email"], "{body}");
    assert_eq!("owner", body["role"], "{body}");
    let again = client
        .post("/api/v1/session/web-ticket")
        .header("Host", "acme-flood.ortus.test")
        .header("X-Requested-With", "ortus")
        .header("Content-Type", "application/json")
        .body_text(&json!({ "ticket": web_ticket }).to_string())
        .send();
    assert_eq!(410, again.status(), "once");
    // The sign-up is used up.
    let r = post(
        &client,
        "/api/v1/hosted/signup/verify",
        &json!({"ticket": ticket, "code": code, "workspace": "acme-two"}),
    );
    assert_eq!("signup_expired", json_of(&r)["error"]["code"]);

    // At most three sign-ups a day for one address.
    for n in 0..2 {
        let r = post(
            &client,
            "/api/v1/hosted/signup",
            &form(&solved(&client), &format!("more-{n}")),
        );
        assert_eq!(200, r.status(), "{n}: {}", r.body_text());
    }
    let r = post(
        &client,
        "/api/v1/hosted/signup",
        &form(&solved(&client), "one-more"),
    );
    assert_eq!(429, r.status(), "{}", r.body_text());

    // Find your workspace: a mail to the address with the workspaces it
    // made; another address gets a mail saying none; the answer is the same.
    let r = post(
        &client,
        "/api/v1/hosted/find",
        &json!({"email": me, "language": "en"}),
    );
    assert_eq!(200, r.status(), "{}", r.body_text());
    let (subject, text) = last_mail(&api, &me);
    assert_eq!("Your Ortus workspaces", subject);
    assert!(text.contains("http://acme-flood.ortus.test"), "{text}");
    let stranger = format!("nobody-{}@outside.example", ortus_core::auth::random_hex(4));
    let r = post(&client, "/api/v1/hosted/find", &json!({"email": stranger}));
    assert_eq!(200, r.status());
    let (_, text) = last_mail(&api, &stranger);
    assert!(text.contains("No Ortus workspace"), "{text}");
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn the_console_name_cannot_be_signed_up_for() {
    let (workspaces, root) = hosted_with(true, None, &[("ORTUS_HOSTED_CONSOLE", "ops")]);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let available = client
        .get("/api/v1/hosted/names/ops")
        .header("Host", "app.ortus.test")
        .send();
    assert_eq!(
        false,
        json_of(&available)["available"],
        "{}",
        available.body_text()
    );
    let c = solved(&client);
    let r = post(
        &client,
        "/api/v1/hosted/signup",
        &json!({
            "challenge": c.0, "nonce": c.1,
            "email": "someone@outside.example", "name": "Some One",
            "workspace": "ops", "mailbox": "me",
            "language": "en", "accept_terms": true,
        }),
    );
    assert_eq!(
        "bad_workspace_name",
        json_of(&r)["error"]["code"],
        "{}",
        r.body_text()
    );
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn one_code_makes_one_workspace_and_the_day_cap_counts_workspaces_made() {
    let Some((smtp, api)) = mail_server() else {
        return;
    };
    let (workspaces, root) =
        hosted_with(true, Some(&smtp), &[("ORTUS_HOSTED_SIGNUPS_PER_DAY", "1")]);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let tag = ortus_core::auth::random_hex(4);
    let start = |who: &str, workspace: &str| {
        let c = solved(&client);
        let email = format!("{who}-{tag}@outside.example");
        let r = post(
            &client,
            "/api/v1/hosted/signup",
            &json!({
                "challenge": c.0, "nonce": c.1,
                "email": email, "name": "Taras Melnyk",
                "workspace": workspace, "mailbox": "taras",
                "language": "en", "accept_terms": true,
            }),
        );
        assert_eq!(200, r.status(), "{}", r.body_text());
        let ticket = json_of(&r)["ticket"].as_str().unwrap().to_string();
        (ticket, code_in(&last_mail(&api, &email).1))
    };
    // Two unfinished sign-ups under a cap of one: the cap counts only
    // workspaces made, so both are let through.
    let (ticket, code) = start("first", "race");
    let (other_ticket, other_code) = start("second", "later");

    // The same code sent at once for two names makes one workspace.
    let answers: Vec<(i16, Value)> = std::thread::scope(|scope| {
        let handles: Vec<_> = ["race-one", "race-two", "race-three"]
            .iter()
            .map(|name| {
                let (workspaces, ticket, code) = (Arc::clone(&workspaces), &ticket, &code);
                scope.spawn(move || {
                    let client = TestClient::new(HostedApp::new(workspaces));
                    let r = post(
                        &client,
                        "/api/v1/hosted/signup/verify",
                        &json!({"ticket": ticket, "code": code, "workspace": name}),
                    );
                    (r.status(), json_of(&r))
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let made = answers.iter().filter(|(status, _)| *status == 200).count();
    assert_eq!(1, made, "{answers:?}");
    for (status, body) in &answers {
        if *status != 200 {
            assert_eq!("signup_expired", body["error"]["code"], "{answers:?}");
        }
    }

    // The day's one workspace is made: the other code is refused, and so
    // is a new sign-up.
    let r = post(
        &client,
        "/api/v1/hosted/signup/verify",
        &json!({"ticket": other_ticket, "code": other_code}),
    );
    assert_eq!(429, r.status(), "{}", r.body_text());
    let c = solved(&client);
    let r = post(
        &client,
        "/api/v1/hosted/signup",
        &json!({
            "challenge": c.0, "nonce": c.1,
            "email": format!("third-{tag}@outside.example"), "name": "Taras Melnyk",
            "workspace": "third", "mailbox": "taras",
            "language": "en", "accept_terms": true,
        }),
    );
    assert_eq!(429, r.status(), "{}", r.body_text());
    std::fs::remove_dir_all(&root).ok();
}
