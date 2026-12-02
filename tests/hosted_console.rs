//! The owner console of hosted Ortus: only the owners of the operators'
//! own workspace use it, on its address; they see every workspace and set
//! plans, Unlimited and suspension, which reach the workspaces at once.

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::config::{Config, Vars};
use ortus_core::hosted::{HostedApp, Settings, Workspaces};
use ortus_core::instance::testing_auth::signed_in;
use rust_web_server::test_client::{TestClient, TestResponse};
use serde_json::Value;

#[test]
fn the_operators_run_every_workspace_from_their_own() {
    let root = std::env::temp_dir().join(format!(
        "ortus-hosted-console-{}",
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
        [("ORTUS_HOSTED_CONSOLE".to_string(), "ops".to_string())]
            .into_iter()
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
    let (_, ops) = rt.block_on(workspaces.create("ops", 0)).unwrap();
    let (alpha_ws, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let operator = signed_in(&ops, "bohdan@ops.ortus.test", Role::Owner);
    let helper = signed_in(&ops, "helper@ops.ortus.test", Role::Member);
    let alpha_owner = signed_in(&alpha, "olena@alpha.ortus.test", Role::Owner);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let call = |method: &str, host: &str, token: &str, path: &str, body: &str| -> TestResponse {
        let request = match method {
            "GET" => client.get(path),
            _ => client.post(path),
        };
        request
            .header("Host", host)
            .header("Cookie", &format!("ortus={token}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(body)
            .send()
    };
    let json =
        |r: &TestResponse| -> Value { serde_json::from_str(r.body_text()).unwrap_or(Value::Null) };

    // Who: the console's owners, on its own address.
    let list = call(
        "GET",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces",
        "",
    );
    assert_eq!(200, list.status(), "{}", list.body_text());
    let names: Vec<String> = json(&list)["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["name"].as_str().unwrap().to_string())
        .collect();
    assert!(names.contains(&"alpha".to_string()) && names.contains(&"ops".to_string()));
    assert_eq!(
        403,
        call(
            "GET",
            "ops.ortus.test",
            &helper,
            "/api/v1/console/workspaces",
            ""
        )
        .status(),
        "owners only"
    );
    assert_eq!(
        404,
        call(
            "GET",
            "alpha.ortus.test",
            &alpha_owner,
            "/api/v1/console/workspaces",
            ""
        )
        .status(),
        "another workspace's owner: no console there"
    );
    let site = |host: &str| json(&client.get("/api/v1/site").header("Host", host).send());
    assert_eq!(true, site("ops.ortus.test")["console"]);
    assert_eq!(false, site("alpha.ortus.test")["console"]);

    // Plans and Unlimited reach the workspace at once.
    let r = call(
        "POST",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces/alpha/plan",
        r#"{"plan":"team","seats":3}"#,
    );
    assert_eq!(200, r.status(), "{}", r.body_text());
    assert_eq!(
        ("team", Some(3)),
        (alpha.limits().plan.as_str(), alpha.limits().seats)
    );
    assert_eq!(
        400,
        call(
            "POST",
            "ops.ortus.test",
            &operator,
            "/api/v1/console/workspaces/alpha/plan",
            r#"{"plan":"gold"}"#
        )
        .status()
    );
    call(
        "POST",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces/alpha/unlimited",
        r#"{"on":true}"#,
    );
    assert!(alpha.limits().is_unlimited());
    call(
        "POST",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces/alpha/unlimited",
        r#"{"on":false}"#,
    );
    assert_eq!("team", alpha.limits().plan);
    rt.block_on(
        workspaces
            .directory()
            .set_contact(&alpha_ws.id, "olena@outside.example"),
    )
    .unwrap();
    let r = call(
        "POST",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/people/unlimited",
        r#"{"email":"Olena@Outside.Example","on":true}"#,
    );
    assert_eq!(200, r.status(), "{}", r.body_text());
    assert!(
        alpha.limits().is_unlimited(),
        "every workspace the person owns"
    );

    // Suspended: it answers nothing, keeps everything; then active again.
    drop(alpha);
    let r = call(
        "POST",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces/alpha/suspended",
        r#"{"on":true}"#,
    );
    assert_eq!(200, r.status(), "{}", r.body_text());
    assert_eq!(
        404,
        call("GET", "alpha.ortus.test", &alpha_owner, "/api/v1/me", "").status()
    );
    assert_eq!(
        409,
        call(
            "POST",
            "ops.ortus.test",
            &operator,
            "/api/v1/console/workspaces/ops/suspended",
            r#"{"on":true}"#
        )
        .status()
    );
    // Its restore points, and restoring one: a point that is not there
    // is refused, and nothing changes.
    let points = json(&call(
        "GET",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces/alpha/points",
        "",
    ));
    assert!(points["points"].is_array(), "{points}");
    assert_eq!(
        409,
        call(
            "POST",
            "ops.ortus.test",
            &operator,
            "/api/v1/console/workspaces/alpha/restore",
            r#"{"point":"19700101T000000Z"}"#
        )
        .status()
    );
    call(
        "POST",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces/alpha/suspended",
        r#"{"on":false}"#,
    );
    assert_eq!(
        409,
        call(
            "POST",
            "ops.ortus.test",
            &operator,
            "/api/v1/console/workspaces/alpha/restore",
            r#"{"point":"19700101T000000Z"}"#
        )
        .status(),
        "only while suspended"
    );
    let again = rt
        .block_on(workspaces.instance_for_host("alpha.ortus.test", 1))
        .unwrap()
        .expect("active again");
    drop(again);
    assert_eq!(
        200,
        call("GET", "alpha.ortus.test", &alpha_owner, "/api/v1/me", "").status(),
        "with its data"
    );

    // Usage is recorded as a workspace closes; the summary counts.
    let closed = workspaces.close_idle(i64::MAX);
    rt.block_on(workspaces.plan_wakes(closed, 5));
    let list = json(&call(
        "GET",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/workspaces?q=alp",
        "",
    ));
    let alpha_row = &list["workspaces"][0];
    assert_eq!("alpha", alpha_row["name"]);
    assert_eq!(1, alpha_row["people"], "{alpha_row}");
    let summary = json(&call(
        "GET",
        "ops.ortus.test",
        &operator,
        "/api/v1/console/summary",
        "",
    ));
    assert_eq!(
        "olena@outside.example",
        summary["unlimited_people"][0]["email"]
    );
    drop(ops);
    std::fs::remove_dir_all(&root).ok();
}
