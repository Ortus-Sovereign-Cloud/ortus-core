//! Groups made by hand: an administrator makes one, puts people in and
//! out, and removes it (its people stay); members cannot.

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::instance::{testing, testing_auth::signed_in};
use rust_web_server::test_client::TestClient;
use serde_json::{json, Value};

#[test]
fn an_administrator_makes_and_fills_a_group() {
    let instance = testing::instance(Vec::new());
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let admin = signed_in(&instance, "maja@lumen.example", Role::Admin);
    let member = signed_in(&instance, "aiko@lumen.example", Role::Member);
    let id = |e: &str| {
        ortus_core::runtime::block_on(ortus_core::auth::accounts::by_email(
            instance.store.as_ref(),
            e,
        ))
        .unwrap()
        .unwrap()
        .id
    };
    let send = |method: &str, path: &str, token: &str, body: Value| {
        let r = match method {
            "POST" => client.post(path),
            "DELETE" => client.delete(path),
            _ => client.get(path),
        };
        r.header("Authorization", &format!("Bearer {token}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(&body.to_string())
            .send()
    };
    assert_eq!(
        403,
        send(
            "POST",
            "/api/v1/admin/groups",
            &member,
            json!({"name": "Partners"})
        )
        .status()
    );
    let made = send(
        "POST",
        "/api/v1/admin/groups",
        &admin,
        json!({"name": "Partners"}),
    );
    assert_eq!(200, made.status(), "{}", made.body_text());
    let made: Value = serde_json::from_str(made.body_text()).unwrap();
    let group = made["groups"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(
        409,
        send(
            "POST",
            "/api/v1/admin/groups",
            &admin,
            json!({"name": "Partners"})
        )
        .status()
    );
    let filled: Value = serde_json::from_str(
        send(
            "POST",
            &format!("/api/v1/admin/groups/{group}/members"),
            &admin,
            json!({"add": [id("maja@lumen.example"), id("aiko@lumen.example")]}),
        )
        .body_text(),
    )
    .unwrap();
    assert_eq!(json!(2), filled["groups"][0]["members"], "{filled}");
    let less: Value = serde_json::from_str(
        send(
            "POST",
            &format!("/api/v1/admin/groups/{group}/members"),
            &admin,
            json!({"remove": [id("aiko@lumen.example")]}),
        )
        .body_text(),
    )
    .unwrap();
    assert_eq!(json!(1), less["groups"][0]["members"]);
    let gone: Value = serde_json::from_str(
        send(
            "DELETE",
            &format!("/api/v1/admin/groups/{group}"),
            &admin,
            json!({}),
        )
        .body_text(),
    )
    .unwrap();
    assert_eq!(0, gone["groups"].as_array().unwrap().len());
    assert_eq!(
        404,
        send(
            "DELETE",
            &format!("/api/v1/admin/groups/{group}"),
            &admin,
            json!({})
        )
        .status()
    );
}
