//! Hosted Ortus through the real program: `hosted-create` adds a
//! workspace, `serve-hosted` serves it at its own host name on one web
//! port, and a host that names no workspace is not found.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct Running(Child, std::path::PathBuf);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        let _ = std::fs::remove_dir_all(&self.1);
    }
}

fn program(dir: &std::path::Path, port: u16) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_ortus-core"));
    c.current_dir(dir)
        .env_clear()
        .env("ORTUS_DATA_DIR", dir.join("data"))
        .env("ORTUS_WEB_PORT", port.to_string())
        .env("ORTUS_HOSTED_DOMAIN", "ortus.test")
        .env("ORTUS_HOSTED_SCHEME", "http");
    c
}

/// The status and body of `GET path` for `host`.
fn get(port: u16, host: &str, path: &str) -> Option<(u16, String)> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .ok()?;
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .ok()?;
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response);
    let text = String::from_utf8_lossy(&response).into_owned();
    let status = text.split(' ').nth(1)?.parse().ok()?;
    Some((status, text))
}

#[test]
fn one_program_serves_each_workspace_at_its_own_host() {
    let dir = std::env::temp_dir().join(format!("ortus-core-hosted-serve-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();

    let created = program(&dir, port)
        .args(["hosted-create", "alpha"])
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&created.stdout).into_owned();
    assert!(
        created.status.success(),
        "{out}{}",
        String::from_utf8_lossy(&created.stderr)
    );
    assert!(out.contains("http://alpha.ortus.test"), "{out}");
    let link = out
        .split_whitespace()
        .find(|w| {
            w.starts_with("http://alpha.ortus.test:") || w.starts_with("http://alpha.ortus.test/")
        })
        .filter(|w| w.contains("setup"))
        .unwrap_or_else(|| panic!("a setup link: {out}"))
        .to_string();
    // A second workspace by the same name is refused.
    let again = program(&dir, port)
        .args(["hosted-create", "alpha"])
        .output()
        .unwrap();
    assert!(!again.status.success());

    let child = program(&dir, port)
        .arg("serve-hosted")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let _running = Running(child, dir.clone());
    let deadline = Instant::now() + Duration::from_secs(30);
    let health = loop {
        if let Some(r) = get(port, "alpha.ortus.test", "/api/v1/health") {
            break r;
        }
        assert!(Instant::now() < deadline, "the program did not start");
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(200, health.0, "{}", health.1);

    // The setup link opens alpha's own first-owner page.
    let path = link
        .splitn(4, '/')
        .nth(3)
        .map(|p| format!("/{}", p.split('#').next().unwrap_or_default()))
        .unwrap();
    let setup = get(port, "alpha.ortus.test", &path).unwrap();
    assert_ne!(404, setup.0, "{path}: {}", setup.1);

    for host in [
        "gamma.ortus.test",
        "ortus.test",
        "localhost",
        "alpha.ortus.test.evil.example",
    ] {
        assert_eq!(404, get(port, host, "/api/v1/health").unwrap().0, "{host}");
    }
}
