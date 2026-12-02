//! The migration runner: brings a database to the schema the code expects.

use super::{AsyncStore, AsyncTx, Engine, StoreError, StoreResult, Value};

/// One step in the history of an app's schema. Versions start at 1 and
/// have no gaps. A migration that has been released is never edited.
#[derive(Clone, Copy, Debug)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    /// Statements in the shared SQL subset, separated by `;`. A `;` inside
    /// a single-quoted literal does not end a statement.
    pub sql: &'static str,
}

/// The whole schema of one part of Ortus: its name in the migration
/// history and every migration it has.
#[derive(Clone, Copy, Debug)]
pub struct Schema {
    pub app: &'static str,
    pub migrations: &'static [Migration],
}

impl Schema {
    /// The newest version this program knows.
    pub fn latest(&self) -> i64 {
        self.migrations.len() as i64
    }
}

/// Brings every schema in `schemas` up to date, in order.
pub async fn install(store: &dyn AsyncStore, schemas: &[Schema], now_ms: i64) -> StoreResult<()> {
    // Opening a database that is already up to date (every start, every
    // hosted workspace opened again) is one read, not a write transaction
    // per app. Anything else takes the full path, which also says aloud
    // what changed.
    if up_to_date(store, schemas).await.unwrap_or(false) {
        return Ok(());
    }
    for schema in schemas {
        migrate(store, schema.app, schema.migrations, now_ms).await?;
    }
    Ok(())
}

/// Whether every migration of `schemas` is applied, under its name and
/// with the checksum it has now. An error (no history yet) is `Err`.
pub async fn up_to_date(store: &dyn AsyncStore, schemas: &[Schema]) -> StoreResult<bool> {
    let rows = store
        .query(
            "SELECT m.app, m.version, m.name, s.checksum FROM ortus_migrations m LEFT JOIN ortus_migration_sums s ON s.app = m.app AND s.version = m.version",
            &[],
        )
        .await?;
    // Per app: (version, name, checksum) as applied.
    type Applied<'a> = Vec<(i64, &'a str, Option<&'a str>)>;
    let mut applied: std::collections::HashMap<&str, Applied> = std::collections::HashMap::new();
    for r in &rows {
        let (Some(app), Some(version), Some(name)) = (r.text(0), r.int(1), r.text(2)) else {
            return Ok(false);
        };
        applied
            .entry(app)
            .or_default()
            .push((version, name, r.text(3)));
    }
    for schema in schemas {
        let mut done = applied.remove(schema.app).unwrap_or_default();
        done.sort_by_key(|(v, _, _)| *v);
        if done.len() != schema.migrations.len() {
            return Ok(false);
        }
        for ((version, name, sum), m) in done.iter().zip(schema.migrations) {
            if *version != m.version || *name != m.name || *sum != Some(checksum(m.sql).as_str()) {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// The SHA-256 of each applied migration's SQL.
const SUMS_TABLE: &str = "CREATE TABLE IF NOT EXISTS ortus_migration_sums (
    app TEXT NOT NULL,
    version BIGINT NOT NULL,
    checksum TEXT NOT NULL,
    PRIMARY KEY (app, version)
)";

fn checksum(sql: &str) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(sql.as_bytes()))
}

const HISTORY_TABLE: &str = "CREATE TABLE IF NOT EXISTS ortus_migrations (
    app TEXT NOT NULL,
    version BIGINT NOT NULL,
    name TEXT NOT NULL,
    applied_at BIGINT NOT NULL,
    PRIMARY KEY (app, version)
)";

/// Applies every migration of `app` that the database has not seen yet, in
/// order, and returns how many were applied. Running it again does nothing.
///
/// All of an app's pending migrations run in one transaction: after a
/// failure the database is exactly as it was. Two programs that start at
/// the same time do not migrate at once; the second waits and then finds
/// nothing to do.
pub async fn migrate(
    store: &dyn AsyncStore,
    app: &str,
    migrations: &[Migration],
    now_ms: i64,
) -> StoreResult<usize> {
    for (index, migration) in migrations.iter().enumerate() {
        if migration.version != index as i64 + 1 {
            return Err(StoreError::Migration(format!("{app}: migration {} ({}) is at position {}; versions must be 1, 2, 3, ... with no gaps", migration.version, migration.name, index + 1)));
        }
    }
    let mut tx = store.begin().await?;
    // An error returns early and drops the transaction, which rolls back.
    if store.engine() == Engine::Postgres {
        // One migrator at a time across every program on this database.
        tx.execute("SELECT pg_advisory_xact_lock(7310158203)", &[])
            .await?;
    }
    tx.execute(HISTORY_TABLE, &[]).await?;
    tx.execute(SUMS_TABLE, &[]).await?;
    let done = history(&mut *tx, app).await?;
    // What each applied migration was: a released migration must never
    // change (a new one does the change). Said loudly, not refused, so an
    // installation never stops over it.
    let sums: std::collections::HashMap<i64, String> = tx
        .query(
            "SELECT version, checksum FROM ortus_migration_sums WHERE app = $1",
            &[app.into()],
        )
        .await?
        .iter()
        .filter_map(|r| Some((r.int(0)?, r.text(1)?.to_string())))
        .collect();
    for (version, _) in &done {
        let Some(known) = migrations.get(*version as usize - 1) else {
            continue;
        };
        match sums.get(version) {
            Some(sum) if *sum != checksum(known.sql) => eprintln!(
                "ortus: migration {app} {version} ('{}') changed after it was applied; make the change in a new migration",
                known.name
            ),
            Some(_) => {}
            None => {
                tx.execute(
                    "INSERT INTO ortus_migration_sums (app, version, checksum) VALUES ($1, $2, $3)",
                    &[app.into(), (*version).into(), checksum(known.sql).into()],
                )
                .await?;
            }
        }
    }
    for (version, name) in &done {
        match migrations.get(*version as usize - 1) {
            Some(known) if known.name == name => {}
            Some(known) => return Err(StoreError::Migration(format!("{app}: migration {version} was applied as '{name}' but the code calls it '{}'", known.name))),
            None => return Err(StoreError::Migration(format!("{app}: the database is at migration {version} ('{name}'), newer than this program knows; upgrade the program"))),
        }
    }
    let mut applied = 0;
    for migration in &migrations[done.len()..] {
        for statement in statements(migration.sql) {
            // `{{sqlite}}` and `{{postgres}}` mark a statement for one engine.
            let (only, statement) = engine_only(statement);
            if only.is_some_and(|e| e != store.engine()) {
                continue;
            }
            tx.execute(statement, &[]).await?;
        }
        tx.execute(
            "INSERT INTO ortus_migration_sums (app, version, checksum) VALUES ($1, $2, $3)",
            &[
                app.into(),
                migration.version.into(),
                checksum(migration.sql).into(),
            ],
        )
        .await?;
        tx.execute(
            "INSERT INTO ortus_migrations (app, version, name, applied_at) VALUES ($1, $2, $3, $4)",
            &[
                app.into(),
                migration.version.into(),
                migration.name.into(),
                now_ms.into(),
            ],
        )
        .await?;
        applied += 1;
    }
    tx.commit().await?;
    Ok(applied)
}

/// The versions of `app` already applied, oldest first.
pub async fn applied_versions(store: &dyn AsyncStore, app: &str) -> StoreResult<Vec<i64>> {
    let mut tx = store.begin().await?;
    tx.execute(HISTORY_TABLE, &[]).await?;
    let versions = history(&mut *tx, app)
        .await?
        .into_iter()
        .map(|(version, _)| version)
        .collect();
    tx.commit().await?;
    Ok(versions)
}

async fn history(tx: &mut dyn AsyncTx, app: &str) -> StoreResult<Vec<(i64, String)>> {
    let rows = tx
        .query(
            "SELECT version, name FROM ortus_migrations WHERE app = $1 ORDER BY version",
            &[Value::from(app)],
        )
        .await?;
    let mut done = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        let version = row.int(0).unwrap_or_default();
        if version != index as i64 + 1 {
            return Err(StoreError::Migration(format!(
                "{app}: the migration history in the database has a gap before version {version}"
            )));
        }
        done.push((version, row.text(1).unwrap_or_default().to_string()));
    }
    Ok(done)
}

/// A statement's engine tag, if any, and the statement without it.
fn engine_only(statement: &str) -> (Option<Engine>, &str) {
    let t = statement.trim_start();
    if let Some(rest) = t.strip_prefix("{{sqlite}}") {
        (Some(Engine::Sqlite), rest)
    } else if let Some(rest) = t.strip_prefix("{{postgres}}") {
        (Some(Engine::Postgres), rest)
    } else {
        (None, statement)
    }
}

/// Splits migration SQL into statements at each `;` outside a literal.
fn statements(sql: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut in_literal = false;
    for (index, c) in sql.char_indices() {
        match c {
            '\'' => in_literal = !in_literal,
            ';' if !in_literal => {
                out.push(&sql[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    out.push(&sql[start..]);
    out.into_iter()
        .map(str::trim)
        .filter(|statement| !statement.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::statements;

    #[test]
    fn statements_split_outside_literals_only() {
        assert_eq!(
            vec!["CREATE TABLE a (x TEXT)", "INSERT INTO a VALUES ('b; c')"],
            statements("CREATE TABLE a (x TEXT);\n INSERT INTO a VALUES ('b; c') ; ")
        );
        assert!(statements("  ;; ").is_empty());
    }
}
