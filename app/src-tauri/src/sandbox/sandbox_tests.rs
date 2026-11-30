//! Tests for `sandbox.rs`.

use std::path::PathBuf;
use super::*;
use crate::test_support::*;

#[test]
fn test_escape_filesystem_write_outside_workspace_is_blocked() {
  if !bwrap_available() {
    eprintln!("SKIP: bwrap unavailable; namespace isolation not under test");
    return;
  }
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();

  // A canary OUTSIDE the workspace that hostile code will try to overwrite.
  let canary = temp.path().join("OUTSIDE_CANARY.txt");
  std::fs::write(&canary, "untouched").unwrap();

  let res = run_attack_in_sandbox(
    &ws,
    &format!("echo PWNED > {} && echo ESCAPED", canary.display()),
  );

  assert!(
    !res.stdout.contains("ESCAPED"),
    "SANDBOX ESCAPE: hostile code wrote outside the workspace. stdout={} stderr={}",
    res.stdout,
    res.stderr
  );
  assert_eq!(
    std::fs::read_to_string(&canary).unwrap(),
    "untouched",
    "SANDBOX ESCAPE: the out-of-workspace canary file was modified"
  );
}

#[test]
fn test_escape_network_egress_is_blocked() {
  if !bwrap_available() {
    eprintln!("SKIP: bwrap unavailable; namespace isolation not under test");
    return;
  }
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();

  // Any successful outbound resolution/connection means the network namespace didn't hold.
  let res = run_attack_in_sandbox(
    &ws,
    "getent hosts example.com >/dev/null 2>&1 && echo NET_REACHED || echo NET_BLOCKED",
  );

  assert!(
    !res.stdout.contains("NET_REACHED"),
    "SANDBOX ESCAPE: sandboxed code reached the network. stdout={}",
    res.stdout
  );
  assert!(
    res.stdout.contains("NET_BLOCKED"),
    "expected the network probe to report blocked, got stdout={} stderr={}",
    res.stdout,
    res.stderr
  );
}

#[test]
fn test_escape_host_filesystem_is_readonly() {
  if !bwrap_available() {
    eprintln!("SKIP: bwrap unavailable; namespace isolation not under test");
    return;
  }
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();

  // Writing anywhere on the host root must fail even though the paths are visible.
  let res = run_attack_in_sandbox(&ws, "echo x > /etc/journeyman_pwned && echo ESCAPED");

  assert!(
    !res.stdout.contains("ESCAPED"),
    "SANDBOX ESCAPE: hostile code wrote to the host filesystem. stdout={}",
    res.stdout
  );
  assert!(
    !std::path::Path::new("/etc/journeyman_pwned").exists(),
    "SANDBOX ESCAPE: a file was created on the host filesystem"
  );
}

#[test]
fn test_workspace_remains_writable_inside_sandbox() {
  if !bwrap_available() {
    eprintln!("SKIP: bwrap unavailable; namespace isolation not under test");
    return;
  }
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();

  // Isolation must not be so tight that legitimate work breaks — cargo needs to write here.
  let res = run_attack_in_sandbox(&ws, "echo ok > inside.txt && echo WROTE_INSIDE");

  assert!(
    res.stdout.contains("WROTE_INSIDE"),
    "the workspace must stay writable inside the sandbox. stdout={} stderr={}",
    res.stdout,
    res.stderr
  );
  assert!(ws.join("inside.txt").exists(), "the in-workspace file should exist on the host");
}

/// With bwrap present, the posture must be the STRONGEST one this machine supports.
///
/// This test caught the seccomp layer landing: it asserted `Namespaced` and the status became
/// `Filtered`. Rather than loosen it to accept either, it now asserts the level matches what the
/// machine can actually do — a box with a syscall table must report `Filtered`, so silently
/// losing the filter is a failure rather than an accepted alternative.
#[test]
fn test_sandbox_status_is_strongest_available_when_bwrap_present() {
  #[cfg(target_os = "linux")]
  {
    let force_bwrap = std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false);
    let has_filter = super::seccomp::filter_program().is_some();
    if force_bwrap || super::landlock::abi_version() < 1 {
      if !bwrap_available() {
        eprintln!("SKIP: bwrap unavailable");
        return;
      }
      let expected = if has_filter {
        super::sandbox::IsolationLevel::Filtered
      } else {
        super::sandbox::IsolationLevel::Namespaced
      };
      assert_eq!(super::sandbox::sandbox_status(), expected);
    } else {
      let abi = super::landlock::abi_version();
      assert_eq!(super::sandbox::sandbox_status(), super::sandbox::IsolationLevel::Landlocked { abi, seccomp: has_filter });
    }
  }
}

#[test]
#[cfg(target_os = "linux")]
fn test_landlock_reading_home_directory_is_blocked() {
  let force_bwrap = std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false);
  if force_bwrap {
    return;
  }
  let home = match std::env::var("HOME") {
    Ok(h) if !h.is_empty() => std::path::PathBuf::from(h),
    _ => return,
  };
  let home_file = home.join(format!(".jm_landlock_test_{}.txt", std::process::id()));
  let _ = std::fs::write(&home_file, "secret home content");

  let ws = std::env::temp_dir().join(format!("jm_landlock_read_test_{}", std::process::id()));
  let _ = std::fs::create_dir_all(&ws);

  // The production shape: a read-only toolchain path INSIDE the home directory (the app's data folder
  // is there), which must open that path and nothing else. An empty list here once hid a rule that
  // opened every parent of the toolchain, the home directory included.
  let toolchain = home.join(format!(".jm_landlock_toolchain_{}", std::process::id()));
  let _ = std::fs::create_dir_all(toolchain.join("bin"));
  let _ = std::fs::write(toolchain.join("bin/readable"), "toolchain");
  let cat_cmd = format!("cat {}/bin/readable && cat {}", toolchain.display(), home_file.display());
  let mut cmd = sandbox::wrap_with_bwrap(
    std::path::Path::new("/bin/sh"),
    &["-c".into(), cat_cmd],
    &ws,
    &[],
    std::slice::from_ref(&toolchain),
    &sandbox::ResourceLimits::default(),
  );

  let out = cmd.output().unwrap();
  let _ = std::fs::remove_file(&home_file);
  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_dir_all(&toolchain);

  assert!(String::from_utf8_lossy(&out.stdout).contains("toolchain"), "the declared toolchain path must stay readable");
  assert!(!out.status.success(), "reading a file in HOME must be refused by Landlock");
  let stderr = String::from_utf8_lossy(&out.stderr);
  assert!(stderr.contains("Permission denied") || stderr.contains("Operation not permitted"));
}

#[test]
#[cfg(target_os = "linux")]
fn test_landlock_writing_outside_workspace_is_blocked() {
  let force_bwrap = std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false);
  if force_bwrap {
    return;
  }
  let ws = std::env::temp_dir().join(format!("jm_landlock_write_ws_{}", std::process::id()));
  let _ = std::fs::create_dir_all(&ws);
  let outside = std::env::temp_dir().join(format!("jm_landlock_outside_{}.txt", std::process::id()));
  let _ = std::fs::remove_file(&outside);

  let write_cmd = format!("echo bad > {}", outside.display());
  let mut cmd = sandbox::wrap_with_bwrap(
    std::path::Path::new("/bin/sh"),
    &["-c".into(), write_cmd],
    &ws,
    &[],
    &[],
    &sandbox::ResourceLimits::default(),
  );

  let _ = cmd.output().unwrap();
  let wrote = outside.exists();
  let _ = std::fs::remove_file(&outside);
  let _ = std::fs::remove_dir_all(&ws);

  assert!(!wrote, "writing outside the workspace must be refused by Landlock");
}

#[test]
#[cfg(target_os = "linux")]
fn test_landlock_network_socket_af_inet_is_blocked_for_ordinary_run() {
  let force_bwrap = std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false);
  if force_bwrap {
    return;
  }
  let py = std::path::Path::new("/usr/bin/python3");
  if !py.exists() {
    return;
  }
  let ws = std::env::temp_dir().join(format!("jm_landlock_net_test_{}", std::process::id()));
  let _ = std::fs::create_dir_all(&ws);

  let script = "import socket; socket.socket(socket.AF_INET, socket.SOCK_STREAM)";
  let mut cmd = sandbox::wrap_with_bwrap(
    py,
    &["-c".into(), script.into()],
    &ws,
    &[],
    &[],
    &sandbox::ResourceLimits::default(),
  );

  let out = cmd.output().unwrap();
  let _ = std::fs::remove_dir_all(&ws);

  assert!(!out.status.success(), "socket(AF_INET, ...) must be refused for ordinary run");
  let stderr = String::from_utf8_lossy(&out.stderr);
  assert!(stderr.contains("Permission denied") || stderr.contains("Operation not permitted"));
}


/// The macOS guarantee, exercised for real: a write inside the workspace lands, a write outside is
/// denied by the `sandbox-exec` profile. Dependency-free (`/bin/sh` + `echo`), macOS-only. The
/// network-deny half is demonstrated by an ad-hoc probe during Mac validation (a hermetic network
/// test is environment-fragile); this pins the write confinement, which is deterministic.
#[cfg(target_os = "macos")]
#[test]
fn macos_sandbox_confines_writes_to_the_workspace() {
  if find_sandbox_exec().is_none() {
    eprintln!("SKIP: sandbox-exec not present");
    return;
  }
  let ws = std::env::temp_dir().join(format!("jm_macos_sbx_{}", std::process::id()));
  let _ = std::fs::remove_dir_all(&ws);
  std::fs::create_dir_all(&ws).unwrap();
  let outside = std::env::temp_dir().join(format!("jm_macos_outside_{}.txt", std::process::id()));
  let _ = std::fs::remove_file(&outside);

  // Inside the workspace — allowed.
  let inside = format!("echo ok > {}/inside.txt", ws.display());
  let mut c = wrap_with_bwrap(std::path::Path::new("/bin/sh"), &["-c".into(), inside], &ws, &[], &[], &ResourceLimits::default());
  let out = c.output().unwrap();
  assert!(
    ws.join("inside.txt").exists(),
    "workspace write should be allowed; stderr: {}",
    String::from_utf8_lossy(&out.stderr)
  );

  // Outside the workspace — denied by the profile.
  let out_cmd = format!("echo x > {}", outside.display());
  let mut c2 = wrap_with_bwrap(std::path::Path::new("/bin/sh"), &["-c".into(), out_cmd], &ws, &[], &[], &ResourceLimits::default());
  let _ = c2.output().unwrap();
  assert!(!outside.exists(), "a write outside the workspace must be denied by sandbox-exec");

  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_file(&outside);
}

/// The macOS loopback allowance, exercised for real: a learner's server and client meet on a port in
/// `LOOPBACK_PORTS`, unix sockets work inside the workspace only, and a host service on a port
/// OUTSIDE the range (standing in for a local database or model server) is unreachable, as is the
/// internet. Needs `/usr/bin/python3` (Xcode command line tools); skips without it.
#[cfg(target_os = "macos")]
#[test]
fn macos_loopback_reaches_the_learner_range_and_nothing_else() {
  let py = std::path::Path::new("/usr/bin/python3");
  if find_sandbox_exec().is_none() || !py.exists() {
    eprintln!("SKIP: sandbox-exec or python3 not present");
    return;
  }
  let ws = std::env::temp_dir().join(format!("jm_macos_net_{}", std::process::id()));
  let _ = std::fs::remove_dir_all(&ws);
  std::fs::create_dir_all(&ws).unwrap();
  // A host listener outside the range, bound by the test process (outside the sandbox).
  let host = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
  let host_port = host.local_addr().unwrap().port();
  assert!(!LOOPBACK_PORTS.contains(&host_port));
  let in_range = *LOOPBACK_PORTS.start() + 3;
  let outside_sock = std::env::temp_dir().join(format!("jm_macos_out_{}.sock", std::process::id()));

  let script = format!(
    r#"
import socket, os
def t(name, f):
    try:
        f(); print(name, "ALLOWED")
    except Exception:
        print(name, "denied")
def server_client():
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("127.0.0.1", {in_range})); s.listen()
    socket.create_connection(("127.0.0.1", {in_range}), timeout=2); s.accept()
def unix(p):
    def f():
        if os.path.exists(p): os.remove(p)
        s = socket.socket(socket.AF_UNIX); s.bind(p); s.listen()
        socket.socket(socket.AF_UNIX).connect(p)
    return f
t("range", server_client)
t("host", lambda: socket.create_connection(("127.0.0.1", {host_port}), timeout=2))
t("internet", lambda: socket.create_connection(("1.1.1.1", 80), timeout=3))
t("unix_ws", unix("{ws}/s.sock"))
t("unix_out", unix("{out}"))
"#,
    ws = ws.display(),
    out = outside_sock.display()
  );
  let mut c = wrap_with_bwrap(py, &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default());
  let out = c.output().unwrap();
  let stdout = String::from_utf8_lossy(&out.stdout);
  for (probe, want) in
    [("range", "ALLOWED"), ("host", "denied"), ("internet", "denied"), ("unix_ws", "ALLOWED"), ("unix_out", "denied")]
  {
    assert!(
      stdout.lines().any(|l| l == format!("{probe} {want}")),
      "{probe} should be {want}; got:\n{stdout}\n{}",
      String::from_utf8_lossy(&out.stderr)
    );
  }
  drop(host);
  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_file(&outside_sock);
}

/// The Windows guarantee, exercised for real when the cage is present (`wincage.exe` beside the app
/// or on PATH): the reported level is the cage's, a write inside the workspace lands, and a write
/// outside it is refused. Skips without the cage, because then nothing is claimed (`timeout-only`).
#[cfg(windows)]
#[test]
fn windows_cage_confines_writes_to_the_workspace() {
  if find_wincage().is_none() {
    eprintln!("SKIP: wincage.exe not found beside the test or on PATH");
    return;
  }
  assert_eq!(sandbox_status(), IsolationLevel::Contained);
  let ws = std::env::temp_dir().join(format!("jm_win_cage_{}", std::process::id()));
  let _ = std::fs::remove_dir_all(&ws);
  std::fs::create_dir_all(&ws).unwrap();
  let outside = std::env::temp_dir().join(format!("jm_win_outside_{}.txt", std::process::id()));
  let _ = std::fs::remove_file(&outside);
  let cmd_exe = std::path::Path::new(r"C:\Windows\System32\cmd.exe");

  // No inner quotes: Rust escapes `"` for the MSVC argument rules, which cmd.exe does not read, and
  // the temp paths here contain no spaces.
  let inside = format!("echo ok> {}", ws.join("inside.txt").display());
  let mut c = wrap_with_bwrap(cmd_exe, &["/c".into(), inside], &ws, &[], &[], &ResourceLimits::default());
  let out = c.output().unwrap();
  assert!(
    ws.join("inside.txt").exists(),
    "workspace write should land; status {:?}, stderr: {}",
    out.status,
    String::from_utf8_lossy(&out.stderr)
  );

  let outside_cmd = format!("echo x> {}", outside.display());
  let mut c2 = wrap_with_bwrap(cmd_exe, &["/c".into(), outside_cmd], &ws, &[], &[], &ResourceLimits::default());
  let _ = c2.output().unwrap();
  assert!(!outside.exists(), "a write outside the workspace must be refused by the cage");

  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_file(&outside);
}

#[test]
fn bwrap_args_order_ro_root_before_workspace_bind() {
  let ws = PathBuf::from("/tmp/example_ws");
  let args = build_bwrap_args(&ws, &[]);

  let ro_root = args.iter().position(|a| a == "--ro-bind").unwrap();
  let rw_bind = args.iter().position(|a| a == "--bind").unwrap();

  // The read-only root must be established BEFORE the writable workspace layers over it,
  // otherwise the workspace bind is clobbered and nothing is writable.
  assert!(ro_root < rw_bind, "ro-bind / must precede the workspace --bind");
  assert!(args.contains(&"--unshare-all".to_string()));
  assert!(args.contains(&"--die-with-parent".to_string()));
}

/// Under bubblewrap (`JOURNEYMAN_SANDBOX=bwrap`) the read-only root used to show the run the user's whole home
/// directory, the app's data folder and its ledger keys among it. The home directory is now an empty tmpfs with only
/// the workspace and the toolchain bound back: a real bubblewrap run with these arguments lists nothing of the home
/// directory but the way to the workspace, and cannot read a file the test leaves there.
#[cfg(target_os = "linux")]
#[test]
fn bwrap_hides_the_home_directory_but_the_workspace_and_toolchain() {
  let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from).filter(|h| h.is_dir()) else {
    eprintln!("SKIP: no HOME");
    return;
  };
  let args = build_bwrap_args_in(std::path::Path::new("/tmp/jm-ws"), &[], None);
  let tmpfs_at = args.windows(2).position(|w| w[0] == "--tmpfs" && std::path::Path::new(&w[1]) == home).expect("home is hidden");
  let root_at = args.iter().position(|a| a == "--ro-bind").unwrap();
  let ws_at = args.iter().position(|a| a == "--bind").unwrap();
  assert!(root_at < tmpfs_at && tmpfs_at < ws_at, "after the root, before the workspace: {args:?}");
  let Some(bwrap) = find_bwrap() else {
    eprintln!("SKIP: bwrap cannot build a sandbox here; the argument order above is what is checked");
    return;
  };
  // A workspace and a stand-in toolchain inside the home directory, as the app's data folder is, and a canary beside them.
  let base = home.join(format!(".jm-bwrap-home-test-{}", std::process::id()));
  let ws = base.join("workspaces").join("python");
  let tc = base.join("toolchain");
  std::fs::create_dir_all(&ws).unwrap();
  std::fs::create_dir_all(&tc).unwrap();
  std::fs::write(tc.join("tool.txt"), "tool").unwrap();
  std::fs::write(base.join("ledger-key.txt"), "secret").unwrap();
  let script = format!(
    "ls -A {home}; echo ---; cat {key} 2>&1; echo ---; cat {tool}; echo ---; echo ok > {ws}/w.txt && cat {ws}/w.txt",
    home = home.display(), key = base.join("ledger-key.txt").display(), tool = tc.join("tool.txt").display(), ws = ws.display()
  );
  let out = std::process::Command::new(bwrap)
    .args(build_bwrap_args_in(&ws, std::slice::from_ref(&tc), None))
    .args(["/bin/sh", "-c", &script])
    .output()
    .unwrap();
  let _ = std::fs::remove_dir_all(&base);
  let text = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
  let parts: Vec<&str> = text.split("---\n").collect();
  assert_eq!(parts.len(), 4, "{text}");
  let listed: Vec<&str> = parts[0].lines().collect();
  assert_eq!(listed, vec![base.file_name().unwrap().to_str().unwrap()], "only the way to the workspace shows:\n{text}");
  assert!(!parts[1].contains("secret"), "a file beside the workspace in the home directory must not be readable:\n{text}");
  assert!(parts[2].contains("tool"), "the toolchain is bound back:\n{text}");
  assert!(parts[3].contains("ok"), "the workspace stays writable:\n{text}");
}

#[test]
fn bwrap_args_bind_workspace_readwrite_and_chdir() {
  let ws = PathBuf::from("/tmp/example_ws");
  let args = build_bwrap_args(&ws, &[]);
  let joined = args.join(" ");
  assert!(joined.contains("--bind /tmp/example_ws /tmp/example_ws"));
  assert!(joined.contains("--chdir /tmp/example_ws"));
}

#[test]
fn sandbox_status_reports_a_level() {
  // Whichever level applies, it must be a real one — we never run unconfined.
  let status = sandbox_status();
  assert!(matches!(
    status,
    IsolationLevel::Landlocked { .. }
      | IsolationLevel::Filtered
      | IsolationLevel::Namespaced
      | IsolationLevel::Sandboxed
      | IsolationLevel::AppSandbox
      | IsolationLevel::Contained
      | IsolationLevel::Unavailable
      | IsolationLevel::LimitsOnly
  ));
}

#[test]
fn status_claims_seccomp_only_when_a_filter_exists() {
  // The reported level must not overstate the layers.
  #[cfg(target_os = "linux")]
  {
    let has_filter = crate::sandbox::seccomp::filter_program().is_some();
    match sandbox_status() {
      IsolationLevel::Landlocked { seccomp, .. } => assert_eq!(seccomp, has_filter),
      IsolationLevel::Filtered => assert!(has_filter, "claimed seccomp without a filter"),
      IsolationLevel::Namespaced => assert!(!has_filter, "had a filter but did not claim it"),
      IsolationLevel::Contained => assert!(!has_filter, "the Windows cage has no seccomp filter to claim"),
      IsolationLevel::Unavailable => assert!(crate::sandbox::landlock::abi_version() == 0 && find_bwrap().is_none()),
      IsolationLevel::LimitsOnly => unreachable!("a Linux run is confined or refused, never limits-only"),
      IsolationLevel::Sandboxed => unreachable!("sandbox-exec is macOS-only; this arm is Linux"),
      IsolationLevel::AppSandbox => unreachable!("the App Sandbox is macOS-only; this arm is Linux"),
    }
  }
}

#[test]
fn bwrap_binds_back_only_the_extra_read_only_paths_that_exist_and_after_the_hidden_folders() {
  let t = tempfile::tempdir().unwrap();
  let present = t.path().join("toolchain");
  std::fs::create_dir_all(&present).unwrap();
  let absent = t.path().join("not-installed");
  let ws = PathBuf::from("/tmp/example_ws");
  let args = build_bwrap_args_in(&ws, &[present.clone(), absent.clone()], None);
  let joined = args.join(" ");
  let p = present.display();
  assert!(joined.contains(&format!("--ro-bind {p} {p}")), "{joined}");
  assert!(!joined.contains(&absent.display().to_string()), "a path that is not there is not bound: {joined}");
  // Order matters: root, then any hidden folder, then the toolchain, and the writable workspace last.
  let at = |needle: &str| args.iter().position(|a| a == needle).unwrap_or_else(|| panic!("{needle} in {args:?}"));
  let toolchain_bind = args.iter().position(|a| *a == present.display().to_string()).unwrap();
  for (i, a) in args.iter().enumerate() {
    if a == "--tmpfs" {
      assert!(i < toolchain_bind, "a tmpfs after the toolchain bind would hide it: {args:?}");
    }
  }
  assert!(toolchain_bind < at("--bind"));
  assert_eq!(args.last().unwrap(), "/tmp/example_ws");
}

#[test]
fn a_working_directory_changes_only_where_the_run_starts_not_what_is_writable() {
  let ws = PathBuf::from("/tmp/example_ws");
  let args = build_bwrap_args_in(&ws, &[], Some(&ws.join("projects/hello")));
  let joined = args.join(" ");
  // (Spelled with the platform's separators: `join` writes `\` on Windows.)
  let (ws_text, run_text) = (ws.display().to_string(), ws.join("projects/hello").display().to_string());
  assert!(joined.contains(&format!("--chdir {run_text}")), "{joined}");
  assert!(joined.contains(&format!("--bind {ws_text} {ws_text}")), "the writable mount is still the whole workspace");
  assert_eq!(joined.matches("--bind ").count(), 1, "one writable mount only: {joined}");
}

#[test]
fn the_folders_a_bubblewrap_run_hides_are_absolute_real_unique_and_never_the_root() {
  let dirs = super::bwrap::hidden_host_dirs();
  for d in &dirs {
    assert!(d.is_absolute() && d.is_dir(), "{d:?}");
    assert!(d.parent().is_some(), "the root itself is never hidden: {d:?}");
  }
  let mut sorted = dirs.clone();
  sorted.sort();
  sorted.dedup();
  assert_eq!(sorted.len(), dirs.len(), "no folder is listed twice");
}

/// Run `f` with the Landlock ABI and the bubblewrap lookup this thread's sandbox sees replaced.
#[cfg(target_os = "linux")]
fn with_linux_probe<T>(abi: i32, bwrap: Option<PathBuf>, f: impl FnOnce() -> T) -> T {
  super::sandbox::LINUX_PROBE.with(|p| *p.borrow_mut() = Some((abi, bwrap)));
  let out = f();
  super::sandbox::LINUX_PROBE.with(|p| *p.borrow_mut() = None);
  out
}

/// With no Landlock and no bubblewrap the run is refused with a message that says why and what to do, and the
/// program never starts: it used to run with rlimits alone and no confinement at all, silently.
#[cfg(target_os = "linux")]
#[test]
fn no_landlock_and_no_bubblewrap_refuses_the_run_and_never_starts_the_program() {
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();
  let marker = ws.join("ran");
  let script = format!("touch {}; echo started", marker.display());
  let out = with_linux_probe(0, None, || {
    let mut cmd = wrap_sandboxed_command_in(
      std::path::Path::new("/bin/sh"),
      &["-c".into(), script],
      &ws,
      &[],
      &[],
      &ResourceLimits::default(),
      false,
      None,
    );
    cmd.stdin(std::process::Stdio::null()).output().expect("the refusal spawns and exits")
  });
  let stderr = String::from_utf8_lossy(&out.stderr);
  assert!(!marker.exists(), "the program ran unconfined");
  assert!(!String::from_utf8_lossy(&out.stdout).contains("started"));
  assert_eq!(out.status.code(), Some(126), "stderr={stderr}");
  assert!(stderr.contains("Landlock") && stderr.contains("bubblewrap"), "stderr={stderr}");
  assert_eq!(with_linux_probe(0, None, sandbox_status), IsolationLevel::Unavailable);
}

/// With no Landlock but bubblewrap installed, the run goes through bubblewrap without anyone having to ask for it.
#[cfg(target_os = "linux")]
#[test]
fn no_landlock_prefers_bubblewrap_when_it_is_installed() {
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();
  let fake_bwrap = temp.path().join("bwrap");
  let cmd = with_linux_probe(0, Some(fake_bwrap.clone()), || {
    wrap_sandboxed_command_in(std::path::Path::new("/bin/true"), &[], &ws, &[], &[], &ResourceLimits::default(), false, None)
  });
  assert_eq!(std::path::Path::new(cmd.get_program()), fake_bwrap.as_path());
  let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
  assert_eq!(args.last().map(String::as_str), Some("/bin/true"), "{args:?}");
  let level = with_linux_probe(0, Some(fake_bwrap), sandbox_status);
  assert!(matches!(level, IsolationLevel::Filtered | IsolationLevel::Namespaced), "{level:?}");
}

/// The choice itself, every case: Landlock by default, bubblewrap when asked for or when Landlock is missing, and a
/// refusal (never an unconfined run) when neither exists.
#[cfg(target_os = "linux")]
#[test]
fn the_linux_backend_choice_never_lands_on_no_confinement() {
  use super::sandbox::{choose_linux_backend, LinuxBackend};
  let b = || Some(PathBuf::from("/usr/bin/bwrap"));
  assert_eq!(choose_linux_backend(false, 6, b()), LinuxBackend::Landlock { abi: 6 });
  assert_eq!(choose_linux_backend(false, 1, None), LinuxBackend::Landlock { abi: 1 });
  assert_eq!(choose_linux_backend(true, 6, b()), LinuxBackend::Bwrap(PathBuf::from("/usr/bin/bwrap")));
  assert_eq!(choose_linux_backend(true, 6, None), LinuxBackend::Landlock { abi: 6 });
  assert_eq!(choose_linux_backend(false, 0, b()), LinuxBackend::Bwrap(PathBuf::from("/usr/bin/bwrap")));
  for force in [false, true] {
    match choose_linux_backend(force, 0, None) {
      LinuxBackend::Refused(msg) => assert!(msg.contains("Landlock") && msg.contains("bubblewrap"), "{msg}"),
      other => panic!("expected a refusal, got {other:?}"),
    }
  }
}
