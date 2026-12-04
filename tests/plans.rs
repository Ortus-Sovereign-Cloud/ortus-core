//! A workspace's plan limits who may come in: no one past its seats.

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::instance::testing;
use ortus_core::instance::testing_auth::signed_in;
use ortus_core::plans::Limits;
use rust_web_server::test_client::TestClient;

#[test]
fn no_one_comes_in_past_the_seats() {
    let instance = testing::instance(Vec::new());
    instance.set_limits(Limits {
        plan: "free".into(),
        seats: Some(2),
        ..Limits::default()
    });
    let owner = signed_in(&instance, "olena@ministry.example", Role::Owner);
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let invite = |email: &str| {
        client
            .post("/api/v1/admin/users")
            .header("Cookie", &format!("ortus={owner}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(&format!(r#"{{"email":"{email}","name":"Someone"}}"#))
            .send()
    };
    assert_eq!(
        200,
        invite("taras@ministry.example").status(),
        "the second seat"
    );
    let full = invite("iryna@ministry.example");
    assert_eq!(403, full.status(), "{}", full.body_text());
    assert!(full.body_text().contains("seats_full"));
    assert!(full.body_text().contains("2 seats"));

    // More seats: room again.
    instance.set_limits(Limits {
        plan: "team".into(),
        seats: Some(3),
        ..Limits::default()
    });
    assert_eq!(200, invite("iryna@ministry.example").status());
    // No limits at all: an installation of its own.
    instance.set_limits(Limits::none());
    assert_eq!(200, invite("marek@ministry.example").status());
}

/// The workspace's storage is every app's together, against its plan.
#[test]
fn storage_is_counted_across_apps() {
    use ortus_core::app::{App, AppInfo, Group};
    use ortus_core::storage::BoxFuture;
    struct Keeps(i64);
    impl App for Keeps {
        fn info(&self) -> AppInfo {
            AppInfo {
                id: if self.0 == 3 { "a" } else { "b" },
                group: Group::Create,
                path: if self.0 == 3 { "/a" } else { "/b" },
                order: 0,
            }
        }
        fn stored_bytes<'a>(&'a self, _: &'a ortus_core::instance::Instance) -> BoxFuture<'a, i64> {
            let n = self.0;
            Box::pin(async move { n })
        }
    }
    let instance = testing::instance(vec![Arc::new(Keeps(3)), Arc::new(Keeps(4))]);

    assert_eq!(
        7,
        ortus_core::runtime::block_on(ortus_core::plans::stored_bytes(&instance))
    );
    assert!(
        ortus_core::runtime::block_on(ortus_core::plans::storage_fits(&instance, i64::MAX / 2)),
        "no limit"
    );
    instance.set_limits(Limits {
        plan: "free".into(),
        storage_bytes: Some(10),
        ..Limits::default()
    });
    assert!(ortus_core::runtime::block_on(
        ortus_core::plans::storage_fits(&instance, 3)
    ));
    assert!(!ortus_core::runtime::block_on(
        ortus_core::plans::storage_fits(&instance, 4)
    ));
}

/// Suspending someone frees their seat, but bringing them back takes one:
/// not past the plan's seats (no endless free seats by suspending).
#[test]
fn coming_back_from_a_suspension_needs_a_free_seat() {
    let instance = testing::instance(Vec::new());
    instance.set_limits(Limits {
        plan: "free".into(),
        seats: Some(2),
        ..Limits::default()
    });
    let owner = signed_in(&instance, "olena@ministry.example", Role::Owner);
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let send = |method: &str, path: &str, body: &str| {
        let r = match method {
            "PATCH" => client.patch(path),
            _ => client.post(path),
        };
        r.header("Cookie", &format!("ortus={owner}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(body)
            .send()
    };
    let taras = send(
        "POST",
        "/api/v1/admin/users",
        r#"{"email":"taras@ministry.example","name":"Taras"}"#,
    );
    assert_eq!(200, taras.status(), "{}", taras.body_text());
    let taras: serde_json::Value = serde_json::from_str(taras.body_text()).unwrap();
    let path = format!("/api/v1/admin/users/{}", taras["id"].as_str().unwrap());
    assert_eq!(
        200,
        send("PATCH", &path, r#"{"state":"suspended"}"#).status()
    );
    assert_eq!(
        200,
        send(
            "POST",
            "/api/v1/admin/users",
            r#"{"email":"iryna@ministry.example","name":"Iryna"}"#
        )
        .status(),
        "the suspended seat is free"
    );
    let back = send("PATCH", &path, r#"{"state":"active"}"#);
    assert_eq!(403, back.status(), "{}", back.body_text());
    assert!(back.body_text().contains("seats_full"));
    instance.set_limits(Limits {
        plan: "team".into(),
        seats: Some(3),
        ..Limits::default()
    });
    assert_eq!(200, send("PATCH", &path, r#"{"state":"active"}"#).status());
}
