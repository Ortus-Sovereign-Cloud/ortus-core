//! Starting and running an Ortus program from its configuration.

/// The largest request body the web port takes (72 MiB: a JMAP upload of
/// 50 MB, a document's checkpoint).
pub const MAX_BODY: u64 = 72 * 1024 * 1024;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rust_web_server::prelude::*;

use crate::app::App;
use crate::config::{Config, Role};
use crate::instance::Instance;
use crate::jobs::Worker;

/// The time now, in Unix milliseconds.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as i64)
}

/// Runs the program described by `config`, with `apps`, until it is told
/// to stop.
///
/// Every program opens the database and brings every schema up to date. A
/// program then does only what its roles say: the web role serves HTTP,
/// the worker role runs background jobs, and each app runs its tasks for
/// the roles it has (mail listens for SMTP in the mail role). A program
/// without the web role opens no HTTP listener.
pub async fn run(config: Config, apps: Vec<Arc<dyn App>>) -> Result<(), String> {
    // Listen for the stop signal before anything else, so a stop that
    // comes while the program is still starting is not lost.
    let stop = stop_signal()?;
    run_until(config, apps, async move {
        if let Err(e) = stop.await {
            eprintln!("ortus: {e}");
        }
    })
    .await
}

/// As [`run`], stopping when `stop` resolves instead of on a signal (for
/// tests and embedding).
pub async fn run_until(
    config: Config,
    apps: Vec<Arc<dyn App>>,
    stop: impl std::future::Future<Output = ()> + Send,
) -> Result<(), String> {
    let roles: Vec<&str> = config.roles.iter().map(|role| role.name()).collect();
    println!("ortus: roles: {}", roles.join(", "));
    let ids: Vec<&str> = apps.iter().map(|app| app.info().id).collect();
    println!(
        "ortus: apps: {}",
        if ids.is_empty() {
            "none".to_string()
        } else {
            ids.join(", ")
        }
    );

    let instance = Instance::open(config, apps, now_ms()).await?;
    let config = &instance.config;
    if config.has(Role::Web) {
        match crate::auth::setup::prepare(
            &instance,
            config
                .setup_token
                .as_ref()
                .map(crate::config::Secret::as_str),
            false,
            now_ms(),
        )
        .await
        {
            Ok(Some(link)) => {
                println!("ortus: setup: no account yet; create the first owner at {link}")
            }
            Ok(None) => {
                if crate::auth::setup::needed(instance.store.as_ref())
                    .await
                    .unwrap_or(false)
                {
                    println!("ortus: setup: no account yet; the setup link was printed before (run `ortus setup-link` for a new one)");
                }
            }
            Err(e) => eprintln!("ortus: setup: {e}"),
        }
    }

    let stopping = Arc::new(AtomicBool::new(false));
    let worker = config.has(Role::Worker).then(|| {
        println!("ortus: worker: taking background jobs");
        tokio::spawn(run_worker(Arc::clone(&instance), Arc::clone(&stopping)))
    });

    // Each app's tasks for the roles this program has, if the app is on.
    let (stop_tasks, task_stop) = tokio::sync::watch::channel(false);
    let mut tasks = Vec::new();
    for app in &instance.apps {
        let id = app.info().id;
        let on = instance
            .switches
            .is_on(id)
            .await
            .map_err(|e| e.to_string())?;
        for task in app.role_tasks() {
            if !config.has(task.role) {
                continue;
            }
            if !on {
                println!("ortus: {id}: off; not starting {}", task.name);
                continue;
            }
            println!("ortus: {id}: {} ({})", task.name, task.role.name());
            let (run, name) = (task.run, task.name);
            let future = run(Arc::clone(&instance), task_stop.clone());
            tasks.push(tokio::spawn(async move {
                if let Err(e) = future.await {
                    eprintln!("ortus: {id}: {name} stopped: {e}");
                }
            }));
        }
    }

    for listener in config.listeners() {
        println!(
            "ortus: {}: {}://{}:{}",
            listener.role.name(),
            listener.protocol,
            listener.ip,
            listener.port
        );
    }
    if config.has(Role::Web) {
        // rws reads its address from its own settings; ours take
        // precedence so one configuration describes the whole program.
        std::env::set_var("RWS_CONFIG_IP", &config.web_ip);
        std::env::set_var("RWS_CONFIG_PORT", config.web_port.to_string());
        // No body larger than the largest any route takes (a Drive upload
        // part is 16 MB): refused before it is read, so nobody fills the
        // memory with one request before sign-in is checked.
        if std::env::var_os("RWS_CONFIG_MAX_BODY_SIZE_IN_BYTES").is_none() {
            std::env::set_var("RWS_CONFIG_MAX_BODY_SIZE_IN_BYTES", MAX_BODY.to_string());
        }
        let (listener, pool) = Server::setup()?;
        // The listener is bound: tell systemd (Type=notify) we are up.
        #[cfg(unix)]
        rust_web_server::systemd::ready("serving");
        // On SIGTERM rws stops on its own and drains; `stop` is for the
        // other ways of stopping.
        tokio::select! {
            () = Server::run_tls(listener, pool, crate::app(Arc::clone(&instance))) => {}
            () = stop => {}
        }
    } else {
        println!("ortus: no web role: not listening for HTTP");
        #[cfg(unix)]
        rust_web_server::systemd::ready("running");
        stop.await;
    }
    println!("ortus: stopping");

    stopping.store(true, Ordering::SeqCst);
    let _ = stop_tasks.send(true);
    for task in tasks {
        let _ = task.await;
    }
    if let Some(worker) = worker {
        let _ = worker.await;
    }
    Ok(())
}

/// How long a workspace stays open with no request.
const IDLE_MS: i64 = 15 * 60_000;

/// Runs hosted Ortus: one web listener for every workspace under
/// `settings.domain`, each workspace opened on its first request and
/// closed when idle. The worker role runs the jobs of open workspaces and
/// wakes closed ones whose work is due. Apps' listeners are their hosted
/// tasks: one shared listener each (mail's SMTP), which finds a
/// connection's workspace from its recipients or its sign-in.
pub async fn run_hosted(
    config: Config,
    settings: crate::hosted::Settings,
    apps: Vec<Arc<dyn App>>,
) -> Result<(), String> {
    let stop = stop_signal()?;
    println!(
        "ortus: hosted: workspaces at <name>.{} under {}",
        settings.domain,
        settings.root.display()
    );
    let (web_ip, web_port) = (config.web_ip.clone(), config.web_port);
    let worker_role = config.has(Role::Worker);
    let roles = config.roles.clone();
    let hosted_tasks: Vec<crate::app::HostedTask> =
        apps.iter().flat_map(|app| app.hosted_tasks()).collect();
    let max_open = config
        .var("ORTUS_HOSTED_MAX_OPEN")
        .map(|v| {
            v.parse::<usize>()
                .map_err(|_| "ORTUS_HOSTED_MAX_OPEN is a number".to_string())
        })
        .transpose()?;
    let workspaces = crate::hosted::Workspaces::new(config, settings, apps).await?;
    if let Some(n) = max_open {
        workspaces.set_max_open(n);
    }
    let stopping = Arc::new(AtomicBool::new(false));

    // The apps' shared listeners (mail), for every workspace at once.
    let (stop_tasks, task_stop) = tokio::sync::watch::channel(false);
    let mut tasks = Vec::new();
    for task in hosted_tasks {
        if !roles.contains(&task.role) {
            continue;
        }
        println!("ortus: hosted: {} ({})", task.name, task.role.name());
        let finder: Arc<dyn crate::app::Finder> = Arc::clone(&workspaces) as _;
        let (run, name) = (task.run, task.name);
        let future = run(finder, task_stop.clone());
        tasks.push(tokio::spawn(async move {
            if let Err(e) = future.await {
                eprintln!("ortus: hosted: {name} stopped: {e}");
            }
        }));
    }

    let closer = {
        let (workspaces, stopping) = (Arc::clone(&workspaces), Arc::clone(&stopping));
        tokio::spawn(async move {
            while !stopping.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let now = now_ms();
                let closed = workspaces.close_idle(now - IDLE_MS);
                let closed = workspaces.plan_wakes(closed, now).await;
                if closed > 0 {
                    println!("ortus: hosted: closed {closed} idle workspaces");
                }
                if worker_role {
                    match workspaces.wake_due(now, IDLE_MS, 50).await {
                        Ok(0) => {}
                        Ok(n) => println!("ortus: hosted: woke {n} workspaces with work due"),
                        Err(e) => eprintln!("ortus: hosted: waking: {e}"),
                    }
                }
            }
        })
    };
    let worker = worker_role.then(|| {
        println!("ortus: worker: taking background jobs of open workspaces");
        let (workspaces, stopping) = (Arc::clone(&workspaces), Arc::clone(&stopping));
        tokio::spawn(async move {
            let host = std::env::var("HOSTNAME").unwrap_or_else(|_| "host".into());
            let name = format!("worker-{host}-{}-{}", std::process::id(), now_ms());
            let mut workers = std::collections::HashMap::new();
            while !stopping.load(Ordering::SeqCst) {
                if !workspaces.run_due_jobs(&mut workers, &name, now_ms()).await {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            }
        })
    });

    std::env::set_var("RWS_CONFIG_IP", &web_ip);
    std::env::set_var("RWS_CONFIG_PORT", web_port.to_string());
    if std::env::var_os("RWS_CONFIG_MAX_BODY_SIZE_IN_BYTES").is_none() {
        std::env::set_var("RWS_CONFIG_MAX_BODY_SIZE_IN_BYTES", MAX_BODY.to_string());
    }
    println!("ortus: web: http://{web_ip}:{web_port}");
    let (listener, pool) = Server::setup()?;
    #[cfg(unix)]
    rust_web_server::systemd::ready("serving");
    tokio::select! {
        () = Server::run_tls(listener, pool, crate::hosted::HostedApp::new(Arc::clone(&workspaces))) => {}
        r = stop => if let Err(e) = r { eprintln!("ortus: {e}"); },
    }
    println!("ortus: stopping");
    stopping.store(true, Ordering::SeqCst);
    let _ = stop_tasks.send(true);
    for task in tasks {
        let _ = task.await;
    }
    closer.abort();
    if let Some(worker) = worker {
        let _ = worker.await;
    }
    Ok(())
}

/// The hosted settings from the environment: `ORTUS_HOSTED_DOMAIN`
/// (required) and `ORTUS_HOSTED_SCHEME` (`https` unless set), with the
/// workspaces under the data directory.
pub fn hosted_settings(config: &Config) -> Result<crate::hosted::Settings, String> {
    let domain = config
        .var("ORTUS_HOSTED_DOMAIN")
        .ok_or("ORTUS_HOSTED_DOMAIN is not set (the domain workspaces are named under)")?
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let scheme = config
        .var("ORTUS_HOSTED_SCHEME")
        .unwrap_or_else(|| "https".into());
    if scheme != "https" && scheme != "http" {
        return Err("ORTUS_HOSTED_SCHEME is https or http".into());
    }
    Ok(crate::hosted::Settings {
        root: config.data_dir.clone(),
        domain,
        scheme,
    })
}

/// Resolves on Ctrl-C or SIGTERM (how systemd and Kubernetes stop a
/// program). The handlers are in place when this returns.
fn stop_signal() -> Result<impl std::future::Future<Output = Result<(), String>>, String> {
    #[cfg(unix)]
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|e| e.to_string())?;
    let interrupt = tokio::signal::ctrl_c();
    Ok(async move {
        #[cfg(unix)]
        tokio::select! {
            result = interrupt => result.map_err(|e| e.to_string()),
            _ = term.recv() => Ok(()),
        }
        #[cfg(not(unix))]
        interrupt.await.map_err(|e| e.to_string())
    })
}

/// The worker of an installation: every app's kinds of job, run only
/// while their app is on.
pub struct AppWorker {
    instance: Arc<Instance>,
    worker: Worker,
    owners: Vec<(String, &'static str)>,
    periodic: Vec<(&'static str, i64)>,
    scheduled: std::sync::Mutex<i64>,
}

impl AppWorker {
    pub fn new(instance: Arc<Instance>, name: &str) -> Self {
        let mut worker = Worker::new(name);
        let mut owners = Vec::new();
        for job in crate::core_jobs(&instance) {
            owners.push((job.kind.clone(), "core"));
            worker = worker.handle(&job.kind, job.handler);
        }
        for job in crate::core_outside_jobs(&instance) {
            owners.push((job.kind.clone(), "core"));
            worker = worker.handle_outside(&job.kind, job.handler);
        }
        for app in &instance.apps {
            let id = app.info().id;
            for job in app.jobs(&instance) {
                if !job.kind.starts_with(&format!("{id}.")) {
                    eprintln!(
                        "ortus: {id}: job kind {} does not start with '{id}.'; not run",
                        job.kind
                    );
                    continue;
                }
                owners.push((job.kind.clone(), id));
                worker = worker.handle(&job.kind, job.handler);
            }
            for job in app.outside_jobs(&instance) {
                if !job.kind.starts_with(&format!("{id}.")) {
                    eprintln!(
                        "ortus: {id}: job kind {} does not start with '{id}.'; not run",
                        job.kind
                    );
                    continue;
                }
                owners.push((job.kind.clone(), id));
                worker = worker.handle_outside(&job.kind, job.handler);
            }
        }
        let mut periodic = crate::PERIODIC.to_vec();
        for app in &instance.apps {
            // Only kinds the app also handles; one kind once.
            for (kind, every) in app.periodic() {
                if owners.iter().any(|(k, _)| k == kind)
                    && !periodic.iter().any(|(k, _)| *k == kind)
                    && every >= 60_000
                {
                    periodic.push((kind, every));
                }
            }
        }
        Self {
            instance,
            worker,
            owners,
            periodic,
            scheduled: std::sync::Mutex::new(i64::MIN),
        }
    }

    /// Adds the periodic jobs that are due, at most once a minute. Their
    /// ids carry the period they are for, so every worker adds the same
    /// job and it runs once.
    async fn schedule(&self, now_ms: i64) -> Result<(), String> {
        {
            let mut last = self.scheduled.lock().unwrap_or_else(|p| p.into_inner());
            if now_ms.saturating_sub(*last) < 60_000 {
                return Ok(());
            }
            *last = now_ms;
        }
        for (kind, period) in &self.periodic {
            let id = format!("{kind}.{}", now_ms / period);
            let job = crate::jobs::NewJob {
                id: &id,
                kind,
                payload: "{}",
                run_at: now_ms,
                max_attempts: 3,
            };
            crate::jobs::enqueue(self.instance.store.as_ref(), &job, now_ms)
                .await
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Runs at most one due job. Jobs of a switched-off app stay in the
    /// queue until it is on again.
    pub async fn tick(&self, now_ms: i64) -> Result<bool, String> {
        self.schedule(now_ms).await?;
        let mut kinds = Vec::new();
        for (kind, id) in &self.owners {
            if *id == "core"
                || self
                    .instance
                    .switches
                    .is_on(id)
                    .await
                    .map_err(|e| e.to_string())?
            {
                kinds.push(kind.as_str());
            }
        }
        self.worker
            .tick_only(self.instance.store.as_ref(), now_ms, &kinds)
            .await
            .map_err(|e| e.to_string())
    }
}

async fn run_worker(instance: Arc<Instance>, stopping: Arc<AtomicBool>) {
    // Unique among every worker on the database: in the chart every pod's
    // program is process 1, so the pod name and the start time go in too.
    let host = std::env::var("HOSTNAME").unwrap_or_else(|_| "host".into());
    let name = format!("worker-{host}-{}-{}", std::process::id(), now_ms());
    let worker = Arc::new(AppWorker::new(instance, &name));
    // Several lanes (ORTUS_WORKER_LANES, default 4), so one slow job (a
    // mail server that takes its time) holds up one lane, not the queue.
    let lanes = std::env::var("ORTUS_WORKER_LANES")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|n| (1..=32).contains(n))
        .unwrap_or(4);
    let mut running = Vec::new();
    for _ in 0..lanes {
        let (worker, stopping) = (Arc::clone(&worker), Arc::clone(&stopping));
        running.push(tokio::spawn(async move {
            let idle = Duration::from_millis(500);
            let mut last_report = 0i64;
            while !stopping.load(Ordering::SeqCst) {
                match worker.tick(now_ms()).await {
                    Ok(true) => {}
                    Ok(false) => tokio::time::sleep(idle).await,
                    Err(e) => {
                        // Said at most once a minute, so a lost database is
                        // seen in the log without flooding it.
                        if now_ms() - last_report > 60_000 {
                            eprintln!("ortus: worker: {e}");
                            last_report = now_ms();
                        }
                        tokio::time::sleep(idle).await;
                    }
                }
            }
        }));
    }
    for lane in running {
        let _ = lane.await;
    }
}
