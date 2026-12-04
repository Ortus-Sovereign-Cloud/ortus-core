//! Today: one list across apps of what needs the person, what comes next
//! and what they had open; soonest due first; an app that fails is left
//! out, not the page; only for someone signed in.

use std::sync::Arc;

use ortus_core::app::{App, AppInfo, Group};
use ortus_core::auth::accounts::Role;
use ortus_core::instance::{testing, testing_auth::signed_in, Instance};
use ortus_core::storage::BoxFuture;
use ortus_core::today::{Item, Next, Today};
use rust_web_server::test_client::TestClient;
use serde_json::Value;

const HOUR: i64 = 3_600_000;

fn item(kind: &str, title: &str, at: i64, due: Option<i64>) -> Item {
    Item {
        kind: kind.into(),
        title: title.into(),
        detail: String::new(),
        at,
        due,
        path: format!("/x/{title}"),
        count: None,
    }
}

struct Approvals;
impl App for Approvals {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "approvals",
            group: Group::Create,
            path: "/approvals",
            order: 1,
        }
    }
    fn today<'a>(
        &'a self,
        _: &'a Instance,
        user: &'a str,
        now: i64,
    ) -> BoxFuture<'a, Result<Today, String>> {
        let user = user.to_string();
        Box::pin(async move {
            Ok(Today {
                needs: vec![
                    item(
                        "approval",
                        &format!("later for {user}"),
                        now - HOUR,
                        Some(now + 5 * HOUR),
                    ),
                    item("approval", "soon", now - 2 * HOUR, Some(now + HOUR)),
                ],
                next: vec![
                    Next {
                        title: "over".into(),
                        start: now - 2 * HOUR,
                        end: now - HOUR,
                        path: "/c/0".into(),
                        ..Default::default()
                    },
                    Next {
                        title: "review".into(),
                        start: now + 2 * HOUR,
                        end: now + 3 * HOUR,
                        path: "/c/1".into(),
                        call: Some("/calls/r".into()),
                        people: 6,
                        place: None,
                    },
                ],
                recent: vec![item("document", "brief", now - 3 * HOUR, None)],
            })
        })
    }
}

struct Mail;
impl App for Mail {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "mail",
            group: Group::Communicate,
            path: "/mail",
            order: 1,
        }
    }
    fn today<'a>(
        &'a self,
        _: &'a Instance,
        _: &'a str,
        now: i64,
    ) -> BoxFuture<'a, Result<Today, String>> {
        Box::pin(async move {
            Ok(Today {
                needs: vec![
                    item("mail", "newest mail", now - 10_000, None),
                    item("mail", "older mail", now - HOUR, None),
                ],
                next: vec![Next {
                    title: "sync".into(),
                    start: now + 4 * HOUR,
                    end: now + 5 * HOUR,
                    path: "/c/2".into(),
                    ..Default::default()
                }],
                recent: vec![item("folder", "photos", now - 60_000, None)],
            })
        })
    }
}

struct Broken;
impl App for Broken {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "broken",
            group: Group::Organise,
            path: "/broken",
            order: 1,
        }
    }
    fn today<'a>(
        &'a self,
        _: &'a Instance,
        _: &'a str,
        _: i64,
    ) -> BoxFuture<'a, Result<Today, String>> {
        Box::pin(async { Err("down".to_string()) })
    }
}

#[test]
fn today_merges_every_apps_answer() {
    let apps: Vec<Arc<dyn App>> = vec![Arc::new(Approvals), Arc::new(Mail), Arc::new(Broken)];
    let instance = testing::instance(apps);
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let me = signed_in(&instance, "maja@lumen.example", Role::Member);
    assert_eq!(401, client.get("/api/v1/today").send().status());
    let r = client
        .get("/api/v1/today")
        .header("Authorization", &format!("Bearer {me}"))
        .send();
    assert_eq!(200, r.status(), "{}", r.body_text());
    let today: Value = serde_json::from_str(r.body_text()).unwrap();
    let titles = |key: &str| -> Vec<String> {
        today[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["title"].as_str().unwrap().to_string())
            .collect()
    };
    // Due soonest first, then the newest without a due time.
    let needs = titles("needs");
    assert_eq!("soon", needs[0]);
    assert!(needs[1].starts_with("later for "), "{needs:?}");
    assert_eq!(vec!["newest mail", "older mail"], needs[2..].to_vec());
    // What is over is gone; the rest by start.
    assert_eq!(vec!["review", "sync"], titles("next"));
    assert_eq!("/calls/r", today["next"][0]["call"]);
    assert_eq!(6, today["next"][0]["people"]);
    assert_eq!(vec!["photos", "brief"], titles("recent"));
}
