//! Plans and their limits (hosted Ortus). An installation of its own has
//! no limits; a hosted workspace has its plan's, set by the hosted layer
//! when it opens and whenever its plan changes.
//!
//! A limit stops the next action with a plain message; it never deletes
//! or locks what exists. Downgrading keeps everything; only new actions
//! over the lower limit are refused.

/// What a workspace may use. `None`: no limit.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Limits {
    /// The plan's name, for messages and the owner console (`free`,
    /// `team`, `unlimited`); empty for an installation of its own.
    pub plan: String,
    /// People (active or invited) at most.
    pub seats: Option<i64>,
    /// Bytes stored by everyone together, at most.
    pub storage_bytes: Option<i64>,
    /// Messages sent outside the workspace per day, at most; more wait in
    /// the outbox until the next day.
    pub mail_out_per_day: Option<i64>,
    /// People in one call at most.
    pub call_people: Option<i64>,
    /// Minutes one call may last.
    pub call_minutes: Option<i64>,
    /// Whether the workspace may add domains of its own.
    pub own_domains: bool,
}

const GB: i64 = 1024 * 1024 * 1024;

/// People who hold a seat: active or invited.
pub async fn seats_used(
    store: &dyn crate::storage::AsyncStore,
) -> crate::storage::StoreResult<i64> {
    Ok(store
        .query(
            "SELECT COUNT(*) FROM core_users WHERE state IN ('active', 'invited')",
            &[],
        )
        .await?
        .first()
        .and_then(|r| r.int(0))
        .unwrap_or(0))
}

/// `Some(seats)` when every seat of `limits` is taken: no one more may be
/// invited or come in.
pub async fn seats_full(
    store: &dyn crate::storage::AsyncStore,
    limits: &Limits,
) -> crate::storage::StoreResult<Option<i64>> {
    let Some(max) = limits.seats else {
        return Ok(None);
    };
    Ok((seats_used(store).await? >= max).then_some(max))
}

/// Bytes everyone keeps, every app together.
pub async fn stored_bytes(instance: &crate::instance::Instance) -> i64 {
    let mut total = 0;
    for app in &instance.apps {
        total += app.stored_bytes(instance).await;
    }
    total
}

/// Whether `adding` more bytes fit in the workspace's storage (always,
/// without a storage limit).
pub async fn storage_fits(
    instance: &std::sync::Arc<crate::instance::Instance>,
    adding: i64,
) -> bool {
    match instance.limits().storage_bytes {
        None => true,
        Some(max) => stored_bytes(instance).await + adding <= max,
    }
}

/// The answer when the workspace's storage is used up.
pub fn storage_full_error(limits: &Limits) -> crate::api::ApiError {
    let gb = limits.storage_bytes.unwrap_or(0) / GB;
    crate::api::ApiError {
        status: 403,
        code: "storage_full",
        message: format!("This workspace has used its {gb} GB. Delete files or upgrade."),
    }
}

/// The answer when every seat is taken.
pub fn seats_full_error(max: i64) -> crate::api::ApiError {
    crate::api::ApiError {
        status: 403,
        code: "seats_full",
        message: format!(
            "This workspace has all its {max} seats taken. Remove someone, or upgrade."
        ),
    }
}
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

impl Limits {
    /// No limits: an installation of its own, or an unlimited workspace.
    pub fn none() -> Self {
        Self {
            plan: String::new(),
            own_domains: true,
            ..Self::default()
        }
    }

    /// Whether this is no limit at all.
    pub fn is_unlimited(&self) -> bool {
        self.seats.is_none()
            && self.storage_bytes.is_none()
            && self.mail_out_per_day.is_none()
            && self.call_people.is_none()
            && self.call_minutes.is_none()
    }
}

/// What a hosted workspace's directory row says of its plan.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Plan {
    /// `free` or `team`.
    pub name: String,
    /// Seats paid for (Team).
    pub seats: i64,
    /// Storage bought on top, in GB (Team).
    pub storage_addon_gb: i64,
    /// The owner console made it (or its owner) unlimited.
    pub unlimited: bool,
    /// When the workspace was made (its first week sends less mail).
    pub created_at: i64,
}

/// The limits of `plan` at `now_ms`.
pub fn limits(plan: &Plan, now_ms: i64) -> Limits {
    if plan.unlimited {
        return Limits {
            plan: "unlimited".into(),
            ..Limits::none()
        };
    }
    match plan.name.as_str() {
        "team" => {
            let seats = plan.seats.max(1);
            Limits {
                plan: "team".into(),
                seats: Some(seats),
                storage_bytes: Some(20 * GB * seats + plan.storage_addon_gb.max(0) * GB),
                mail_out_per_day: Some(500 * seats),
                call_people: Some(50),
                call_minutes: None,
                own_domains: true,
            }
        }
        _ => Limits {
            plan: "free".into(),
            seats: Some(5),
            storage_bytes: Some(5 * GB),
            // New workspaces send less while they prove they are not spam.
            mail_out_per_day: Some(if now_ms - plan.created_at < 7 * DAY_MS {
                10
            } else {
                50
            }),
            call_people: Some(4),
            call_minutes: Some(40),
            own_domains: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plans_limits() {
        let free = Plan {
            name: "free".into(),
            created_at: 0,
            ..Plan::default()
        };
        let first_week = limits(&free, DAY_MS);
        assert_eq!(Some(5), first_week.seats);
        assert_eq!(Some(5 * GB), first_week.storage_bytes);
        assert_eq!(Some(10), first_week.mail_out_per_day);
        assert_eq!(
            (Some(4), Some(40)),
            (first_week.call_people, first_week.call_minutes)
        );
        assert!(!first_week.own_domains);
        assert_eq!(Some(50), limits(&free, 8 * DAY_MS).mail_out_per_day);

        let team = Plan {
            name: "team".into(),
            seats: 12,
            storage_addon_gb: 50,
            ..Plan::default()
        };
        let t = limits(&team, 0);
        assert_eq!(Some(12), t.seats);
        assert_eq!(Some((20 * 12 + 50) * GB), t.storage_bytes);
        assert_eq!(Some(6000), t.mail_out_per_day);
        assert_eq!((Some(50), None), (t.call_people, t.call_minutes));
        assert!(t.own_domains);

        let unlimited = limits(
            &Plan {
                unlimited: true,
                ..free
            },
            0,
        );
        assert!(unlimited.is_unlimited());
        assert_eq!("unlimited", unlimited.plan);
        assert!(Limits::none().is_unlimited());
    }
}
