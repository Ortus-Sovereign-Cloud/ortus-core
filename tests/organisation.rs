//! The organisation's name at the top of every screen: the address until
//! an owner names it; only an owner can.

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::instance::{testing, testing_auth::signed_in};
use rust_web_server::test_client::TestClient;
use serde_json::Value;

#[test]
fn an_owner_names_the_organisation() {
    let instance = testing::instance(Vec::new());
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let owner = signed_in(&instance, "maja@lumen.example", Role::Owner);
    let admin = signed_in(&instance, "daniel@lumen.example", Role::Admin);
    let name = || -> Value {
        serde_json::from_str::<Value>(client.get("/api/v1/site").send().body_text()).unwrap()
            ["name"]
            .clone()
    };
    let rename = |token: &str, name: &str| {
        client
            .put("/api/v1/admin/organisation")
            .header("Authorization", &format!("Bearer {token}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(&serde_json::json!({ "name": name }).to_string())
            .send()
    };
    assert_eq!("127.0.0.1", name(), "the address until named");
    assert_eq!(403, rename(&admin, "Lumen Studio").status());
    assert_eq!(400, rename(&owner, &"x".repeat(81)).status());
    let r = rename(&owner, "  Lumen Studio ");
    assert_eq!(200, r.status(), "{}", r.body_text());
    assert_eq!("Lumen Studio", name());
    assert_eq!(200, rename(&owner, "").status());
    assert_eq!("127.0.0.1", name(), "empty goes back to the address");
}
