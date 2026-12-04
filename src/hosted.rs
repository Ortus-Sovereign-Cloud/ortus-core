//! Hosted Ortus: many workspaces in one program.
//!
//! Each workspace is a whole installation of its own, with its own SQLite
//! file, files and secrets key under `<root>/workspaces/<id>/`, opened on
//! its first request and closed when idle. The workspace comes from the
//! request's host name (`<name>.<domain>`); a host that names no open
//! workspace is not found, never answered by another workspace.
//!
//! A single installation (the usual way to run Ortus) does not use this
//! module at all.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use rust_web_server::application::{Application, AsyncResponse};
use rust_web_server::prelude::*;

use crate::app::App;
use crate::config::{Config, Database, FileStore, Vars};
use crate::instance::Instance;
use crate::storage::{AsyncStore, SqliteStore, StoreError};

/// Where the workspaces live and the domain they are served under.
#[derive(Clone, Debug)]
pub struct Settings {
    /// The directory holding `hosted.db` and `workspaces/`.
    pub root: PathBuf,
    /// The domain workspaces are named under: `ortus.cc` serves
    /// `<name>.ortus.cc`. A port, when there is one, is part of it
    /// (`localhost:8080`) and of each workspace's public address.
    pub domain: String,
    /// `https`, or `http` for tests on loopback.
    pub scheme: String,
}

/// One workspace in the directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Workspace {
    /// A generated id: names directories and prefixes, never chosen by
    /// anyone.
    pub id: String,
    /// The name people chose: `<name>.<domain>`.
    pub name: String,
    /// `active` or `suspended`.
    pub state: String,
}

/// The directory of workspaces: names, ids and states.
pub struct Directory {
    store: SqliteStore,
}

/// Names a workspace may not take.
const RESERVED: &[&str] = &[
    "app",
    "www",
    "mail",
    "smtp",
    "imap",
    "api",
    "admin",
    "owner",
    "status",
    "help",
    "support",
    "abuse",
    "postmaster",
    "security",
    "billing",
    "login",
    "signup",
    "gov",
    "ministry",
    "police",
    "bank",
    // Names the operators' own site uses beside the workspaces (the demo,
    // the invitation link, TURN, mail policy, mail client set-up).
    "sample",
    "join",
    "turn",
    "mta-sts",
    "autoconfig",
    "autodiscover",
    "docs",
    "blog",
    "static",
    "cdn",
];

/// The directory's own schema, migrated like every other.
const DIRECTORY_SCHEMA: crate::storage::Schema = crate::storage::Schema {
    app: "hosted.directory",
    migrations: &[
        crate::storage::Migration {
            version: 1,
            name: "workspaces",
            // `wake_at`: when a closed workspace has work to do (a queued
            // job, the hourly and daily sweeps).
            sql: "CREATE TABLE IF NOT EXISTS hosted_workspaces (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            state TEXT NOT NULL,
            created_at BIGINT NOT NULL,
            wake_at BIGINT NOT NULL DEFAULT 0
        )",
        },
        crate::hosted_front::SIGNUP,
        crate::storage::Migration {
            version: 3,
            name: "plans: the plan, seats, storage bought, unlimited workspaces and people",
            sql: "ALTER TABLE hosted_workspaces ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
            ALTER TABLE hosted_workspaces ADD COLUMN seats BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE hosted_workspaces ADD COLUMN storage_addon_gb BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE hosted_workspaces ADD COLUMN unlimited_by TEXT;
            ALTER TABLE hosted_workspaces ADD COLUMN unlimited_at BIGINT;
            CREATE TABLE hosted_unlimited_people (
                email TEXT PRIMARY KEY,
                set_by TEXT NOT NULL,
                set_at BIGINT NOT NULL
            )",
        },
        crate::storage::Migration {
            version: 4,
            name: "usage: people and storage of each workspace, measured as it closes",
            sql: "CREATE TABLE hosted_usage (
                id TEXT PRIMARY KEY,
                people BIGINT NOT NULL,
                stored_bytes BIGINT NOT NULL,
                measured_at BIGINT NOT NULL
            )",
        },
        crate::hosted_billing::MIGRATION,
        crate::hosted_billing::MIGRATION_CANCEL_AT,
    ],
};

impl Directory {
    pub async fn open(root: &std::path::Path) -> Result<Self, String> {
        std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
        let store = SqliteStore::open(&root.join("hosted.db")).map_err(|e| e.to_string())?;
        crate::storage::install(&store, &[DIRECTORY_SCHEMA], crate::program::now_ms())
            .await
            .map_err(|e| e.to_string())?;
        Ok(Self { store })
    }

    /// Whether `name` can be a workspace's name: 3 to 30 letters, digits
    /// and inner hyphens, not reserved.
    pub fn name_is_valid(name: &str) -> bool {
        let ok_chars = name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        (3..=30).contains(&name.len())
            && ok_chars
            && !name.starts_with('-')
            && !name.ends_with('-')
            && !name.contains("--")
            && !RESERVED.contains(&name)
    }

    /// Records a new workspace named `name`.
    pub async fn create(&self, name: &str, now_ms: i64) -> Result<Workspace, String> {
        if !Self::name_is_valid(name) {
            return Err(format!("'{name}' cannot be a workspace name"));
        }
        let ws = Workspace {
            id: format!("w{}", crate::auth::random_hex(12)),
            name: name.to_string(),
            state: "active".into(),
        };
        self.store
            .execute(
                "INSERT INTO hosted_workspaces (id, name, state, created_at) VALUES ($1, $2, $3, $4)",
                &[ws.id.as_str().into(), ws.name.as_str().into(), ws.state.as_str().into(), now_ms.into()],
            )
            .await
            .map_err(|e| match e {
                StoreError::Conflict(_) => format!("'{name}' is taken"),
                other => other.to_string(),
            })?;
        Ok(ws)
    }

    /// Active workspaces due to wake at `now_ms`, at most `limit`.
    pub async fn due(&self, now_ms: i64, limit: i64) -> Result<Vec<Workspace>, String> {
        let rows = self
            .store
            .query(
                "SELECT id, name, state FROM hosted_workspaces WHERE state = 'active' AND wake_at <= $1 ORDER BY wake_at LIMIT $2",
                &[now_ms.into(), limit.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(rows
            .iter()
            .map(|r| Workspace {
                id: r.text(0).unwrap_or_default().to_string(),
                name: r.text(1).unwrap_or_default().to_string(),
                state: r.text(2).unwrap_or_default().to_string(),
            })
            .collect())
    }

    /// Sets when workspace `id` next has work while closed.
    pub async fn set_wake(&self, id: &str, at_ms: i64) -> Result<(), String> {
        self.store
            .execute(
                "UPDATE hosted_workspaces SET wake_at = $1 WHERE id = $2",
                &[at_ms.into(), id.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// The directory's own database (the front's tables are there too).
    pub(crate) fn store(&self) -> &SqliteStore {
        &self.store
    }

    /// Marks workspace `id` deleted: it serves nothing, and its name stays
    /// reserved (no one else gets its mail) until [`Self::release`].
    pub async fn mark_deleted(&self, id: &str) -> Result<(), String> {
        self.store
            .execute(
                "UPDATE hosted_workspaces SET state = 'deleted' WHERE id = $1",
                &[id.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Frees the name of a deleted workspace (the operator's decision).
    pub async fn release(&self, name: &str) -> Result<bool, String> {
        self.store
            .execute(
                "DELETE FROM hosted_workspaces WHERE name = $1 AND state = 'deleted'",
                &[name.into()],
            )
            .await
            .map(|n| n == 1)
            .map_err(|e| e.to_string())
    }

    /// Workspace `id`'s plan, as its row says: unlimited when the owner
    /// console made it so, or made its owner's own address so.
    pub async fn plan(&self, id: &str) -> Result<crate::plans::Plan, String> {
        let rows = self
            .store
            .query(
                "SELECT w.plan, w.seats, w.storage_addon_gb, w.unlimited_by IS NOT NULL OR EXISTS (SELECT 1 FROM hosted_unlimited_people p WHERE p.email = w.contact), w.created_at FROM hosted_workspaces w WHERE w.id = $1",
                &[id.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        let row = rows.first().ok_or("no such workspace")?;
        Ok(crate::plans::Plan {
            name: row.text(0).unwrap_or("free").to_string(),
            seats: row.int(1).unwrap_or(0),
            storage_addon_gb: row.int(2).unwrap_or(0),
            unlimited: row.int(3).unwrap_or(0) != 0,
            created_at: row.int(4).unwrap_or(0),
        })
    }

    /// Puts workspace `name` on `plan` (`free` or `team`) with `seats` and
    /// `storage_addon_gb` (Team). Answers its id.
    pub async fn set_plan(
        &self,
        name: &str,
        plan: &str,
        seats: i64,
        storage_addon_gb: i64,
    ) -> Result<String, String> {
        if !matches!(plan, "free" | "team") {
            return Err(format!("'{plan}' is not a plan: free or team"));
        }
        let ws = self
            .by_name(name)
            .await?
            .filter(|w| w.state == "active")
            .ok_or_else(|| format!("{name} is not an active workspace"))?;
        self.store
            .execute(
                "UPDATE hosted_workspaces SET plan = $1, seats = $2, storage_addon_gb = $3 WHERE id = $4",
                &[plan.into(), seats.max(0).into(), storage_addon_gb.max(0).into(), ws.id.as_str().into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(ws.id)
    }

    /// Makes workspace `name` unlimited (no plan limits, no charge), or
    /// not; `by` says who, for the record. Answers its id.
    pub async fn set_unlimited(
        &self,
        name: &str,
        on: bool,
        by: &str,
        now_ms: i64,
    ) -> Result<String, String> {
        let ws = self
            .by_name(name)
            .await?
            .ok_or_else(|| format!("{name} is not a workspace"))?;
        let (by, at): (crate::storage::Value, crate::storage::Value) = if on {
            (by.into(), now_ms.into())
        } else {
            (crate::storage::Value::Null, crate::storage::Value::Null)
        };
        self.store
            .execute(
                "UPDATE hosted_workspaces SET unlimited_by = $1, unlimited_at = $2 WHERE id = $3",
                &[by, at, ws.id.as_str().into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(ws.id)
    }

    /// Makes a person unlimited by their own address (every workspace they
    /// own is), or not.
    pub async fn set_unlimited_person(
        &self,
        email: &str,
        on: bool,
        by: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let email = email.trim().to_ascii_lowercase();
        let result = if on {
            self.store
                .execute(
                    "INSERT INTO hosted_unlimited_people (email, set_by, set_at) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING",
                    &[email.as_str().into(), by.into(), now_ms.into()],
                )
                .await
        } else {
            self.store
                .execute(
                    "DELETE FROM hosted_unlimited_people WHERE email = $1",
                    &[email.as_str().into()],
                )
                .await
        };
        result.map(|_| ()).map_err(|e| e.to_string())
    }

    /// The ids of active workspaces whose owner's own address is `email`.
    pub async fn owned_by(&self, email: &str) -> Result<Vec<String>, String> {
        Ok(self
            .store
            .query(
                "SELECT id FROM hosted_workspaces WHERE contact = $1 AND state = 'active'",
                &[email.trim().to_ascii_lowercase().into()],
            )
            .await
            .map_err(|e| e.to_string())?
            .iter()
            .filter_map(|r| r.text(0).map(str::to_string))
            .collect())
    }

    /// Whether a workspace with id `id` exists (in any state).
    pub async fn exists(&self, id: &str) -> Result<bool, String> {
        if id.is_empty() {
            return Ok(false);
        }
        Ok(!self
            .store
            .query(
                "SELECT 1 FROM hosted_workspaces WHERE id = $1",
                &[id.into()],
            )
            .await
            .map_err(|e| e.to_string())?
            .is_empty())
    }

    /// The owner's own address of workspace `id`.
    pub async fn contact(&self, id: &str) -> Result<Option<String>, String> {
        Ok(self
            .store
            .query(
                "SELECT contact FROM hosted_workspaces WHERE id = $1",
                &[id.into()],
            )
            .await
            .map_err(|e| e.to_string())?
            .first()
            .and_then(|r| r.text(0).map(str::to_string)))
    }

    /// Puts workspace `id` on a plan (billing: by id, any state).
    pub async fn set_plan_by_id(
        &self,
        id: &str,
        plan: &str,
        seats: i64,
        storage_addon_gb: i64,
    ) -> Result<(), String> {
        self.store
            .execute(
                "UPDATE hosted_workspaces SET plan = $1, seats = $2, storage_addon_gb = $3 WHERE id = $4",
                &[plan.into(), seats.max(0).into(), storage_addon_gb.max(0).into(), id.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Workspace `id`'s billing, if it ever bought.
    pub async fn billing(
        &self,
        id: &str,
    ) -> Result<Option<crate::hosted_billing::Billing>, String> {
        let rows = self
            .store
            .query(
                "SELECT customer, subscription, status, interval, period_end, cancel_at FROM hosted_billing WHERE id = $1",
                &[id.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(rows.first().map(|r| crate::hosted_billing::Billing {
            customer: r.text(0).map(str::to_string),
            subscription: r.text(1).map(str::to_string),
            status: r.text(2).unwrap_or_default().to_string(),
            interval: r.text(3).map(str::to_string),
            period_end: r.int(4),
            cancel_at: r.int(5),
        }))
    }

    /// The workspace a Stripe subscription pays for.
    pub async fn by_subscription(&self, subscription: &str) -> Result<Option<String>, String> {
        if subscription.is_empty() {
            return Ok(None);
        }
        Ok(self
            .store
            .query(
                "SELECT id FROM hosted_billing WHERE subscription = $1",
                &[subscription.into()],
            )
            .await
            .map_err(|e| e.to_string())?
            .first()
            .and_then(|r| r.text(0).map(str::to_string)))
    }

    /// Records a finished checkout: the customer and subscription of `id`.
    pub async fn link_billing(
        &self,
        id: &str,
        customer: Option<&str>,
        subscription: Option<&str>,
        now_ms: i64,
    ) -> Result<(), String> {
        self.store
            .execute(
                "INSERT INTO hosted_billing (id, customer, subscription, status, last_event, updated_at) VALUES ($1, $2, $3, 'incomplete', 0, $4) ON CONFLICT (id) DO UPDATE SET customer = COALESCE($2, hosted_billing.customer), subscription = COALESCE($3, hosted_billing.subscription), updated_at = $4",
                &[id.into(), customer.into(), subscription.into(), now_ms.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Applies a subscription's state from an event created at `created`
    /// (seconds); `false` when a later event was applied already (stale).
    #[allow(clippy::too_many_arguments)]
    pub async fn subscription_update(
        &self,
        id: &str,
        customer: Option<&str>,
        subscription: &str,
        status: &str,
        interval: Option<&str>,
        period_end: Option<i64>,
        cancel_at: Option<i64>,
        created: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        self.store
            .execute(
                "INSERT INTO hosted_billing (id, status, last_event, updated_at) VALUES ($1, 'incomplete', 0, $2) ON CONFLICT (id) DO NOTHING",
                &[id.into(), now_ms.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        let n = self
            .store
            .execute(
                "UPDATE hosted_billing SET customer = COALESCE($2, customer), subscription = $3, status = $4, interval = $5, period_end = $6, last_event = $7, updated_at = $8, cancel_at = $9 WHERE id = $1 AND last_event <= $7",
                &[id.into(), customer.into(), subscription.into(), status.into(), interval.into(), period_end.into(), created.into(), now_ms.into(), cancel_at.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(n == 1)
    }

    /// Sets a paying workspace's billing status (a payment failed or went through).
    pub async fn set_billing_status(
        &self,
        id: &str,
        status: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.store
            .execute(
                "UPDATE hosted_billing SET status = $1, updated_at = $2 WHERE id = $3 AND status IN ('active', 'past_due', 'trialing')",
                &[status.into(), now_ms.into(), id.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Notes a Stripe event; `false` when it came before (a replay).
    pub async fn first_time(&self, event: &str, kind: &str, now_ms: i64) -> Result<bool, String> {
        if event.is_empty() {
            return Ok(false);
        }
        self.store
            .execute(
                "INSERT INTO hosted_billing_events (id, kind, outcome, received_at) VALUES ($1, $2, 'received', $3) ON CONFLICT (id) DO NOTHING",
                &[event.into(), kind.into(), now_ms.into()],
            )
            .await
            .map(|n| n == 1)
            .map_err(|e| e.to_string())
    }

    /// Forgets a Stripe event whose handling failed, so its retry is applied.
    pub async fn forget_event(&self, event: &str) -> Result<(), String> {
        self.store
            .execute(
                "DELETE FROM hosted_billing_events WHERE id = $1 AND outcome = 'received'",
                &[event.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Records what came of a Stripe event.
    pub async fn outcome(&self, event: &str, outcome: &str) -> Result<(), String> {
        self.store
            .execute(
                "UPDATE hosted_billing_events SET outcome = $1 WHERE id = $2",
                &[outcome.into(), event.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Suspends workspace `name` (it answers nothing, keeps everything) or
    /// makes it active again.
    pub async fn set_suspended(&self, name: &str, on: bool) -> Result<(), String> {
        let (from, to) = if on {
            ("active", "suspended")
        } else {
            ("suspended", "active")
        };
        let n = self
            .store
            .execute(
                "UPDATE hosted_workspaces SET state = $1 WHERE name = $2 AND state = $3",
                &[to.into(), name.into(), from.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        if n == 1 {
            Ok(())
        } else {
            Err(format!("{name} is not an {from} workspace"))
        }
    }

    /// Records what workspace `id` uses now.
    pub async fn record_usage(
        &self,
        id: &str,
        people: i64,
        stored_bytes: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        self.store
            .execute(
                "INSERT INTO hosted_usage (id, people, stored_bytes, measured_at) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET people = $2, stored_bytes = $3, measured_at = $4",
                &[id.into(), people.into(), stored_bytes.into(), now_ms.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Workspaces whose name or owner's address contains `query`, newest
    /// first, with their plan and last measured usage.
    pub async fn list(&self, query: &str, limit: i64) -> Result<Vec<serde_json::Value>, String> {
        let like = format!("%{}%", query.replace(['%', '_'], ""));
        let rows = self
            .store
            .query(
                "SELECT w.id, w.name, w.state, w.plan, w.seats, w.storage_addon_gb, w.unlimited_by, w.contact, w.created_at, u.people, u.stored_bytes, u.measured_at, EXISTS (SELECT 1 FROM hosted_unlimited_people p WHERE p.email = w.contact) FROM hosted_workspaces w LEFT JOIN hosted_usage u ON u.id = w.id WHERE w.name LIKE $1 OR COALESCE(w.contact, '') LIKE $1 ORDER BY w.created_at DESC LIMIT $2",
                &[like.as_str().into(), limit.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(rows
            .iter()
            .map(|r| {
                serde_json::json!({
                    "id": r.text(0),
                    "name": r.text(1),
                    "state": r.text(2),
                    "plan": r.text(3),
                    "seats": r.int(4),
                    "storage_addon_gb": r.int(5),
                    "unlimited": r.text(6).is_some() || r.int(12).unwrap_or(0) != 0,
                    "unlimited_by": r.text(6),
                    "contact": r.text(7),
                    "created_at": r.int(8),
                    "people": r.int(9),
                    "stored_bytes": r.int(10),
                    "measured_at": r.int(11),
                })
            })
            .collect())
    }

    /// Counts by plan and state, sign-ups today, and the unlimited people.
    pub async fn summary(&self, now_ms: i64) -> Result<serde_json::Value, String> {
        let day = 24 * 60 * 60 * 1000;
        let today = now_ms - now_ms.rem_euclid(day);
        let counts = self
            .store
            .query(
                "SELECT plan, state, COUNT(*) FROM hosted_workspaces GROUP BY plan, state",
                &[],
            )
            .await
            .map_err(|e| e.to_string())?;
        let made_today = self
            .store
            .query(
                "SELECT COUNT(*) FROM hosted_workspaces WHERE created_at >= $1",
                &[today.into()],
            )
            .await
            .map_err(|e| e.to_string())?
            .first()
            .and_then(|r| r.int(0))
            .unwrap_or(0);
        let people = self
            .store
            .query(
                "SELECT email, set_by, set_at FROM hosted_unlimited_people ORDER BY email",
                &[],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(serde_json::json!({
            "workspaces": counts.iter().map(|r| serde_json::json!({"plan": r.text(0), "state": r.text(1), "count": r.int(2)})).collect::<Vec<_>>(),
            "made_today": made_today,
            "unlimited_people": people.iter().map(|r| serde_json::json!({"email": r.text(0), "set_by": r.text(1), "set_at": r.int(2)})).collect::<Vec<_>>(),
        }))
    }

    /// Records the owner's own address (outside the workspace) of `id`.
    pub async fn set_contact(&self, id: &str, email: &str) -> Result<(), String> {
        self.store
            .execute(
                "UPDATE hosted_workspaces SET contact = $1 WHERE id = $2",
                &[email.into(), id.into()],
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// The active workspaces whose contact is `email` (the address that
    /// made them), by name.
    pub async fn made_by(&self, email: &str) -> Result<Vec<String>, String> {
        Ok(self
            .store
            .query(
                "SELECT name FROM hosted_workspaces WHERE lower(contact) = $1 AND state = 'active' ORDER BY name LIMIT 20",
                &[email.to_ascii_lowercase().into()],
            )
            .await
            .map_err(|e| e.to_string())?
            .iter()
            .filter_map(|r| r.text(0).map(str::to_string))
            .collect())
    }

    /// The workspace named `name`.
    pub async fn by_name(&self, name: &str) -> Result<Option<Workspace>, String> {
        let rows = self
            .store
            .query(
                "SELECT id, name, state FROM hosted_workspaces WHERE name = $1",
                &[name.into()],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(rows.first().map(|r| Workspace {
            id: r.text(0).unwrap_or_default().to_string(),
            name: r.text(1).unwrap_or_default().to_string(),
            state: r.text(2).unwrap_or_default().to_string(),
        }))
    }
}

/// A workspace's settings: the shared ones, with its own data directory,
/// database file, files and public address.
pub fn workspace_config(base: &Config, settings: &Settings, ws: &Workspace) -> Config {
    let mut config = base.clone();
    let dir = settings.root.join("workspaces").join(&ws.id);
    config.data_dir = dir.clone();
    config.database = Database::Sqlite {
        file: dir.join("ortus.db"),
    };
    config.files = match &base.files {
        FileStore::Local { .. } => FileStore::Local {
            dir: dir.join("files"),
        },
        FileStore::S3(s3) => {
            let mut s3 = s3.clone();
            let root = s3.root.trim_end_matches('/').to_string();
            s3.root = if root.is_empty() {
                format!("ws/{}", ws.id)
            } else {
                format!("{root}/ws/{}", ws.id)
            };
            FileStore::S3(s3)
        }
    };
    config.public_url = format!("{}://{}.{}", settings.scheme, ws.name, settings.domain);
    // Each workspace is its own organisation: no open signup inside it,
    // and its first person is made by the hosted signup.
    config.signup.open = false;
    config.setup_token = None;
    let mut vars = workspace_vars(base, &ws.id);
    // The operators' own workspace: its owners have the owner console.
    if base
        .var("ORTUS_HOSTED_CONSOLE")
        .is_some_and(|c| c.trim().eq_ignore_ascii_case(&ws.name))
    {
        vars.insert("ORTUS_HOSTED_CONSOLE_HERE".into(), "1".into());
    }
    config.vars = Vars::Own(vars);
    config
}

/// What a workspace reads while running: its own backup place (under the
/// shared one), the shared calendar port. Never the mail host name or
/// the Matrix server name: those follow its own address.
fn workspace_vars(base: &Config, id: &str) -> std::collections::BTreeMap<String, String> {
    let mut vars = std::collections::BTreeMap::new();
    let mut copy = |name: &str| {
        if let Some(v) = base.var(name) {
            vars.insert(name.to_string(), v);
        }
    };
    copy("ORTUS_DAVS_LISTEN");
    if base.var("ORTUS_BACKUP_S3_ENDPOINT").is_some() {
        for name in [
            "ORTUS_BACKUP_S3_ENDPOINT",
            "ORTUS_BACKUP_S3_BUCKET",
            "ORTUS_BACKUP_S3_REGION",
            "ORTUS_BACKUP_S3_ACCESS_KEY",
            "ORTUS_BACKUP_S3_SECRET_KEY",
        ] {
            copy(name);
        }
        let root = base.var("ORTUS_BACKUP_S3_ROOT").unwrap_or_default();
        let root = root.trim_end_matches('/');
        let own = if root.is_empty() {
            format!("ws/{id}")
        } else {
            format!("{root}/ws/{id}")
        };
        vars.insert("ORTUS_BACKUP_S3_ROOT".into(), own);
    } else {
        let shared = base
            .var("ORTUS_BACKUP_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| base.data_dir.join("backups"));
        vars.insert(
            "ORTUS_BACKUP_DIR".into(),
            shared.join("ws").join(id).to_string_lossy().into_owned(),
        );
    }
    vars
}

/// Where the TLS front (rws, on-demand certificates) asks whether a name
/// may have a certificate: `GET /api/v1/hosted/tls?domain=<name>`, 200 for
/// the front and active workspaces, 404 otherwise. Only a trusted proxy
/// asks; to anyone else it is not there.
const TLS_QUESTION: &str = "/api/v1/hosted/tls";

async fn tls_question(
    workspaces: &Workspaces,
    request: &Request,
    connection: &ConnectionInfo,
) -> Option<Response> {
    let (path, query) = request
        .request_uri
        .split_once('?')
        .unwrap_or((request.request_uri.as_str(), ""));
    if path != TLS_QUESTION {
        return None;
    }
    let peer = connection.client.ip.trim_start_matches("::ffff:");
    if !workspaces.base().trusted_proxies.iter().any(|t| t == peer) {
        return Some(not_found(request));
    }
    let domain = query
        .split('&')
        .find_map(|p| p.strip_prefix("domain="))
        .unwrap_or_default();
    Some(if workspaces.tls_allowed(domain).await {
        crate::api::ok(&serde_json::json!({ "domain": domain }))
    } else {
        not_found(request)
    })
}

/// The host name a request names, lower case: its `Host`, or from a
/// trusted reverse proxy (`trusted_proxies`, the one that terminates TLS
/// for every workspace) the `X-Forwarded-Host` it passes on, since it
/// sends its backend's address as `Host`. From anyone else that header
/// is ignored: no one picks another workspace by sending it.
fn host_of(request: &Request, connection: &ConnectionInfo, trusted: &[String]) -> Option<String> {
    let peer = connection.client.ip.trim_start_matches("::ffff:");
    let forwarded = trusted
        .iter()
        .any(|t| t == peer)
        .then(|| request.get_header("X-Forwarded-Host".to_string()))
        .flatten()
        .map(|h| {
            h.value
                .split(',')
                .next()
                .unwrap_or_default()
                .trim()
                .to_string()
        })
        .filter(|h| !h.is_empty());
    let host = match forwarded {
        Some(host) => host,
        None => request
            .get_header("Host".to_string())?
            .value
            .trim()
            .to_string(),
    };
    Some(host.to_ascii_lowercase())
}

type WorkspaceApp = rust_web_server::middleware::WithMiddleware<
    rust_web_server::async_state::AsyncAppWithState<Arc<Instance>>,
>;

/// A closed workspace is woken at least this often.
const WAKE_AT_LATEST_MS: i64 = 60 * 60_000;

/// A workspace nobody used since it last opened (it woke only for its own
/// work) is woken again at least daily (its daily sweeps), not hourly:
/// most free workspaces sleep most of the time.
const DORMANT_WAKE_MS: i64 = 24 * 60 * 60_000;

/// An open workspace.
struct Open {
    instance: Arc<Instance>,
    app: WorkspaceApp,
    last_used: AtomicI64,
    /// Its background jobs' runner, opened and closed with it.
    worker: crate::program::AppWorker,
    /// How many hold `instance` when nothing but this program's own
    /// parts do: more means a connection or a response still uses it.
    baseline: usize,
}

impl Open {
    /// Whether anything still uses the workspace: a request in flight
    /// (holding this entry) or anyone holding its instance (a mail
    /// session, a streamed answer). Such a workspace is never closed, so
    /// one never has two instances on one database.
    fn held(self: &Arc<Self>) -> bool {
        Arc::strong_count(self) > 1 || Arc::strong_count(&self.instance) > self.baseline
    }
}

/// The open workspaces, and how to open the others.
pub struct Workspaces {
    base: Config,
    settings: Settings,
    directory: Directory,
    apps: Vec<Arc<dyn App>>,
    open: Mutex<HashMap<String, Arc<Open>>>,
    /// At most this many open at once: past it, the least recently used
    /// that no request holds are closed (memory, threads, open files).
    max_open: std::sync::atomic::AtomicUsize,
    /// Workspaces a request (or their making) used since they last opened.
    used: Mutex<std::collections::HashSet<String>>,
    /// Names this program's job runners (unique among programs on the
    /// same files).
    worker_name: String,
}

/// Open workspaces at most, unless set otherwise (about 2.3 MB and two
/// threads each, measured).
pub const MAX_OPEN: usize = 2000;

impl Workspaces {
    pub async fn new(
        base: Config,
        settings: Settings,
        apps: Vec<Arc<dyn App>>,
    ) -> Result<Arc<Self>, String> {
        let directory = Directory::open(&settings.root).await?;
        Ok(Arc::new(Self {
            base,
            settings,
            directory,
            apps,
            open: Mutex::new(HashMap::new()),
            max_open: std::sync::atomic::AtomicUsize::new(MAX_OPEN),
            used: Mutex::new(std::collections::HashSet::new()),
            worker_name: format!(
                "hosted-{}-{}-{}",
                std::env::var("HOSTNAME").unwrap_or_else(|_| "host".into()),
                std::process::id(),
                crate::program::now_ms()
            ),
        }))
    }

    pub fn directory(&self) -> &Directory {
        &self.directory
    }

    /// The settings every workspace starts from.
    pub fn base(&self) -> &Config {
        &self.base
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Whether `host` is the front (`app.<domain>`): sign-up, not a workspace.
    fn is_front(&self, host: &str) -> bool {
        host == format!("app.{}", self.settings.domain)
    }

    /// Whether a certificate may be ordered for `domain` (the TLS front's
    /// on-demand question): the front, or an active workspace's address.
    pub async fn tls_allowed(&self, domain: &str) -> bool {
        let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
        if self.is_front(&domain) {
            return true;
        }
        let Some(name) = self.name_of(&domain) else {
            return false;
        };
        matches!(self.directory.by_name(&name).await, Ok(Some(ws)) if ws.state == "active")
    }

    /// The workspace a host name serves, if it is `<name>.<domain>`.
    fn name_of(&self, host: &str) -> Option<String> {
        let suffix = format!(".{}", self.settings.domain);
        let name = host.strip_suffix(&suffix)?;
        Directory::name_is_valid(name).then(|| name.to_string())
    }

    /// Creates a workspace and installs it.
    pub async fn create(
        &self,
        name: &str,
        now_ms: i64,
    ) -> Result<(Workspace, Arc<Instance>), String> {
        let ws = self.directory.create(name, now_ms).await?;
        let instance = self.open_workspace(&ws, now_ms).await?;
        self.mark_used(&ws.id);
        Ok((ws, instance))
    }

    async fn open_workspace(&self, ws: &Workspace, now_ms: i64) -> Result<Arc<Instance>, String> {
        let open = self.opened(ws, now_ms).await?;
        Ok(Arc::clone(&open.instance))
    }

    async fn opened(&self, ws: &Workspace, now_ms: i64) -> Result<Arc<Open>, String> {
        if let Some(open) = self
            .open
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&ws.id)
        {
            open.last_used.store(now_ms, Ordering::Relaxed);
            return Ok(Arc::clone(open));
        }
        let config = workspace_config(&self.base, &self.settings, ws);
        std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
        let key = workspace_key(&self.base, &ws.id, &config.data_dir);
        let instance = Instance::open_with_key(config, self.apps.clone(), now_ms, key).await?;
        instance.set_limits(crate::plans::limits(
            &self.directory.plan(&ws.id).await?,
            now_ms,
        ));
        let app = crate::app(Arc::clone(&instance));
        let worker = crate::program::AppWorker::new(
            Arc::clone(&instance),
            &format!("{}-{}", self.worker_name, ws.id),
        );
        let baseline = Arc::strong_count(&instance);
        let open = Arc::new(Open {
            instance,
            app,
            last_used: AtomicI64::new(now_ms),
            worker,
            baseline,
        });
        let (kept, evicted) = {
            let mut map = self.open.lock().unwrap_or_else(|p| p.into_inner());
            // Two first requests at once: the first one opened wins.
            let kept = Arc::clone(map.entry(ws.id.clone()).or_insert(open));
            (
                kept,
                Self::evict(&mut map, self.max_open.load(Ordering::Relaxed)),
            )
        };
        if !evicted.is_empty() {
            self.plan_wakes(evicted, now_ms).await;
        }
        Ok(kept)
    }

    /// Deletes workspace `ws`: marked deleted first (it answers nothing
    /// from then on), closed, and its database and files removed. Its
    /// restore points expire with the shared ones' rotation.
    pub async fn delete(&self, ws: &Workspace) -> Result<(), String> {
        self.directory.mark_deleted(&ws.id).await?;
        let open = self
            .open
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&ws.id);
        let config = workspace_config(&self.base, &self.settings, ws);
        // Files first (an object store keeps them apart from the disk).
        let files = match &open {
            Some(open) => Some(Arc::clone(&open.instance.files)),
            None => config.open_files().ok().map(Arc::new),
        };
        if let Some(files) = files {
            for key in files.list("").await.map_err(|e| e.to_string())? {
                files.delete(&key).await.map_err(|e| e.to_string())?;
            }
        }
        drop(open);
        match std::fs::remove_dir_all(&config.data_dir) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Applies workspace `id`'s plan to it now, if it is open (a closed one
    /// takes it when it opens).
    pub async fn refresh_limits(&self, id: &str, now_ms: i64) -> Result<(), String> {
        let open = self
            .open
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(id)
            .cloned();
        if let Some(open) = open {
            let plan = self.directory.plan(id).await?;
            open.instance
                .set_limits(crate::plans::limits(&plan, now_ms));
        }
        Ok(())
    }

    /// The restore points of workspace `name`, newest first.
    pub async fn points_of(&self, name: &str) -> Result<Vec<String>, String> {
        let ws = self
            .directory
            .by_name(name)
            .await?
            .ok_or_else(|| format!("{name} is not a workspace"))?;
        let config = workspace_config(&self.base, &self.settings, &ws);
        let dest = crate::points::destination(&config)?;
        // Whole points only: points/<name>/manifest.json is written last.
        let mut names: Vec<String> = dest
            .list("points/")
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter_map(|key| {
                key.strip_prefix("points/")?
                    .strip_suffix("/manifest.json")
                    .map(str::to_string)
            })
            .filter(|n| crate::points::time_of(n).is_some())
            .collect();
        names.sort();
        names.dedup();
        names.reverse();
        Ok(names)
    }

    /// Restores workspace `name` (suspended, so nothing has it open) to its
    /// restore point `point`. What it held is moved aside, not deleted;
    /// answers where. Files on local disk only.
    pub async fn restore(&self, name: &str, point: &str, now_ms: i64) -> Result<PathBuf, String> {
        let ws = self
            .directory
            .by_name(name)
            .await?
            .ok_or_else(|| format!("{name} is not a workspace"))?;
        if ws.state != "suspended" {
            return Err(format!(
                "suspend {name} first (the owner console), so nothing has it open while it is restored"
            ));
        }
        let config = workspace_config(&self.base, &self.settings, &ws);
        if !matches!(config.files, FileStore::Local { .. }) {
            return Err("its files are in an object store: move them aside by hand first".into());
        }
        let keys = crate::secrets::Keyring::load(
            &config.data_dir,
            workspace_key(&self.base, &ws.id, &config.data_dir),
        )?;
        let dest = crate::points::destination(&config)?;
        crate::points::verify(&dest, point, &keys)
            .await
            .map_err(|e| e.to_string())?;
        let taken = self
            .settings
            .root
            .join(format!("restore-{}-{now_ms}", ws.id));
        crate::points::export(&dest, point, &taken)
            .await
            .map_err(|e| e.to_string())?;
        let schemas = crate::instance::schemas(&self.apps);
        let checked = crate::backup::check(&taken, &schemas).map_err(|e| e.to_string())?;
        // What it held goes aside; its key comes back with it.
        let aside = config
            .data_dir
            .with_file_name(format!("{}.before-{now_ms}", ws.id));
        std::fs::rename(&config.data_dir, &aside).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
        let key = aside.join("secrets.key");
        if key.exists() {
            std::fs::copy(&key, config.data_dir.join("secrets.key")).map_err(|e| e.to_string())?;
        }
        let store = config.open_store().await.map_err(|e| e.to_string())?;
        let files = config.open_files().map_err(|e| e.to_string())?;
        crate::backup::restore(&checked, &schemas, store.as_ref(), &files, now_ms)
            .await
            .map_err(|e| e.to_string())?;
        crate::secrets::check(store.as_ref(), &keys).await?;
        std::fs::remove_dir_all(&taken).ok();
        Ok(aside)
    }

    fn mark_used(&self, id: &str) {
        self.used
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(id.to_string());
    }

    /// Closes the open workspace named `name` at once (suspended).
    pub fn close_by_name(&self, name: &str) {
        let suffix = format!("//{name}.{}", self.settings.domain);
        self.open
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .retain(|_, open| !open.instance.config.public_url.ends_with(&suffix));
    }

    /// Sets how many workspaces may be open at once.
    pub fn set_max_open(&self, n: usize) {
        self.max_open.store(n.max(1), Ordering::Relaxed);
    }

    /// Closes the least recently used workspaces no request holds until at
    /// most `max` are open; returns them.
    fn evict(map: &mut HashMap<String, Arc<Open>>, max: usize) -> Vec<(String, Arc<Instance>)> {
        if map.len() <= max {
            return Vec::new();
        }
        let mut idle: Vec<(i64, String)> = map
            .iter()
            .filter(|(_, open)| !open.held())
            .map(|(id, open)| (open.last_used.load(Ordering::Relaxed), id.clone()))
            .collect();
        idle.sort();
        let over = map.len() - max;
        idle.into_iter()
            .take(over)
            .filter_map(|(_, id)| map.remove(&id).map(|open| (id, Arc::clone(&open.instance))))
            .collect()
    }

    /// The open workspace a request is for: `None` when its host names no
    /// active workspace.
    async fn for_host(&self, host: &str, now_ms: i64) -> Result<Option<Arc<Open>>, String> {
        let Some(name) = self.name_of(host) else {
            return Ok(None);
        };
        let Some(ws) = self.directory.by_name(&name).await? else {
            return Ok(None);
        };
        if ws.state != "active" {
            return Ok(None);
        }
        let open = self.opened(&ws, now_ms).await?;
        self.mark_used(&ws.id);
        Ok(Some(open))
    }

    /// The workspace installation a host name serves, opened if it was
    /// closed: `None` for a host that names no active workspace.
    pub async fn instance_for_host(
        &self,
        host: &str,
        now_ms: i64,
    ) -> Result<Option<Arc<Instance>>, String> {
        Ok(self
            .for_host(&host.to_ascii_lowercase(), now_ms)
            .await?
            .map(|o| Arc::clone(&o.instance)))
    }

    /// Closes workspaces unused since `before_ms` that no request holds,
    /// and returns them (to [`Self::plan_wakes`]).
    pub fn close_idle(&self, before_ms: i64) -> Vec<(String, Arc<Instance>)> {
        let mut map = self.open.lock().unwrap_or_else(|p| p.into_inner());
        let mut closed = Vec::new();
        map.retain(|id, open| {
            let keep = open.last_used.load(Ordering::Relaxed) >= before_ms || open.held();
            if !keep {
                closed.push((id.clone(), Arc::clone(&open.instance)));
            }
            keep
        });
        closed
    }

    /// Records when each closed workspace next has work: its first queued
    /// job, and at the latest an hour from now (restore points, sweeps) if
    /// a request used it since it opened, else a day.
    pub async fn plan_wakes(&self, closed: Vec<(String, Arc<Instance>)>, now_ms: i64) -> usize {
        let n = closed.len();
        for (id, instance) in closed {
            // What it uses, for the owner console.
            let people = crate::plans::seats_used(instance.store.as_ref())
                .await
                .unwrap_or(0);
            let stored = crate::plans::stored_bytes(&instance).await;
            if let Err(e) = self
                .directory
                .record_usage(&id, people, stored, now_ms)
                .await
            {
                eprintln!("ortus: hosted: {id}: usage: {e}");
            }
            let next = instance
                .store
                .query(
                    "SELECT MIN(run_at) FROM ortus_jobs WHERE state IN ('queued', 'running')",
                    &[],
                )
                .await
                .ok()
                .and_then(|rows| rows.first().and_then(|r| r.int(0)));
            // Used since it opened: a restore point within the hour.
            let used = self
                .used
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .remove(&id);
            let latest = now_ms
                + if used {
                    WAKE_AT_LATEST_MS
                } else {
                    DORMANT_WAKE_MS
                };
            let at = next.map_or(latest, |t| t.min(latest));
            if let Err(e) = self.directory.set_wake(&id, at).await {
                eprintln!("ortus: hosted: {id}: {e}");
            }
        }
        n
    }

    /// Opens closed workspaces whose work is due, for long enough for the
    /// worker to run it (about a minute without requests), at most
    /// `limit` at a time. Returns how many it opened.
    pub async fn wake_due(&self, now_ms: i64, idle_ms: i64, limit: i64) -> Result<usize, String> {
        let mut woken = 0;
        for ws in self.directory.due(now_ms, limit).await? {
            // Not again until it closes and plans its next wake.
            self.directory
                .set_wake(&ws.id, now_ms + WAKE_AT_LATEST_MS)
                .await?;
            let already = self
                .open
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .contains_key(&ws.id);
            if already {
                continue;
            }
            let open = self.opened(&ws, now_ms).await?;
            // Counted as last used just long enough ago to close a minute
            // from now unless someone comes.
            open.last_used
                .store(now_ms - idle_ms + 60_000, Ordering::Relaxed);
            woken += 1;
        }
        Ok(woken)
    }

    /// How many workspaces are open.
    pub fn open_count(&self) -> usize {
        self.open.lock().unwrap_or_else(|p| p.into_inner()).len()
    }

    /// Runs one due job of each open workspace in turn; `false` when none
    /// had one.
    pub async fn run_due_jobs(&self, now_ms: i64) -> bool {
        let open: Vec<(String, Arc<Open>)> = self
            .open
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .map(|(id, open)| (id.clone(), Arc::clone(open)))
            .collect();
        let mut ran = false;
        for (id, open) in open {
            match open.worker.tick(now_ms).await {
                Ok(true) => ran = true,
                Ok(false) => {}
                Err(e) => eprintln!("ortus: hosted: {id}: worker: {e}"),
            }
        }
        ran
    }
}

impl crate::app::Finder for Workspaces {
    fn by_domain<'a>(
        &'a self,
        domain: &'a str,
    ) -> crate::storage::BoxFuture<'a, Result<Option<Arc<Instance>>, String>> {
        Box::pin(async move {
            self.instance_for_host(domain.trim_end_matches('.'), crate::program::now_ms())
                .await
        })
    }

    fn in_use(&self, instance: &Instance) {
        // A workspace's data directory is named by its id.
        let Some(id) = instance
            .config
            .data_dir
            .file_name()
            .and_then(|n| n.to_str())
        else {
            return;
        };
        if let Some(open) = self.open.lock().unwrap_or_else(|p| p.into_inner()).get(id) {
            open.last_used
                .store(crate::program::now_ms(), Ordering::Relaxed);
        }
    }

    fn mail_host(&self) -> String {
        self.base
            .var("ORTUS_MAIL_HOSTNAME")
            .unwrap_or_else(|| format!("mx.{}", self.settings.domain))
            .trim_end_matches('.')
            .to_ascii_lowercase()
    }
}

/// The secrets key of a workspace that has no key file of its own: derived
/// from the program's master key (`ORTUS_SECRETS_KEY`, newest first) and
/// the workspace's id, one way (HMAC-SHA256), so the master key, kept
/// where the operator keeps secrets, brings every workspace's key back
/// after the volume is lost; no workspace's key tells another's or the
/// master. A workspace with its own `secrets.key` keeps it.
pub fn workspace_key(base: &Config, id: &str, data_dir: &std::path::Path) -> Option<String> {
    use base64::Engine;
    if data_dir.join("secrets.key").exists() {
        return None;
    }
    let master = base.var("ORTUS_SECRETS_KEY")?;
    let b64 = base64::engine::general_purpose::STANDARD;
    let derived: Vec<String> = master
        .split(',')
        .filter_map(|m| b64.decode(m.trim()).ok())
        .map(|m| {
            let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, &m);
            let tag = aws_lc_rs::hmac::sign(&key, format!("ortus workspace key:{id}").as_bytes());
            b64.encode(tag.as_ref())
        })
        .collect();
    (!derived.is_empty()).then(|| derived.join(","))
}

/// The HTTP application of hosted Ortus: each request goes to its
/// workspace's own application, found from the host name.
#[derive(Clone)]
pub struct HostedApp {
    workspaces: Arc<Workspaces>,
}

impl HostedApp {
    pub fn new(workspaces: Arc<Workspaces>) -> Self {
        Self { workspaces }
    }
}

fn not_found(request: &Request) -> Response {
    crate::api::ApiError::not_found("There is no such workspace.").response(request)
}

/// Where a workspace's owner deletes it, on the workspace's own address
/// (where their session is): `POST` with `{"confirm": "<its name>"}`.
const DELETE_PATH: &str = "/api/v1/workspace/delete";

#[derive(serde::Deserialize)]
struct Confirm {
    confirm: String,
}

/// An owner deletes their own workspace, typing its name to confirm.
async fn delete_workspace(
    workspaces: &Workspaces,
    open: &Arc<Open>,
    request: &Request,
    host: &str,
) -> Response {
    let instance = &open.instance;
    let session = match crate::auth::check(request, instance, crate::auth::Access::Owner).await {
        Ok(Some(session)) => session,
        Ok(None) | Err(crate::auth::Refusal::SignIn) => {
            return crate::api::ApiError::sign_in().response(request)
        }
        Err(_) => return crate::api::ApiError::forbidden().response(request),
    };
    // Cannot be undone: a recent proof that it is the owner.
    if let Err(e) = crate::auth::step_up::require(instance.store.as_ref(), &session).await {
        return e.response(request);
    }
    let Some(name) = workspaces.name_of(host) else {
        return not_found(request);
    };
    let input: Confirm = match crate::api::body(request) {
        Ok(input) => input,
        Err(e) => return e.response(request),
    };
    if input.confirm.trim().to_ascii_lowercase() != name {
        return crate::api::ApiError {
            status: 400,
            code: "confirm_name",
            message: "Type the workspace's name to delete it.".into(),
        }
        .response(request);
    }
    let ws = match workspaces.directory.by_name(&name).await {
        Ok(Some(ws)) => ws,
        _ => return not_found(request),
    };
    // Nothing more is charged for a workspace that is gone.
    if let Err(e) = crate::hosted_billing::end_for_deletion(workspaces, &ws.id).await {
        eprintln!("ortus: hosted: deleting {name}: {e}");
        return crate::api::ApiError {
            status: 409,
            code: "billing_not_cancelled",
            message: "The subscription could not be cancelled, so nothing was deleted. Try again, or cancel it in Manage billing first.".into(),
        }
        .response(request);
    }
    if let Err(e) = workspaces.delete(&ws).await {
        eprintln!("ortus: hosted: deleting {name}: {e}");
        return crate::api::ApiError::internal().response(request);
    }
    println!(
        "ortus: hosted: workspace {name} ({}) deleted by its owner",
        ws.id
    );
    crate::api::ok(&serde_json::json!({ "deleted": name }))
}

/// Whether `request` is a console call to the operators' workspace.
fn is_console(workspaces: &Workspaces, open: &Open, request: &Request) -> bool {
    request
        .request_uri
        .starts_with(crate::hosted_console::PREFIX)
        && open
            .instance
            .config
            .var("ORTUS_HOSTED_CONSOLE_HERE")
            .is_some()
        && crate::hosted_console::console_name(workspaces).is_some()
}

fn is_billing(request: &Request) -> bool {
    let path = request
        .request_uri
        .split(['?', '#'])
        .next()
        .unwrap_or_default();
    path == crate::hosted_billing::OWNER_PREFIX
        || path.starts_with(&format!("{}/", crate::hosted_billing::OWNER_PREFIX))
}

fn is_delete(request: &Request) -> bool {
    request.method.eq_ignore_ascii_case("POST")
        && request.request_uri.split(['?', '#']).next() == Some(DELETE_PATH)
}

impl Application for HostedApp {
    fn execute(&self, request: &Request, connection: &ConnectionInfo) -> Result<Response, String> {
        // Opening a workspace waits on its database: only the async path
        // does it. A request that arrives here finds an open one or none.
        if let Some(answer) =
            crate::runtime::block_on(tls_question(&self.workspaces, request, connection))
        {
            return Ok(answer);
        }
        let Some(host) = host_of(request, connection, &self.workspaces.base().trusted_proxies)
        else {
            return Ok(not_found(request));
        };
        if self.workspaces.is_front(&host) {
            return Ok(crate::runtime::block_on(crate::hosted_front::answer(
                &self.workspaces,
                request,
                connection,
            )));
        }
        let Some(name) = self.workspaces.name_of(&host) else {
            return Ok(not_found(request));
        };
        let open = {
            let map = self
                .workspaces
                .open
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            map.values()
                .find(|o| {
                    o.instance
                        .config
                        .public_url
                        .ends_with(&format!("//{name}.{}", self.workspaces.settings.domain))
                })
                .cloned()
        };
        match open {
            Some(open) if is_console(&self.workspaces, &open, request) => {
                Ok(crate::runtime::block_on(crate::hosted_console::answer(
                    &self.workspaces,
                    &open.instance,
                    request,
                )))
            }
            Some(open) if is_billing(request) => Ok(crate::runtime::block_on(
                crate::hosted_billing::owner(&self.workspaces, &open.instance, request),
            )),
            Some(open) if is_delete(request) => Ok(crate::runtime::block_on(delete_workspace(
                &self.workspaces,
                &open,
                request,
                &host,
            ))),
            Some(open) => open.app.execute(request, connection),
            None => Ok(not_found(request)),
        }
    }

    fn execute_async<'a>(
        &'a self,
        request: &'a Request,
        connection: &'a ConnectionInfo,
    ) -> Option<AsyncResponse<'a>> {
        let workspaces = Arc::clone(&self.workspaces);
        Some(Box::pin(async move {
            if let Some(answer) = tls_question(&workspaces, request, connection).await {
                return Ok(answer);
            }
            let Some(host) = host_of(request, connection, &workspaces.base().trusted_proxies)
            else {
                return Ok(not_found(request));
            };
            if workspaces.is_front(&host) {
                return Ok(crate::hosted_front::answer(&workspaces, request, connection).await);
            }
            let open = match workspaces.for_host(&host, crate::program::now_ms()).await {
                Ok(Some(open)) => open,
                Ok(None) => return Ok(not_found(request)),
                Err(e) => {
                    eprintln!("ortus: hosted: cannot open the workspace for {host}: {e}");
                    return Ok(crate::api::ApiError::internal().response(request));
                }
            };
            if is_console(&workspaces, &open, request) {
                return Ok(
                    crate::hosted_console::answer(&workspaces, &open.instance, request).await,
                );
            }
            if is_billing(request) {
                return Ok(
                    crate::hosted_billing::owner(&workspaces, &open.instance, request).await,
                );
            }
            if is_delete(request) {
                return Ok(delete_workspace(&workspaces, &open, request, &host).await);
            }
            let answer = match open.app.execute_async(request, connection) {
                Some(future) => future.await,
                None => tokio::task::block_in_place(|| open.app.execute(request, connection)),
            };
            answer
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ws(id: &str, name: &str) -> Workspace {
        Workspace {
            id: id.into(),
            name: name.into(),
            state: "active".into(),
        }
    }

    #[test]
    fn a_workspace_key_comes_from_the_master_key_one_way() {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        let mut base = crate::instance::testing::every_app_on();
        let dir = std::env::temp_dir().join(format!("ortus-key-{}", crate::auth::random_hex(6)));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(
            None,
            workspace_key(&base, "wa", &dir),
            "no master key: a file of its own"
        );
        let (new, old) = (b64.encode([1u8; 32]), b64.encode([2u8; 32]));
        base.vars = Vars::Own(
            [("ORTUS_SECRETS_KEY".to_string(), format!("{new},{old}"))]
                .into_iter()
                .collect(),
        );
        let a = workspace_key(&base, "wa", &dir).unwrap();
        assert_eq!(
            a,
            workspace_key(&base, "wa", &dir).unwrap(),
            "the same each time"
        );
        assert_ne!(
            a,
            workspace_key(&base, "wb", &dir).unwrap(),
            "another workspace, another key"
        );
        let keys: Vec<&str> = a.split(',').collect();
        assert_eq!(2, keys.len(), "one for each master key (rotation)");
        assert!(
            !a.contains(&new) && !a.contains(&old),
            "not the master itself"
        );
        assert_eq!(32, b64.decode(keys[0]).unwrap().len());
        // A workspace with its own key file keeps it.
        std::fs::write(dir.join("secrets.key"), b64.encode([3u8; 32])).unwrap();
        assert_eq!(None, workspace_key(&base, "wa", &dir));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_workspace_reads_only_its_own_settings() {
        let mut base = crate::instance::testing::every_app_on();
        base.data_dir = PathBuf::from("/srv/ortus");
        // What the program's environment says, for an installation of
        // its own.
        base.vars = Vars::Own(
            [
                ("ORTUS_MAIL_HOSTNAME", "mail.shared.example"),
                ("ORTUS_MATRIX_SERVER_NAME", "shared.example"),
                ("ORTUS_SECRETS_KEY", "not for workspaces"),
                ("ORTUS_DAVS_LISTEN", "0.0.0.0:9443"),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        );
        let settings = Settings {
            root: PathBuf::from("/srv/ortus"),
            domain: "ortus.cc".into(),
            scheme: "https".into(),
        };
        let a = workspace_config(&base, &settings, &ws("wa", "alpha"));
        let b = workspace_config(&base, &settings, &ws("wb", "beta"));
        for name in [
            "ORTUS_MAIL_HOSTNAME",
            "ORTUS_MATRIX_SERVER_NAME",
            "ORTUS_SECRETS_KEY",
        ] {
            assert_eq!(None, a.var(name), "{name}");
        }
        assert_eq!(Some("0.0.0.0:9443".into()), a.var("ORTUS_DAVS_LISTEN"));
        assert_eq!(
            Some("/srv/ortus/backups/ws/wa".into()),
            a.var("ORTUS_BACKUP_DIR")
        );
        assert_eq!(
            Some("/srv/ortus/backups/ws/wb".into()),
            b.var("ORTUS_BACKUP_DIR")
        );
        assert_eq!("https://alpha.ortus.cc", a.public_url);

        // Backups to S3: each under its own prefix of the shared root.
        base.vars = Vars::Own(
            [
                ("ORTUS_BACKUP_S3_ENDPOINT", "https://s3.example"),
                ("ORTUS_BACKUP_S3_BUCKET", "b"),
                ("ORTUS_BACKUP_S3_ACCESS_KEY", "k"),
                ("ORTUS_BACKUP_S3_SECRET_KEY", "s"),
                ("ORTUS_BACKUP_S3_ROOT", "hosted/"),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        );
        let a = workspace_config(&base, &settings, &ws("wa", "alpha"));
        assert_eq!(Some("hosted/ws/wa".into()), a.var("ORTUS_BACKUP_S3_ROOT"));
        assert_eq!(None, a.var("ORTUS_BACKUP_DIR"));
    }
}
