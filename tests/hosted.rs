//! Hosted Ortus: two workspaces in one program never see each other. Both
//! have a person with the same address; a session, a person invited and a
//! host name of one never reach the other, and a host that names no
//! workspace is not found.

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::config::Config;
use ortus_core::hosted::{HostedApp, Settings, Workspaces};
use ortus_core::instance::testing_auth::signed_in;
use rust_web_server::test_client::TestClient;
use serde_json::Value;

fn base(root: &std::path::Path) -> Config {
    let dir = root.to_string_lossy().to_string();
    Config::load(None, &|name| match name {
        "ORTUS_DATA_DIR" => Some(dir.clone()),
        "ORTUS_APPS_OFF" => Some("none".into()),
        _ => None,
    })
    .unwrap()
}

#[test]
fn two_workspaces_in_one_program_never_see_each_other() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (alpha_ws, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let (beta_ws, beta) = rt.block_on(workspaces.create("beta", 0)).unwrap();
    assert_ne!(alpha_ws.id, beta_ws.id);
    assert!(
        rt.block_on(workspaces.create("alpha", 0)).is_err(),
        "a name is taken once"
    );
    assert!(
        rt.block_on(workspaces.create("admin", 0)).is_err(),
        "reserved"
    );
    assert!(
        rt.block_on(workspaces.create("Not Valid", 0)).is_err(),
        "not a host name"
    );

    // The same person, an owner in each.
    let a = signed_in(&alpha, "olena@ministry.example", Role::Owner);
    let b = signed_in(&beta, "olena@ministry.example", Role::Owner);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let get = |host: &str, token: &str, path: &str| {
        client
            .get(path)
            .header("Host", host)
            .header("Cookie", &format!("ortus={token}"))
            .send()
    };
    let me = |host: &str, token: &str| -> Value {
        let r = get(host, token, "/api/v1/me");
        assert_eq!(200, r.status(), "{host}: {}", r.body_text());
        serde_json::from_str(r.body_text()).unwrap()
    };
    let alpha_me = me("alpha.ortus.test", &a);
    let beta_me = me("beta.ortus.test", &b);
    assert_ne!(alpha_me["id"], beta_me["id"], "two people, not one");

    // A session of one workspace is nothing in the other.
    assert_eq!(401, get("beta.ortus.test", &a, "/api/v1/me").status());
    assert_eq!(401, get("alpha.ortus.test", &b, "/api/v1/me").status());

    // Someone invited to alpha is not in beta.
    let invited = client
        .post("/api/v1/admin/users")
        .header("Host", "alpha.ortus.test")
        .header("Cookie", &format!("ortus={a}"))
        .header("X-Requested-With", "ortus")
        .header("Content-Type", "application/json")
        .body_text(r#"{"email":"taras@ministry.example","name":"Taras Koval"}"#)
        .send();
    assert_eq!(200, invited.status(), "{}", invited.body_text());
    let people = |host: &str, token: &str| {
        get(host, token, "/api/v1/admin/users")
            .body_text()
            .to_string()
    };
    assert!(people("alpha.ortus.test", &a).contains("taras@ministry.example"));
    assert!(
        !people("beta.ortus.test", &b).contains("taras@ministry.example"),
        "alpha's invitation is not in beta"
    );

    // Hosts that name no workspace.
    for host in [
        "gamma.ortus.test",
        "ortus.test",
        "alpha.ortus.test.evil.example",
        "evil.example",
        "admin.ortus.test",
    ] {
        assert_eq!(404, get(host, &a, "/api/v1/me").status(), "{host}");
    }

    // An idle workspace closes and opens again on its next request.
    assert_eq!(2, workspaces.open_count());
    drop((alpha, beta));
    assert_eq!(2, workspaces.close_idle(i64::MAX).len());
    assert_eq!(0, workspaces.open_count());
    assert_eq!(
        404,
        get("alpha.ortus.test", &a, "/api/v1/me").status(),
        "closed: the sync path does not open"
    );

    // Opened again from its own files, with its data and sessions.
    let reopened = rt
        .block_on(workspaces.instance_for_host("Alpha.Ortus.Test", 1))
        .unwrap()
        .expect("alpha opens again");
    assert_eq!(alpha_me["id"], me("alpha.ortus.test", &a)["id"]);
    assert!(people("alpha.ortus.test", &a).contains("taras@ministry.example"));
    assert!(rt
        .block_on(workspaces.instance_for_host("gamma.ortus.test", 1))
        .unwrap()
        .is_none());
    drop(reopened);

    // Closed, a workspace is opened again when its work is due: here a
    // job queued for t = 5000, and the hourly sweeps at the latest.
    let alpha = rt
        .block_on(workspaces.instance_for_host("alpha.ortus.test", 1))
        .unwrap()
        .unwrap();
    rt.block_on(ortus_core::jobs::enqueue(
        alpha.store.as_ref(),
        &ortus_core::jobs::NewJob {
            id: "later",
            kind: "core.test-later",
            payload: "{}",
            run_at: 5000,
            max_attempts: 1,
        },
        1,
    ))
    .unwrap();
    drop(alpha);
    let closed = workspaces.close_idle(i64::MAX);
    assert_eq!(1, closed.len(), "alpha (beta was never opened again)");
    assert_eq!(1, rt.block_on(workspaces.plan_wakes(closed, 1000)));
    // beta was closed without a plan: due from its creation (0) once.
    assert_eq!(
        1,
        rt.block_on(workspaces.wake_due(4999, 900_000, 50)).unwrap()
    );
    assert_eq!(1, workspaces.open_count(), "beta, woken");
    let closed = workspaces.close_idle(i64::MAX);
    rt.block_on(workspaces.plan_wakes(closed, 4999));
    assert_eq!(0, workspaces.open_count());
    assert_eq!(
        0,
        rt.block_on(workspaces.wake_due(4999, 900_000, 50)).unwrap(),
        "nothing due yet"
    );
    assert_eq!(
        1,
        rt.block_on(workspaces.wake_due(5000, 900_000, 50)).unwrap(),
        "alpha's job is due"
    );
    assert_eq!(1, workspaces.open_count());
    // Woken, it closes a minute later unless someone comes.
    assert_eq!(0, workspaces.close_idle(5000 - 900_000 + 59_000).len());
    assert_eq!(1, workspaces.close_idle(5000 - 900_000 + 61_000).len());
    // Not woken twice for the same plan.
    assert_eq!(
        0,
        rt.block_on(workspaces.wake_due(5000, 900_000, 50)).unwrap()
    );
    let later = 5000 + 3_600_000;
    assert_eq!(
        2,
        rt.block_on(workspaces.wake_due(later, 900_000, 50))
            .unwrap(),
        "an hour later both: each was used (made, opened by a request) before"
    );
    // Woken only for their own work, nobody using them: a day, not an
    // hour, until they wake again (most free workspaces sleep).
    let closed = workspaces.close_idle(i64::MAX);
    rt.block_on(workspaces.plan_wakes(closed, later));
    assert_eq!(
        1,
        rt.block_on(workspaces.wake_due(later + 3_600_000, 900_000, 50))
            .unwrap(),
        "within the hour only alpha, for its queued job; beta, unused, sleeps"
    );
    workspaces.close_idle(i64::MAX);
    assert!(
        rt.block_on(workspaces.wake_due(later + 24 * 3_600_000, 900_000, 50))
            .unwrap()
            >= 1,
        "beta a day later, for its daily sweeps"
    );
    std::fs::remove_dir_all(&root).ok();
}

/// A connection that says it still uses a workspace keeps it open.
#[test]
fn a_workspace_in_use_is_not_closed() {
    use ortus_core::app::Finder;
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (_, alpha) = rt.block_on(workspaces.create("alpha", 1)).unwrap();
    // Opened at t = 1: idle since then.
    workspaces.in_use(&alpha);
    let data_dir = alpha.config.data_dir.clone();
    drop(alpha);
    assert_eq!(
        0,
        workspaces.close_idle(1000).len(),
        "used just now, by a connection"
    );
    assert_eq!(1, workspaces.close_idle(i64::MAX).len());
    assert_eq!(
        "mx.ortus.test",
        workspaces.mail_host(),
        "the shared listeners' name"
    );
    let found = rt
        .block_on(workspaces.by_domain("Alpha.Ortus.Test."))
        .unwrap()
        .expect("a mail domain finds its workspace");
    assert_eq!(data_dir, found.config.data_dir);
    assert!(rt
        .block_on(workspaces.by_domain("ortus.test"))
        .unwrap()
        .is_none());
    drop(found);
    std::fs::remove_dir_all(&root).ok();
}

/// A workspace whose instance someone still holds (a mail session, a
/// streamed answer) is neither closed when idle nor evicted, so opening
/// it again gives the same instance: never two on one database.
#[test]
fn a_held_workspace_stays_open_and_is_never_opened_twice() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    workspaces.set_max_open(1);
    let (_, alpha) = rt.block_on(workspaces.create("alpha", 1)).unwrap();
    assert!(
        workspaces.close_idle(i64::MAX).is_empty(),
        "held: not closed"
    );
    // beta opens past the most: alpha is held, so it is not closed (the
    // most is exceeded rather than closing what is in use).
    drop(rt.block_on(workspaces.create("beta", 2)).unwrap());
    assert_eq!(2, workspaces.open_count());
    let again = rt
        .block_on(workspaces.instance_for_host("alpha.ortus.test", 3))
        .unwrap()
        .unwrap();
    assert!(Arc::ptr_eq(&alpha, &again), "the same instance");
    drop((alpha, again));
    assert_eq!(
        2,
        workspaces.close_idle(i64::MAX).len(),
        "let go: both close"
    );
    std::fs::remove_dir_all(&root).ok();
}

/// Past the most that may be open, the least recently used workspace that
/// no request holds is closed (and plans its next wake).
#[test]
fn past_the_most_open_the_least_recently_used_closes() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    workspaces.set_max_open(2);
    let open = |name: &str, at: i64| {
        drop(
            rt.block_on(workspaces.instance_for_host(&format!("{name}.ortus.test"), at))
                .unwrap()
                .unwrap(),
        )
    };
    for (n, name) in ["alpha", "beta", "gamma"].iter().enumerate() {
        drop(rt.block_on(workspaces.create(name, n as i64 + 1)).unwrap());
    }
    // gamma opened third: alpha, used longest ago, closed.
    assert_eq!(2, workspaces.open_count());
    // alpha again: beta is now the oldest.
    open("alpha", 4);
    assert_eq!(2, workspaces.open_count());
    let mut still: Vec<String> = workspaces
        .close_idle(i64::MAX)
        .into_iter()
        .map(|(_, instance)| instance.config.public_url.clone())
        .collect();
    still.sort();
    assert_eq!(
        vec!["http://alpha.ortus.test", "http://gamma.ortus.test"],
        still
    );
    std::fs::remove_dir_all(&root).ok();
}

/// An owner deletes their workspace by typing its name: it answers nothing
/// from then on, its data is gone, and its name stays reserved (no one
/// else gets its mail) until the operator releases it.
#[test]
fn an_owner_deletes_a_workspace_and_its_name_stays_reserved() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (ws, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let owner = signed_in(&alpha, "olena@alpha.ortus.test", Role::Owner);
    let member = signed_in(&alpha, "taras@alpha.ortus.test", Role::Member);
    let data_dir = alpha.config.data_dir.clone();
    drop(alpha);
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let delete = |token: &str, confirm: &str| {
        client
            .post("/api/v1/workspace/delete")
            .header("Host", "alpha.ortus.test")
            .header("Cookie", &format!("ortus={token}"))
            .header("X-Requested-With", "ortus")
            .header("Content-Type", "application/json")
            .body_text(&format!(r#"{{"confirm":"{confirm}"}}"#))
            .send()
    };
    assert_eq!(403, delete(&member, "alpha").status(), "owners only");
    let wrong = delete(&owner, "alpah");
    assert_eq!(400, wrong.status(), "{}", wrong.body_text());
    assert!(data_dir.exists());
    let done = delete(&owner, "Alpha");
    assert_eq!(200, done.status(), "{}", done.body_text());

    assert!(!data_dir.exists(), "its database and files are gone");
    assert_eq!(
        404,
        client
            .get("/api/v1/me")
            .header("Host", "alpha.ortus.test")
            .header("Cookie", &format!("ortus={owner}"))
            .send()
            .status()
    );
    assert!(rt
        .block_on(workspaces.instance_for_host("alpha.ortus.test", 1))
        .unwrap()
        .is_none());
    assert!(
        rt.block_on(workspaces.create("alpha", 2)).is_err(),
        "the name stays reserved"
    );
    let directory = workspaces.directory();
    assert_eq!(
        "deleted",
        rt.block_on(directory.by_name("alpha"))
            .unwrap()
            .unwrap()
            .state
    );
    assert!(!rt.block_on(directory.release("beta")).unwrap());
    assert!(rt.block_on(directory.release("alpha")).unwrap());
    let (again, _) = rt.block_on(workspaces.create("alpha", 3)).unwrap();
    assert_ne!(ws.id, again.id, "a new workspace, not the old one");
    std::fs::remove_dir_all(&root).ok();
}

/// A workspace starts on the free plan's limits; a plan set for it, or an
/// unlimited flag (on it, or on its owner's own address), reaches it at
/// once when it is open.
#[test]
fn a_workspace_has_its_plans_limits() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (ws, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let limits = alpha.limits();
    assert_eq!("free", limits.plan);
    assert_eq!(Some(5), limits.seats);
    assert_eq!(Some(4), limits.call_people);

    let directory = workspaces.directory();
    assert!(rt
        .block_on(directory.set_plan("alpha", "gold", 3, 0))
        .is_err());
    rt.block_on(directory.set_plan("alpha", "team", 12, 50))
        .unwrap();
    rt.block_on(workspaces.refresh_limits(&ws.id, 0)).unwrap();
    let limits = alpha.limits();
    assert_eq!(("team", Some(12)), (limits.plan.as_str(), limits.seats));
    assert!(limits.own_domains);

    // Unlimited by its owner's own address, then by the workspace.
    rt.block_on(directory.set_contact(&ws.id, "olena@outside.example"))
        .unwrap();
    rt.block_on(directory.set_unlimited_person("Olena@Outside.Example", true, "operator", 1))
        .unwrap();
    assert_eq!(
        vec![ws.id.clone()],
        rt.block_on(directory.owned_by("olena@outside.example"))
            .unwrap()
    );
    rt.block_on(workspaces.refresh_limits(&ws.id, 0)).unwrap();
    assert!(alpha.limits().is_unlimited());
    rt.block_on(directory.set_unlimited_person("olena@outside.example", false, "operator", 2))
        .unwrap();
    rt.block_on(workspaces.refresh_limits(&ws.id, 0)).unwrap();
    assert_eq!("team", alpha.limits().plan);
    rt.block_on(directory.set_unlimited("alpha", true, "operator", 3))
        .unwrap();
    rt.block_on(workspaces.refresh_limits(&ws.id, 0)).unwrap();
    assert_eq!("unlimited", alpha.limits().plan);

    // An installation of its own has none.
    assert!(ortus_core::instance::testing::instance(Vec::new())
        .limits()
        .is_unlimited());
    drop(alpha);
    std::fs::remove_dir_all(&root).ok();
}

/// A suspended workspace does no work: closed, it is never woken, so the
/// mail in its outbox does not leave until it is active again.
#[test]
fn a_suspended_workspace_is_never_woken() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (_, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    // Work waiting: due at once.
    rt.block_on(ortus_core::jobs::enqueue(
        alpha.store.as_ref(),
        &ortus_core::jobs::NewJob {
            id: "outbox",
            kind: "core.test-send",
            payload: "{}",
            run_at: 10,
            max_attempts: 1,
        },
        1,
    ))
    .unwrap();
    drop(alpha);
    let closed = workspaces.close_idle(i64::MAX);
    rt.block_on(workspaces.plan_wakes(closed, 5));
    rt.block_on(workspaces.directory().set_suspended("alpha", true))
        .unwrap();
    assert_eq!(
        0,
        rt.block_on(workspaces.wake_due(1_000_000, 900_000, 50))
            .unwrap()
    );
    assert_eq!(0, workspaces.open_count(), "it stays closed");
    rt.block_on(workspaces.directory().set_suspended("alpha", false))
        .unwrap();
    assert_eq!(
        1,
        rt.block_on(workspaces.wake_due(1_000_000, 900_000, 50))
            .unwrap(),
        "active again: woken for its work"
    );
    std::fs::remove_dir_all(&root).ok();
}

/// The phones find a hosted workspace from a mailbox address there
/// (`olena@alpha.ortus.cc`): the workspace names itself at
/// `/.well-known/ortus`.
#[test]
fn the_phones_find_a_workspace_from_its_mail_domain() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (_, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let client = TestClient::new(HostedApp::new(Arc::clone(&workspaces)));
    let found = client
        .get("/.well-known/ortus")
        .header("Host", "alpha.ortus.test")
        .send();
    assert_eq!(200, found.status(), "{}", found.body_text());
    let named: Value = serde_json::from_str(found.body_text()).unwrap();
    assert_eq!("http://alpha.ortus.test", named["server"]);
    drop(alpha);
    std::fs::remove_dir_all(&root).ok();
}

/// The operator restores one workspace to a restore point: only while it
/// is suspended (nothing has it open); what it held is kept aside.
#[test]
fn one_workspace_is_restored_to_a_restore_point() {
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(base(&root), settings, Vec::new()))
        .unwrap();
    let (_, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    signed_in(&alpha, "olena@alpha.ortus.test", Role::Owner);
    rt.block_on(ortus_core::points::run(&alpha)).unwrap();
    let points = rt.block_on(workspaces.points_of("alpha")).unwrap();
    assert_eq!(1, points.len(), "{points:?}");
    // After the point: someone new.
    signed_in(&alpha, "late@alpha.ortus.test", Role::Member);
    let people = |instance: &Arc<ortus_core::instance::Instance>| {
        rt.block_on(ortus_core::plans::seats_used(instance.store.as_ref()))
            .unwrap()
    };
    assert_eq!(2, people(&alpha));

    assert!(
        rt.block_on(workspaces.restore("alpha", &points[0], 1))
            .is_err(),
        "not while active"
    );
    drop(alpha);
    rt.block_on(workspaces.directory().set_suspended("alpha", true))
        .unwrap();
    workspaces.close_idle(i64::MAX);
    let aside = rt
        .block_on(workspaces.restore("alpha", &points[0], 1))
        .unwrap();
    assert!(aside.join("ortus.db").exists(), "what it held, kept aside");
    rt.block_on(workspaces.directory().set_suspended("alpha", false))
        .unwrap();
    let again = rt
        .block_on(workspaces.instance_for_host("alpha.ortus.test", 2))
        .unwrap()
        .unwrap();
    assert_eq!(1, people(&again), "as at the point");
    assert!(rt
        .block_on(ortus_core::auth::accounts::by_email(
            again.store.as_ref(),
            "olena@alpha.ortus.test"
        ))
        .unwrap()
        .is_some());
    drop(again);
    std::fs::remove_dir_all(&root).ok();
}

/// With a master key set, a workspace's key is derived from it: no key
/// file on the volume, the same key when it opens again, another for
/// another workspace.
#[test]
fn workspace_keys_come_back_from_the_master_key() {
    use base64::Engine;
    let root =
        std::env::temp_dir().join(format!("ortus-hosted-{}", ortus_core::auth::random_hex(6)));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut config = base(&root);
    config.vars = ortus_core::config::Vars::Own(
        [(
            "ORTUS_SECRETS_KEY".to_string(),
            base64::engine::general_purpose::STANDARD.encode([9u8; 32]),
        )]
        .into_iter()
        .collect(),
    );
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = rt
        .block_on(Workspaces::new(config, settings, Vec::new()))
        .unwrap();
    let (_, alpha) = rt.block_on(workspaces.create("alpha", 0)).unwrap();
    let (_, beta) = rt.block_on(workspaces.create("beta", 0)).unwrap();
    assert!(
        !alpha.config.data_dir.join("secrets.key").exists(),
        "no key on the volume"
    );
    let key = alpha.keys.current_id().to_string();
    assert_ne!(key, beta.keys.current_id(), "each its own");
    let sealed = alpha.keys.seal(b"a secret");
    drop((alpha, beta));
    workspaces.close_idle(i64::MAX);
    let again = rt
        .block_on(workspaces.instance_for_host("alpha.ortus.test", 1))
        .unwrap()
        .unwrap();
    assert_eq!(key, again.keys.current_id(), "the same key again");
    assert_eq!(
        b"a secret".to_vec(),
        again.keys.open(sealed.as_bytes()).unwrap()
    );
    drop(again);
    std::fs::remove_dir_all(&root).ok();
}
