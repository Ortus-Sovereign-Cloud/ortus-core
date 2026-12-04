//! A focus block holds notifications: what came in it waits (calls
//! excepted) and is counted by app, until the block ends or the person
//! asks to see it (?held=1).

use std::sync::Arc;

use ortus_core::app::{App, AppInfo, Group};
use ortus_core::auth::accounts::Role;
use ortus_core::instance::{testing, testing_auth::signed_in, Instance};
use ortus_core::interfaces::{AgendaItem, Calendar, Invitation};
use ortus_core::notify::{Kind, Notice};
use ortus_core::runtime::block_on;
use ortus_core::services::Services;
use ortus_core::storage::BoxFuture;
use rust_web_server::test_client::TestClient;
use serde_json::{json, Value};

/// Focus from 30 minutes ago to 30 minutes on, for everyone.
struct Focused;

impl Calendar for Focused {
    fn receive<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Invitation, String>> {
        Box::pin(async { Err("no".to_string()) })
    }
    fn invitation<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Option<Invitation>, String>> {
        Box::pin(async { Ok(None) })
    }
    fn respond<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Invitation, String>> {
        Box::pin(async { Err("no".to_string()) })
    }
    fn agenda<'a>(
        &'a self,
        _: &'a str,
        _: i64,
        _: i64,
    ) -> BoxFuture<'a, Result<Vec<AgendaItem>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn free_times<'a>(
        &'a self,
        _: &'a str,
        _: &'a [String],
        _: i64,
        _: i64,
        _: i64,
        _: usize,
    ) -> BoxFuture<'a, Result<Vec<i64>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn focus_now<'a>(
        &'a self,
        _: &'a str,
        now: i64,
    ) -> BoxFuture<'a, Result<Option<(i64, i64)>, String>> {
        Box::pin(async move { Ok(Some((now - 1_800_000, now + 1_800_000))) })
    }
}

struct FakeCalendar;

impl App for FakeCalendar {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "calendar",
            group: Group::Organise,
            path: "/calendar",
            order: 1,
        }
    }
    fn provide(&self, _: &Arc<Instance>, services: &Services) {
        services.provide::<dyn Calendar>("calendar", Arc::new(Focused));
    }
}

#[test]
fn a_focus_block_holds_what_comes_in_it() {
    let instance = testing::instance(vec![Arc::new(FakeCalendar)]);
    for app in instance.apps.clone() {
        app.provide(&instance, &instance.services);
    }
    let token = signed_in(&instance, "maja@lumen.example", Role::Member);
    let me = block_on(ortus_core::auth::accounts::by_email(
        instance.store.as_ref(),
        "maja@lumen.example",
    ))
    .unwrap()
    .unwrap()
    .id;
    let tell = |app: &'static str, title: &str| {
        block_on(ortus_core::notify::add(
            instance.store.as_ref(),
            &me,
            &Notice {
                app,
                kind: Kind::Mention,
                title,
                detail: "",
                path: "/",
                key: None,
                args: json!({}),
            },
        ))
        .unwrap();
    };
    tell("chat", "one");
    tell("chat", "two");
    tell("mail", "three");
    tell("calls", "a call");
    let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
    let get = |path: &str| -> Value {
        serde_json::from_str(
            client
                .get(path)
                .header("Authorization", &format!("Bearer {token}"))
                .send()
                .body_text(),
        )
        .unwrap()
    };
    let list = get("/api/v1/notifications");
    let titles: Vec<&str> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["title"].as_str().unwrap())
        .collect();
    assert_eq!(
        vec!["a call"],
        titles,
        "only the call comes through: {list}"
    );
    assert_eq!(
        json!({"chat": 2, "mail": 1}),
        list["held"]["apps"],
        "{list}"
    );
    assert!(list["held"]["to"].as_i64().unwrap() > list["held"]["from"].as_i64().unwrap());
    assert_eq!(
        json!(1),
        list["unread"],
        "held ones are not counted: {list}"
    );
    let all = get("/api/v1/notifications?held=1");
    assert_eq!(4, all["items"].as_array().unwrap().len(), "{all}");
    assert_eq!(Value::Null, all["held"]);
}
