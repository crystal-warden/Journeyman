//! The learner-loop gate: prove the terminal's real code paths against the real sandbox.
//!
//!     cargo run --example learner_loop        (npm run verify:learner)
//!
//! Every step uses `cargo_sandbox_invocation` + `run_sandboxed_command` — the exact functions
//! `run_cargo_command` calls — on a throwaway workspace shaped like the learner's. What this
//! proves, that no unit test did:
//!
//!   1. a broken `cargo check` REALLY reports failure (the flow's error detour has a real signal)
//!   2. a fixed `cargo check` REALLY reports success (the two-hop back out is real)
//!   3. `cargo build` produces the binary (the ch21 build gate gates on something real)
//!   4. a program reading stdin gets deterministic EOF and exits (no hang, no ambiguity)
//!   5. `cargo add trpl` + a trpl (tokio) program COMPILES AND RUNS inside the sandbox —
//!      the async runtime under seccomp/bwrap, the ch17 lessons' whole hands-on premise
//!   6. serve mode (`serve::start_cargo`, the app's own serve path) runs the ch21 server, which binds
//!      127.0.0.1:7878 inside the sandbox, and a connection from outside reaches it
//!
//! Exits non-zero on the first failure. Linux-only in effect (elsewhere the sandbox is
//! limits-only and this proves less, but still runs).

use std::path::PathBuf;
use std::time::Duration;

use app_lib::{execution::cargo_sandbox_invocation, sandbox::run_sandboxed_command_with, sandbox::ResourceLimits, toolchain::get_target_triple};

/// The rust-book pack's declared build budget (manifest `limits` for check/build/test). Every step here
/// compiles, and on a floor-tier CPU (a low-power x86 part) compiling tokio alone exceeds the old 10 s per-process
/// CPU default, which is the failure the declared budget exists to prevent.
const BUILD_LIMITS: ResourceLimits =
    ResourceLimits { wall_secs: 300, cpu_secs: 120, address_space_mb: 3072, file_mb: 512, extra_procs: 512, address_rlimit: true, disk_mb: 0 };
const MAX_OUT: usize = 64 * 1024;

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

struct Loop {
    ws: PathBuf,
    cargo: PathBuf,
    root: PathBuf,
}

impl Loop {
    fn run(&self, argv: &[&str], expect_success: bool, label: &str) -> Result<String, String> {
        let argv: Vec<String> = argv.iter().map(|s| s.to_string()).collect();
        let cmd = cargo_sandbox_invocation(&self.ws, &self.cargo, Some(&self.root), &argv);
        let out = run_sandboxed_command_with(cmd, &BUILD_LIMITS, MAX_OUT)?;
        if out.success != expect_success {
            return Err(format!(
                "{label}: expected success={expect_success}, got {} (code {})\nstderr:\n{}",
                out.success, out.code, out.stderr
            ));
        }
        println!("  ok — {label}");
        Ok(out.stdout)
    }

    fn write_main(&self, code: &str) {
        std::fs::write(self.ws.join("src/main.rs"), code).expect("write main.rs");
    }
}

fn main() {
    let triple = get_target_triple();
    // The rust-book pack's toolchain slot (namespaced per pack; placed by scripts/place-pack.sh).
    let slot = manifest_dir().join("toolchains").join("rust-book");
    // A Rust bundle lives in `<triple>/sysroot/` (see BUNDLE_SYSROOT_SUBDIR in lib.rs); older
    // placements kept it directly in `<triple>/`.
    let root = [slot.join(triple).join("sysroot"), slot.join(triple)]
        .into_iter()
        .find(|r| r.join("bin").join("cargo").exists())
        .unwrap_or_else(|| slot.join(triple));
    let cargo = root.join("bin").join("cargo");
    if !cargo.exists() {
        eprintln!("[learner_loop] no bundled toolchain at {} — place the rust-book pack (npm run pack:place)", root.display());
        std::process::exit(1);
    }
    let vendor = slot.join("vendor");
    if !vendor.exists() {
        eprintln!("[learner_loop] no vendored crates in {}", vendor.display());
        std::process::exit(1);
    }

    let ws = std::env::temp_dir().join(format!("journeyman_learner_loop_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&ws);
    std::fs::create_dir_all(ws.join("src")).expect("mk workspace");
    std::fs::create_dir_all(ws.join(".cargo")).expect("mk .cargo");
    std::fs::write(
        ws.join("Cargo.toml"),
        "[package]\nname = \"journeyman_workspace\"\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[dependencies]\n",
    )
    .expect("write Cargo.toml");
    std::fs::write(
        ws.join(".cargo/config.toml"),
        format!(
            "[source.crates-io]\nreplace-with = \"vendored-sources\"\n\n[source.vendored-sources]\ndirectory = \"{}\"\n",
            vendor.display()
        ),
    )
    .expect("write cargo config");

    let looper = Loop { ws: ws.clone(), cargo, root };
    let result = (|| -> Result<(), String> {
        println!("[learner_loop] workspace {}", ws.display());

        looper.write_main("fn main() { println!(\"broken\") }\nfn oops( {}\n");
        looper.run(&["check"], false, "broken code: cargo check reports failure")?;

        looper.write_main("fn main() { println!(\"fixed\"); }\n");
        looper.run(&["check"], true, "fixed code: cargo check reports success")?;

        looper.run(&["build"], true, "cargo build succeeds")?;
        let bin = ws.join("target/debug/journeyman_workspace");
        if !bin.exists() {
            return Err(format!("build gate is vacuous: {} does not exist", bin.display()));
        }
        println!("  ok — build produced the binary the ch21 gate stands on");

        looper.write_main(
            "use std::io::BufRead;\nfn main() {\n    let mut line = String::new();\n    let n = std::io::stdin().lock().read_line(&mut line).unwrap();\n    println!(\"read {n} bytes\");\n}\n",
        );
        let out = looper.run(&["run"], true, "stdin program exits at deterministic EOF")?;
        if !out.contains("read 0 bytes") {
            return Err(format!("expected EOF (read 0 bytes), got: {out}"));
        }

        // The trpl the pack vendors (it moved from 0.2.0 to 0.3.0), so the gate proves the version a learner can add.
        let trpl = std::fs::read_to_string(vendor.join("trpl").join("Cargo.toml"))
            .ok()
            .and_then(|t| t.lines().find_map(|l| l.strip_prefix("version = \"").and_then(|v| v.strip_suffix('"')).map(str::to_string)))
            .ok_or_else(|| "no vendored trpl (vendor/trpl/Cargo.toml)".to_string())?;
        let add = format!("trpl@{trpl}");
        looper.run(&["add", &add], true, &format!("cargo add {add} resolves offline"))?;
        looper.write_main(
            "fn main() {\n    trpl::run(async {\n        let a = async { 1 };\n        let b = async { 2 };\n        let (x, y) = trpl::join(a, b).await;\n        println!(\"joined: {}\", x + y);\n    });\n}\n",
        );
        let out = looper.run(&["run"], true, "trpl (tokio) runs inside the sandbox")?;
        if !out.contains("joined: 3") {
            return Err(format!("trpl program ran but output is wrong: {out}"));
        }

        // Serve mode: the ch21 single-threaded server, run sandboxed, reached over the
        // forwarded port from OUTSIDE — the experiment the book asks for, minus the browser.
        looper.write_main(
            "use std::net::TcpListener;\nfn main() {\n    let listener = TcpListener::bind(\"127.0.0.1:7878\").unwrap();\n    println!(\"listening\");\n    for stream in listener.incoming() {\n        let _stream = stream.unwrap();\n        println!(\"Connection established!\");\n    }\n}\n",
        );
        let ws = looper.ws.clone();
        let root = looper.root.clone();
        let cargo = looper.cargo.clone();
        app_lib::execution::serve::start_cargo(&ws, &app_lib::execution::serve::ServeRequest::default(), &cargo, Some(&root))
        .map_err(|e| format!("serve start: {e}"))?;
        // cargo run compiles first; poll the forwarded port until the server answers.
        let mut connected = false;
        for _ in 0..120 {
            std::thread::sleep(Duration::from_millis(500));
            if std::net::TcpStream::connect(("127.0.0.1", app_lib::execution::serve::SERVE_PORT)).is_ok() {
                connected = true;
                break;
            }
        }
        if !connected {
            let output = app_lib::execution::serve::output_snapshot(app_lib::execution::serve::SERVE_PORT).unwrap_or_default();
            let stopped = app_lib::execution::serve::stop(None).unwrap_or_else(|e| e);
            return Err(format!("serve: forwarded port never accepted a connection. output:\n{output}\n{stopped}"));
        }
        std::thread::sleep(Duration::from_millis(500));
        let served_output = app_lib::execution::serve::output_snapshot(app_lib::execution::serve::SERVE_PORT).unwrap_or_default();
        let stop_msg = app_lib::execution::serve::stop(None).map_err(|e| format!("serve stop: {e}"))?;
        let all_output = format!("{served_output}\n{stop_msg}");
        if !all_output.contains("Connection established!") {
            return Err(format!(
                "serve: connected, but the learner's server never saw it. output:\n{all_output}"
            ));
        }
        println!("  ok — serve mode: the sandboxed ch21 server accepted an outside connection");

        Ok(())
    })();

    let _ = std::fs::remove_dir_all(&ws);
    match result {
        Ok(()) => println!("[learner_loop] PASS — the loop the lessons gate on is real"),
        Err(e) => {
            eprintln!("[learner_loop] FAIL — {e}");
            std::process::exit(1);
        }
    }
}
