//! Deleting one's own account: after a recent proof that it is them, with
//! their address typed; never the only owner.

use std::sync::Arc;

use ortus_core::auth::accounts::{self, Role};
use ortus_core::auth::sessions::{self, Lifetime};
use ortus_core::instance::testing;
use ortus_core::instance::testing_auth::signed_in;
use ortus_core::runtime::block_on;
use rust_web_server::test_client::TestClient;

#[test]
fn a_person_deletes_their_own_account() {
    let instance = testing::instance(Vec::new());
    let owner = signed_in(&instance, "olena@ministry.example", Role::Owner);
    let taras = signed_in(&instance, "taras@ministry.example", Role::Member);
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let leave = |token: &str, confirm: &str| {
        client
            .post("/api/v1/me/delete")
            .header("Cookie", &format!("ortus={token}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(&format!(r#"{{"confirm":"{confirm}"}}"#))
            .send()
    };

    // A session from a mailed link is not proof enough: confirm first.
    let user = block_on(accounts::by_email(
        instance.store.as_ref(),
        "taras@ministry.example",
    ))
    .unwrap()
    .unwrap();
    let weak = block_on(sessions::start(
        instance.store.as_ref(),
        &user.id,
        "email",
        "",
        "",
        Lifetime::default(),
        ortus_core::program::now_ms(),
    ))
    .unwrap();
    let r = leave(&weak, "taras@ministry.example");
    assert_eq!(403, r.status(), "{}", r.body_text());
    assert!(r.body_text().contains("step_up"));

    assert_eq!(
        400,
        leave(&taras, "olena@ministry.example").status(),
        "their own address"
    );
    let r = leave(&owner, "olena@ministry.example");
    assert_eq!(409, r.status());
    assert!(r.body_text().contains("last_owner"), "{}", r.body_text());

    let r = leave(&taras, "Taras@Ministry.Example");
    assert_eq!(200, r.status(), "{}", r.body_text());
    assert!(block_on(accounts::by_email(
        instance.store.as_ref(),
        "taras@ministry.example"
    ))
    .unwrap()
    .is_none());
    let me = client
        .get("/api/v1/me")
        .header("Cookie", &format!("ortus={taras}"))
        .send();
    assert_eq!(401, me.status(), "signed out everywhere");
}
