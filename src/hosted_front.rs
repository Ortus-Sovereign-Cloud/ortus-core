//! The front of hosted Ortus, at `app.<domain>`: signing up for a new
//! workspace. It is closed unless the operator opens it
//! (`ORTUS_HOSTED_SIGNUP=open`).
//!
//! 1. The page asks for a proof-of-work challenge (`POST /api/v1/hosted/challenge`)
//!    and finds a nonce for it in the browser: a few seconds of work for
//!    a person, costly for a bot by the thousand. Each challenge works
//!    once and for ten minutes.
//! 2. `POST /api/v1/hosted/signup` with the solved challenge, the person's
//!    own address, their name, the workspace name and their mailbox there.
//!    A code goes to their own address (the message also says to look in
//!    the spam folder); nothing is made yet. Limits per address, per
//!    network (/24 and /64, and /16 and /48), per mail address, and a cap
//!    of workspaces made per day.
//! 3. `POST /api/v1/hosted/signup/verify` with the code makes the workspace,
//!    its owner (whose account address is their mailbox in it) and its
//!    mail domain, and answers a one-time link that signs them in there. A
//!    name taken meanwhile is answered as such, and the same code may be
//!    sent again with another name.

use std::sync::Arc;

use rust_web_server::prelude::*;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::api::{ok, ApiError};
use crate::auth::accounts::{self, NewUser, Role, State};
use crate::hosted::{Directory, Workspaces};
use crate::program::now_ms;
use crate::storage::{AsyncStore, Migration};

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
const CHALLENGE_MS: i64 = 10 * MINUTE;
const CODE_MS: i64 = 15 * MINUTE;
const CODE_TRIES: i64 = 5;
/// `tries` of a sign-up whose workspace is being made.
const CLAIMED: i64 = 1_000;

/// What the front keeps in the directory's database.
pub(crate) const SIGNUP: Migration = Migration {
    version: 2,
    name: "signup: challenges, pending sign-ups, attempts, owners' own addresses",
    sql: "CREATE TABLE hosted_challenges (
        id TEXT PRIMARY KEY,
        salt TEXT NOT NULL,
        bits BIGINT NOT NULL,
        expires_at BIGINT NOT NULL,
        used_at BIGINT
    );
    CREATE TABLE hosted_signups (
        ticket_hash TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        workspace TEXT NOT NULL,
        mailbox TEXT NOT NULL,
        language TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        tries BIGINT NOT NULL,
        expires_at BIGINT NOT NULL
    );
    CREATE TABLE hosted_attempts (
        key TEXT NOT NULL,
        at BIGINT NOT NULL
    );
    CREATE INDEX hosted_attempts_key ON hosted_attempts (key, at);
    ALTER TABLE hosted_workspaces ADD COLUMN contact TEXT",
};

fn sha(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn error(status: u16, code: &'static str, message: &str) -> ApiError {
    ApiError {
        status,
        code,
        message: message.into(),
    }
}

/// The front's settings, read from the program's.
struct Rules {
    open: bool,
    bits: i64,
    per_day: i64,
}

fn rules(workspaces: &Workspaces) -> Rules {
    let base = workspaces.base();
    Rules {
        open: base
            .var("ORTUS_HOSTED_SIGNUP")
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("open")),
        bits: base
            .var("ORTUS_HOSTED_POW_BITS")
            .and_then(|v| v.parse().ok())
            .filter(|b| (0..=28).contains(b))
            .unwrap_or(18),
        per_day: base
            .var("ORTUS_HOSTED_SIGNUPS_PER_DAY")
            .and_then(|v| v.parse().ok())
            .unwrap_or(100),
    }
}

/// Whether `sha256(salt:nonce)` starts with `bits` zero bits.
pub fn solves(salt: &str, nonce: &str, bits: i64) -> bool {
    let digest = Sha256::digest(format!("{salt}:{nonce}").as_bytes());
    let mut left = bits;
    for byte in digest {
        if left <= 0 {
            return true;
        }
        let need = left.min(8) as u32;
        if byte.leading_zeros() < need {
            return false;
        }
        left -= 8;
    }
    left <= 0
}

/// The network an address belongs to for limits: IPv4 /24, IPv6 /64.
fn network(ip: &str) -> String {
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) => {
            let o = v4.octets();
            format!("{}.{}.{}.0/24", o[0], o[1], o[2])
        }
        _ => crate::auth::limits::network(ip),
    }
}

/// Workspaces made by sign-up (the day's cap).
const MADE: &str = "made";

/// The wider network for limits: IPv6 /48 (one site's whole range), IPv4 /16.
fn wide_network(ip: &str) -> String {
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) => {
            let o = v4.octets();
            format!("{}.{}.0.0/16", o[0], o[1])
        }
        Ok(std::net::IpAddr::V6(v6)) if v6.to_ipv4_mapped().is_none() => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}::/48", s[0], s[1], s[2])
        }
        Ok(std::net::IpAddr::V6(v6)) => v6
            .to_ipv4_mapped()
            .map_or(ip.to_string(), |v4| wide_network(&v4.to_string())),
        Err(_) => ip.to_string(),
    }
}

/// Takes one attempt under each key, then refuses when any is past its
/// limit in its window. Recorded first and counted after, so parallel
/// requests cannot all pass the check together.
async fn take(
    store: &dyn AsyncStore,
    keys: &[(String, i64, i64)],
    now: i64,
) -> Result<(), ApiError> {
    store
        .execute(
            "DELETE FROM hosted_attempts WHERE at < $1",
            &[(now - 2 * DAY).into()],
        )
        .await?;
    for (key, _, _) in keys {
        store
            .execute(
                "INSERT INTO hosted_attempts (key, at) VALUES ($1, $2)",
                &[key.as_str().into(), now.into()],
            )
            .await?;
    }
    for (key, window, max) in keys {
        if attempts(store, key, now - window).await? > *max {
            return Err(error(
                429,
                "too_many_signups",
                "Too many sign-ups from here or for this address. Try again tomorrow.",
            ));
        }
    }
    Ok(())
}

/// How many attempts under `key` since `since`.
async fn attempts(store: &dyn AsyncStore, key: &str, since: i64) -> Result<i64, ApiError> {
    Ok(store
        .query(
            "SELECT COUNT(*) FROM hosted_attempts WHERE key = $1 AND at > $2",
            &[key.into(), since.into()],
        )
        .await?
        .first()
        .and_then(|r| r.int(0))
        .unwrap_or(0))
}

fn valid_mailbox(local: &str) -> bool {
    (1..=40).contains(&local.len())
        && local
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
}

fn valid_email(email: &str) -> bool {
    let Some((local, domain)) = email.rsplit_once('@') else {
        return false;
    };
    !local.is_empty()
        && email.len() <= 254
        && domain.contains('.')
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Answers a request to the front.
pub async fn answer(
    workspaces: &Arc<Workspaces>,
    request: &Request,
    connection: &ConnectionInfo,
) -> Response {
    let path = request
        .request_uri
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .to_string();
    let method = request.method.to_ascii_uppercase();
    // The page and its files, for the sign-up screen.
    if method == "GET" && !path.starts_with("/api/") {
        return crate::web::front(&request.request_uri);
    }
    // Stripe's events: signed, not from our client.
    if method == "POST" && path == crate::hosted_billing::WEBHOOK_PATH {
        return crate::hosted_billing::webhook(workspaces, request).await;
    }
    let result = match (method.as_str(), path.as_str()) {
        ("GET", "/api/v1/hosted") => about(workspaces),
        ("GET", p) if p.starts_with("/api/v1/hosted/names/") => {
            name(workspaces, &p["/api/v1/hosted/names/".len()..]).await
        }
        ("POST", _) if !from_client(request) => Err(error(
            403,
            "not_from_client",
            "Changes must come from the Ortus client (X-Requested-With: ortus).",
        )),
        ("POST", "/api/v1/hosted/challenge") => challenge(workspaces, request, connection).await,
        ("POST", "/api/v1/hosted/signup") => sign_up(workspaces, request, connection).await,
        ("POST", "/api/v1/hosted/signup/verify") => verify(workspaces, request).await,
        ("POST", "/api/v1/hosted/find") => find(workspaces, request, connection).await,
        _ => Err(ApiError::not_found("There is nothing here.")),
    };
    match result {
        Ok(response) => response,
        Err(e) => e.response(request),
    }
}

fn from_client(request: &Request) -> bool {
    request
        .headers
        .iter()
        .any(|h| h.name.eq_ignore_ascii_case("x-requested-with") && h.value == "ortus")
}

fn about(workspaces: &Workspaces) -> Result<Response, ApiError> {
    let rules = rules(workspaces);
    Ok(ok(&json!({
        "signup_open": rules.open,
        "domain": workspaces.settings().domain,
        "pow_bits": rules.bits,
    })))
}

/// Whether sign-up may make a workspace of this name: a valid name that is
/// not the operators' console workspace (which only `hosted-create` makes,
/// even before it exists or after its name is released).
fn can_sign_up(workspaces: &Workspaces, name: &str) -> bool {
    Directory::name_is_valid(name)
        && crate::hosted_console::console_name(workspaces).as_deref() != Some(name)
}

/// Whether a workspace name can be had.
async fn name(workspaces: &Workspaces, name: &str) -> Result<Response, ApiError> {
    let name = name.trim().to_ascii_lowercase();
    let valid = can_sign_up(workspaces, &name);
    let taken = valid
        && workspaces
            .directory()
            .by_name(&name)
            .await
            .map_err(|_| ApiError::internal())?
            .is_some();
    Ok(ok(&json!({ "valid": valid, "available": valid && !taken })))
}

fn closed() -> ApiError {
    error(403, "signup_closed", "Signing up is not open yet.")
}

/// A proof-of-work challenge, once and for ten minutes.
async fn challenge(
    workspaces: &Workspaces,
    request: &Request,
    connection: &ConnectionInfo,
) -> Result<Response, ApiError> {
    let rules = rules(workspaces);
    if !rules.open {
        return Err(closed());
    }
    let store = workspaces.directory().store();
    let (id, salt, now) = (
        crate::auth::random_hex(12),
        crate::auth::random_hex(16),
        now_ms(),
    );
    // Each puzzle is a row: not without end from one place.
    let client =
        crate::auth::client_address(request, connection, &workspaces.base().trusted_proxies);
    take(
        store,
        &[(format!("puzzle:{}", network(&client)), HOUR, 60)],
        now,
    )
    .await?;
    store
        .execute(
            "DELETE FROM hosted_challenges WHERE expires_at < $1",
            &[now.into()],
        )
        .await?;
    store
        .execute(
            "INSERT INTO hosted_challenges (id, salt, bits, expires_at) VALUES ($1, $2, $3, $4)",
            &[
                id.as_str().into(),
                salt.as_str().into(),
                rules.bits.into(),
                (now + CHALLENGE_MS).into(),
            ],
        )
        .await?;
    Ok(ok(&json!({
        "id": id,
        "salt": salt,
        "bits": rules.bits,
        "expires_at": now + CHALLENGE_MS,
    })))
}

#[derive(Deserialize)]
struct SignUp {
    challenge: String,
    nonce: String,
    email: String,
    name: String,
    workspace: String,
    mailbox: String,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    accept_terms: bool,
}

async fn sign_up(
    workspaces: &Workspaces,
    request: &Request,
    connection: &ConnectionInfo,
) -> Result<Response, ApiError> {
    let rules = rules(workspaces);
    if !rules.open {
        return Err(closed());
    }
    let input: SignUp = crate::api::body(request)?;
    let store = workspaces.directory().store();
    let now = now_ms();

    // The challenge first: solved, unused, in time; used up either way.
    let used = store
        .execute(
            "UPDATE hosted_challenges SET used_at = $2 WHERE id = $1 AND used_at IS NULL AND expires_at >= $2",
            &[input.challenge.as_str().into(), now.into()],
        )
        .await?;
    let solved = used == 1 && {
        let rows = store
            .query(
                "SELECT salt, bits FROM hosted_challenges WHERE id = $1",
                &[input.challenge.as_str().into()],
            )
            .await?;
        rows.first().is_some_and(|r| {
            solves(
                r.text(0).unwrap_or_default(),
                &input.nonce,
                r.int(1).unwrap_or(64),
            )
        })
    };
    if !solved {
        return Err(error(
            400,
            "challenge_failed",
            "The check that you are a person did not pass. Try again.",
        ));
    }

    let email = input.email.trim().to_ascii_lowercase();
    let workspace = input.workspace.trim().to_ascii_lowercase();
    let mailbox = input.mailbox.trim().to_ascii_lowercase();
    let person = input.name.trim().to_string();
    if !input.accept_terms {
        return Err(error(
            400,
            "terms_not_accepted",
            "Accept the terms to sign up.",
        ));
    }
    if !valid_email(&email) {
        return Err(error(400, "bad_email", "That is not an email address."));
    }
    if person.is_empty() || person.chars().count() > 100 {
        return Err(error(
            400,
            "bad_name",
            "Give your name (up to 100 letters).",
        ));
    }
    if !can_sign_up(workspaces, &workspace) {
        return Err(error(
            400,
            "bad_workspace_name",
            "A workspace name has 3 to 30 small letters, digits and hyphens.",
        ));
    }
    if !valid_mailbox(&mailbox) {
        return Err(error(
            400,
            "bad_mailbox",
            "A mailbox name has small letters, digits, dots, hyphens and underscores.",
        ));
    }
    if workspaces
        .directory()
        .by_name(&workspace)
        .await
        .map_err(|_| ApiError::internal())?
        .is_some()
    {
        return Err(error(409, "name_taken", "That workspace name is taken."));
    }

    // Limits: per address, per network, per mail address, per day.
    let client =
        crate::auth::client_address(request, connection, &workspaces.base().trusted_proxies);
    // The day's cap counts workspaces made (verified), so strangers'
    // unfinished sign-ups cannot close sign-up for everyone.
    if attempts(store, MADE, now - DAY).await? >= rules.per_day {
        return Err(error(
            429,
            "too_many_signups",
            "Too many sign-ups from here or for this address. Try again tomorrow.",
        ));
    }
    take(
        store,
        &[
            (format!("ip:{client}"), HOUR, 5),
            (format!("net:{}", network(&client)), DAY, 20),
            (format!("wide:{}", wide_network(&client)), DAY, 40),
            (format!("email:{email}"), DAY, 3),
        ],
        now,
    )
    .await?;

    let Some(outgoing) = workspaces.base().outgoing_mail.clone() else {
        return Err(error(
            503,
            "signup_mail_off",
            "Sign-up mail is not set up on this installation.",
        ));
    };
    let ticket = crate::auth::random_hex(24);
    let code = six_digits();
    let language = crate::auth::mail_text::language(input.language.as_deref()).to_string();
    store
        .execute(
            "DELETE FROM hosted_signups WHERE expires_at < $1",
            &[now.into()],
        )
        .await?;
    store
        .execute(
            "INSERT INTO hosted_signups (ticket_hash, email, name, workspace, mailbox, language, code_hash, tries, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8)",
            &[
                sha(&ticket).into(),
                email.as_str().into(),
                person.as_str().into(),
                workspace.as_str().into(),
                mailbox.as_str().into(),
                language.as_str().into(),
                sha(&format!("{ticket}:{code}")).into(),
                (now + CODE_MS).into(),
            ],
        )
        .await?;
    let site = format!(
        "{}://app.{}",
        workspaces.settings().scheme,
        workspaces.settings().domain
    );
    let (subject, text) = crate::auth::mail_text::signup_code(&language, &code, &site);
    let text = format!("{text}\n\n{}", crate::auth::mail_text::spam_note(&language));
    let message = crate::mail_out::Outgoing {
        to: email.clone(),
        subject,
        text,
    };
    if let Err(e) = crate::mail_out::send(&outgoing, &message).await {
        eprintln!("ortus: hosted: sign-up code to {email}: {e}");
        return Err(error(
            503,
            "signup_mail_failed",
            "The code could not be sent. Try again in a while.",
        ));
    }
    Ok(ok(
        &json!({ "ticket": ticket, "expires_at": now + CODE_MS }),
    ))
}

#[derive(Deserialize)]
struct Find {
    email: String,
    #[serde(default)]
    language: Option<String>,
}

/// "Find your workspace": a mail to the address listing the workspaces it
/// made. The answer is the same whether there are any, so it tells no one
/// else which addresses have workspaces.
async fn find(
    workspaces: &Workspaces,
    request: &Request,
    connection: &ConnectionInfo,
) -> Result<Response, ApiError> {
    let input: Find = crate::api::body(request)?;
    let email = input.email.trim().to_ascii_lowercase();
    if !(3..=254).contains(&email.len())
        || !email.contains('@')
        || email.contains(char::is_whitespace)
    {
        return Err(error(400, "bad_email", "Give an email address."));
    }
    let store = workspaces.directory().store();
    let now = now_ms();
    let client =
        crate::auth::client_address(request, connection, &workspaces.base().trusted_proxies);
    take(
        store,
        &[
            (format!("find-ip:{}", network(&client)), HOUR, 10),
            (format!("find-email:{email}"), DAY, 3),
        ],
        now,
    )
    .await?;
    let Some(outgoing) = workspaces.base().outgoing_mail.clone() else {
        return Err(error(
            503,
            "signup_mail_off",
            "Sign-up mail is not set up on this installation.",
        ));
    };
    let settings = workspaces.settings();
    let urls: Vec<String> = workspaces
        .directory()
        .made_by(&email)
        .await
        .map_err(|_| ApiError::internal())?
        .into_iter()
        .map(|name| format!("{}://{name}.{}", settings.scheme, settings.domain))
        .collect();
    let language = crate::auth::mail_text::language(input.language.as_deref());
    let site = format!("{}://app.{}", settings.scheme, settings.domain);
    let (subject, text) = crate::auth::mail_text::your_workspaces(language, &urls, &site);
    let message = crate::mail_out::Outgoing {
        to: email.clone(),
        subject,
        text: format!("{text}\n\n{}", crate::auth::mail_text::spam_note(language)),
    };
    if let Err(e) = crate::mail_out::send(&outgoing, &message).await {
        eprintln!("ortus: hosted: finding workspaces for {email}: {e}");
    }
    Ok(ok(&json!({ "sent": true })))
}

fn six_digits() -> String {
    let mut bytes = [0u8; 4];
    getrandom::fill(&mut bytes).expect("the operating system's random numbers");
    format!("{:06}", u32::from_be_bytes(bytes) % 1_000_000)
}

#[derive(Deserialize)]
struct Verify {
    ticket: String,
    code: String,
    /// Another name, when the one asked for was taken meanwhile.
    #[serde(default)]
    workspace: Option<String>,
}

async fn verify(workspaces: &Arc<Workspaces>, request: &Request) -> Result<Response, ApiError> {
    if !rules(workspaces).open {
        return Err(closed());
    }
    let input: Verify = crate::api::body(request)?;
    let store = workspaces.directory().store();
    let now = now_ms();
    let hash = sha(input.ticket.trim());
    let rows = store
        .query(
            "SELECT email, name, workspace, mailbox, language, code_hash, tries FROM hosted_signups WHERE ticket_hash = $1 AND expires_at >= $2",
            &[hash.as_str().into(), now.into()],
        )
        .await?;
    let gone = || {
        error(
            410,
            "signup_expired",
            "This sign-up has expired. Start again.",
        )
    };
    let row = rows.first().ok_or_else(gone)?;
    let text = |i: usize| row.text(i).unwrap_or_default().to_string();
    let (email, person, asked, mailbox) = (text(0), text(1), text(2), text(3));
    // A try is taken in one conditional statement before the code is
    // compared, so parallel guesses cannot pass the limit together.
    let took = store
        .execute(
            "UPDATE hosted_signups SET tries = tries + 1 WHERE ticket_hash = $1 AND expires_at >= $2 AND tries < $3",
            &[hash.as_str().into(), now.into(), CODE_TRIES.into()],
        )
        .await?;
    if took != 1 {
        return Err(gone());
    }
    if sha(&format!("{}:{}", input.ticket.trim(), input.code.trim())) != text(5) {
        return Err(error(400, "wrong_code", "That code is not right."));
    }
    let workspace = input
        .workspace
        .map(|w| w.trim().to_ascii_lowercase())
        .unwrap_or(asked);
    if !can_sign_up(workspaces, &workspace) {
        return Err(error(
            400,
            "bad_workspace_name",
            "A workspace name has 3 to 30 small letters, digits and hyphens.",
        ));
    }
    if attempts(store, MADE, now - DAY).await? >= rules(workspaces).per_day {
        return Err(error(
            429,
            "too_many_signups",
            "Too many sign-ups from here or for this address. Try again tomorrow.",
        ));
    }
    // Claim the sign-up before making anything: one ticket makes one
    // workspace, however many requests carry it at once.
    let claimed = store
        .execute(
            "UPDATE hosted_signups SET tries = $2 WHERE ticket_hash = $1 AND tries <= $3",
            &[hash.as_str().into(), CLAIMED.into(), CODE_TRIES.into()],
        )
        .await?;
    if claimed != 1 {
        return Err(gone());
    }
    let tries = row.int(6).unwrap_or(CODE_TRIES - 1) + 1;
    let unclaim = || async {
        let _ = store
            .execute(
                "UPDATE hosted_signups SET tries = $2 WHERE ticket_hash = $1",
                &[hash.as_str().into(), tries.into()],
            )
            .await;
    };
    let (ws, instance) = match workspaces.create(&workspace, now).await {
        Ok(made) => made,
        Err(e) if e.contains("is taken") => {
            // The code stays good: the page asks for another name.
            unclaim().await;
            return Err(error(
                409,
                "name_taken",
                "That workspace name was taken meanwhile. Choose another.",
            ));
        }
        Err(e) => {
            eprintln!("ortus: hosted: making workspace {workspace}: {e}");
            unclaim().await;
            return Err(ApiError::internal());
        }
    };
    store
        .execute(
            "DELETE FROM hosted_signups WHERE ticket_hash = $1",
            &[hash.as_str().into()],
        )
        .await?;
    store
        .execute(
            "INSERT INTO hosted_attempts (key, at) VALUES ($1, $2)",
            &[MADE.into(), now.into()],
        )
        .await?;
    let domain = format!("{}.{}", ws.name, workspaces.settings().domain);
    // Mail domains carry no port.
    let mail_domain = domain.split(':').next().unwrap_or_default().to_string();
    let address = format!("{mailbox}@{mail_domain}");
    let owner = accounts::create(
        instance.store.as_ref(),
        &NewUser {
            email: &address,
            name: &person,
            role: Role::Owner,
            state: State::Active,
            expires_at: None,
        },
        now,
    )
    .await
    .map_err(|e| {
        eprintln!("ortus: hosted: the owner of {}: {e}", ws.name);
        ApiError::internal()
    })?;
    workspaces
        .directory()
        .set_contact(&ws.id, &email)
        .await
        .map_err(|_| ApiError::internal())?;
    for app in &instance.apps {
        if let Err(e) = app.workspace_created(&instance, &mail_domain).await {
            eprintln!(
                "ortus: hosted: {}: {} when made: {e}",
                ws.name,
                app.info().id
            );
        }
    }
    let (url, _) = crate::auth::web_ticket::issue(&instance, &owner.id, "/").await?;
    Ok(ok(&json!({
        "workspace": ws.name,
        "address": address,
        "url": url,
    })))
}
