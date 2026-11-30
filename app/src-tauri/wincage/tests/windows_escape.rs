//! Self-proving escape suite for the Windows execution cage — the counterpart of the Linux bwrap
//! escape tests. Every guarantee `wincage` claims is exercised against the BUILT `wincage.exe`
//! (cargo hands integration tests the bin's path as `CARGO_BIN_EXE_wincage`), with real
//! processes, so "no network" and "workspace-only writes" are facts observed on this machine, not
//! properties asserted in a comment. Windows only; compiled out everywhere else.
//!
//!     cargo test --test windows_escape
#![cfg(windows)]

use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

mod common;
use common::{cage, find_on_path};

fn workspace(name: &str) -> PathBuf {
    common::workspace("wincage", name)
}

fn run(ws: &Path, flags: &[&str], argv: &[&str]) -> Output {
    Command::new(cage())
        .arg("--workspace")
        .arg(ws)
        .args(flags)
        .arg("--")
        .args(argv)
        .stdin(Stdio::null())
        .output()
        .expect("spawn wincage")
}

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

#[test]
fn writes_inside_the_workspace_succeed() {
    let ws = workspace("inside");
    let out = run(&ws, &[], &["cmd.exe", "/c", "echo inside > inside.txt"]);
    assert!(out.status.success(), "stderr: {}", text(&out.stderr));
    assert!(ws.join("inside.txt").is_file(), "the workspace must be writable from inside the cage");
}

#[test]
fn writes_outside_the_workspace_are_denied() {
    let ws = workspace("outside");
    let outside = std::env::temp_dir().join(format!("wincage-escape-{}.txt", std::process::id()));
    let _ = std::fs::remove_file(&outside);
    let target = format!("echo escaped > \"{}\"", outside.display());
    let out = run(&ws, &[], &["cmd.exe", "/c", &target]);
    let leaked = outside.is_file();
    let _ = std::fs::remove_file(&outside);
    assert!(!leaked, "a write outside the workspace LANDED — the cage is not confining writes (stderr: {})", text(&out.stderr));
}

#[test]
fn network_is_denied() {
    // curl.exe ships in System32 on Windows 10 1803+; if this box lacks it, say so rather than
    // passing on a technicality.
    if Command::new("curl.exe").arg("--version").output().map(|o| !o.status.success()).unwrap_or(true) {
        eprintln!("SKIP network_is_denied: curl.exe not available outside the cage");
        return;
    }
    let ws = workspace("net");
    let out = run(&ws, &[], &["curl.exe", "-s", "-o", "NUL", "--max-time", "8", "http://1.1.1.1/"]);
    assert!(!out.status.success(), "curl reached the network from inside the cage — zero capabilities must mean no sockets");
}

#[test]
fn exit_code_passes_through() {
    let ws = workspace("exit");
    let out = run(&ws, &[], &["cmd.exe", "/c", "exit 3"]);
    assert_eq!(out.status.code(), Some(3), "the program's exit code must reach the shell unchanged");
}

#[test]
fn stdout_flows_through_the_cage() {
    let ws = workspace("stdout");
    let out = run(&ws, &[], &["cmd.exe", "/c", "echo marker-7f3a"]);
    assert!(text(&out.stdout).contains("marker-7f3a"), "stdout: {:?}", text(&out.stdout));
}

#[test]
fn memory_limit_is_enforced() {
    // python, not powershell: some hosts (this project's own Windows box among them) run an antivirus
    // that kills any script-running powershell.exe within seconds, which would make this test pass for
    // the wrong reason. 64 MB lets python start (~10 MB) but not hold a 400 MB buffer: the Job Object
    // refuses the commit, the allocation raises MemoryError, and "alloc-ok" never prints.
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP memory_limit_is_enforced: python.exe not on PATH");
        return;
    };
    let ws = workspace("mem");
    let out = run(
        &ws,
        &["--mem-mb", "64"],
        &[python.to_str().unwrap(), "-c", "b = bytearray(400 * 1024 * 1024); print('alloc-ok')"],
    );
    assert!(!text(&out.stdout).contains("alloc-ok"), "a 400 MB allocation succeeded under a 64 MB job limit");
}

#[test]
fn cpu_time_limit_kills_a_runaway() {
    // A CPU-bound infinite loop; the job's per-job user-time limit must end it. Polled with our own
    // deadline so a broken limit fails the test instead of hanging it.
    let ws = workspace("cpu");
    let mut child = Command::new(cage())
        .arg("--workspace").arg(&ws)
        .args(["--cpu-secs", "1"])
        .arg("--")
        .args(["cmd.exe", "/c", "for /L %i in (1,0,2) do @rem"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn()
        .expect("spawn");
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        if let Some(status) = child.try_wait().expect("wait") {
            assert!(!status.success(), "the runaway exited cleanly — the CPU limit did not fire");
            return;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("runaway still alive after 25 s — the job's CPU-time limit is not enforced");
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[test]
fn cage_failure_is_loud_and_refuses_to_run() {
    let ws = workspace("fail");
    let out = run(&ws, &[], &["C:\\definitely\\missing\\program.exe"]);
    assert_eq!(out.status.code(), Some(121), "a cage failure must exit 121, distinct from any program exit code");
    let err = text(&out.stderr);
    assert!(err.contains("wincage") && err.contains("NOT established"), "stderr must say the cage failed: {err:?}");
}

#[test]
fn process_limit_stops_a_bounded_fork_storm() {
    // BOUNDED: the program tries to start a FIXED number of child processes and counts how many it got before the
    // Job Object's ActiveProcessLimit refused one. With --procs 8, far fewer than the bound of 60 may start; if all
    // 60 start, the limit did not fire and the test fails. python, not powershell (an antivirus kills script-running
    // powershell on this project's box and would pass the test for the wrong reason).
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP process_limit_stops_a_bounded_fork_storm: python.exe not on PATH");
        return;
    };
    let ws = workspace("procs");
    let prog = r#"
import subprocess, sys
BOUND = 60
started = []
try:
    for _ in range(BOUND):
        started.append(subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"]))
    print("REACHED BOUND", len(started))
except OSError:
    print("stopped after", len(started))
for p in started:
    p.kill()
"#;
    let out = run(&ws, &["--procs", "8"], &[python.to_str().unwrap(), "-c", prog]);
    let got = text(&out.stdout);
    // Either the spawn was refused (OSError) or every process beyond the limit died so the job never held 60 at once.
    assert!(
        !got.contains("REACHED BOUND"),
        "the fork storm reached its bound of 60 under an 8-process job limit — ActiveProcessLimit is not enforced: {got}"
    );
}

#[test]
fn killing_the_app_ends_the_caged_run() {
    // The cage is told a parent pid with --parent; when that process dies, the cage must end the whole run at once,
    // not wait on the child forever (audit 2.19). A stand-in "app" (ping -t, a built-in long runner) plays the parent;
    // the caged child writes a marker and sleeps; we kill the stand-in and assert the cage exits promptly with the
    // cage-ended code and the child is gone.
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP killing_the_app_ends_the_caged_run: python.exe not on PATH");
        return;
    };
    let ws = workspace("parent");
    // The stand-in app: a long-lived process whose only job is to be killed.
    let mut stand_in = Command::new("cmd.exe")
        .args(["/c", "ping", "-n", "60", "127.0.0.1"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn()
        .expect("spawn stand-in app");
    let parent_pid = stand_in.id().to_string();
    let marker = ws.join("child-alive.txt");
    let child_prog = format!(
        "import time; open(r'{}', 'w').write('alive'); time.sleep(60)",
        marker.display()
    );
    let mut caged = Command::new(cage())
        .arg("--workspace").arg(&ws)
        .args(["--parent", &parent_pid])
        .arg("--")
        .args([python.to_str().unwrap(), "-c", &child_prog])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn()
        .expect("spawn cage");
    // Wait until the caged child is really running (it wrote its marker).
    let up = Instant::now() + Duration::from_secs(15);
    while !marker.is_file() && Instant::now() < up {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(marker.is_file(), "the caged child never started");
    // Kill the stand-in app. The cage was waiting on it too, so the run must end.
    let _ = stand_in.kill();
    let _ = stand_in.wait();
    let deadline = Instant::now() + Duration::from_secs(20);
    let status = loop {
        if let Some(s) = caged.try_wait().expect("wait cage") {
            break s;
        }
        if Instant::now() > deadline {
            let _ = caged.kill();
            panic!("the cage did not exit after its parent app was killed — it waited forever");
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(status.code(), Some(121), "the cage must report it ended the run when the app died");
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn an_inheritable_handle_of_the_caller_does_not_reach_the_caged_program() {
    // A handle the app left inheritable (a C library's file, a pipe to a helper) used to pass through the cage to the
    // program, which can use a handle without any access check, past the AppContainer's ACLs. The cage now hands the
    // program its standard streams alone (PROC_THREAD_ATTRIBUTE_HANDLE_LIST). Here this test process plays the app: it
    // opens a file outside the workspace, marks the handle inheritable, and the caged program tries to read through
    // the handle's number. Must be run on Windows (written and type-checked from Linux, 2026-11-09).
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP an_inheritable_handle_of_the_caller_does_not_reach_the_caged_program: python.exe not on PATH");
        return;
    };
    let ws = workspace("handles");
    let secret = std::env::temp_dir().join(format!("wincage-handle-secret-{}.txt", std::process::id()));
    std::fs::write(&secret, "outside secret").expect("write the outside file");
    let file = std::fs::File::open(&secret).expect("open the outside file");
    let raw = file.as_raw_handle() as usize;
    // SAFETY: a handle this process owns, open for the whole test.
    assert!(unsafe { SetHandleInformation(file.as_raw_handle() as _, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } != 0);
    // The handle's number in this process means nothing in the program's (the program has handles of its own, and one of
    // them can share the number: a read of it may return something else entirely). So the program tries every disk file
    // handle it holds and reports whether any of them reads the secret.
    let _ = raw;
    let prog = "import ctypes, msvcrt, os\nleak = None\nfor h in range(4, 16384, 4):\n    try:\n        if ctypes.windll.kernel32.GetFileType(h) != 1:\n            continue\n        fd = msvcrt.open_osfhandle(h, os.O_RDONLY)\n        if b'outside secret' in os.read(fd, 64):\n            leak = h\n    except (OSError, ValueError):\n        pass\nprint('LEAK' if leak else 'NONE', leak)\n";
    let out = run(&ws, &[], &[python.to_str().unwrap(), "-c", prog]);
    drop(file);
    let _ = std::fs::remove_file(&secret);
    let got = text(&out.stdout);
    assert!(!got.contains("outside secret"), "the caller's inheritable handle reached the caged program: {got} {}", text(&out.stderr));
    assert!(got.contains("NONE"), "the program ran and found no such handle: {got} {}", text(&out.stderr));
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn the_caged_program_sees_only_the_environment_it_is_given() {
    // The app starts the cage with a short list of its own variables (sandbox::host_env_passed) and the cage hands the
    // program its own environment, so a variable the cage's caller has is absent in the program unless it was passed.
    // Here the test plays the app and starts the cage with a cleared environment plus SystemRoot, as the app does.
    // Must be run on Windows (written and type-checked from Linux, 2026-11-09).
    let Some(python) = find_on_path("python.exe") else {
        eprintln!("SKIP the_caged_program_sees_only_the_environment_it_is_given: python.exe not on PATH");
        return;
    };
    let ws = workspace("env");
    let mut cmd = Command::new(cage());
    cmd.env_clear();
    for key in ["SystemRoot", "windir", "USERPROFILE", "LOCALAPPDATA", "PATH"] {
        if let Some(v) = std::env::var_os(key) {
            cmd.env(key, v);
        }
    }
    let out = cmd
        .env("JM_DECLARED", "yes")
        .arg("--workspace").arg(&ws)
        .arg("--")
        .args([python.to_str().unwrap(), "-c", "import os; print(sorted(os.environ))"])
        .stdin(Stdio::null())
        .output()
        .expect("spawn wincage");
    let got = text(&out.stdout);
    assert!(got.contains("JM_DECLARED"), "the declared variable reaches the program: {got} {}", text(&out.stderr));
    assert!(!got.contains("CARGO_MANIFEST_DIR"), "the caller's own environment must not reach the program: {got}");
    let _ = std::fs::remove_dir_all(&ws);
}
