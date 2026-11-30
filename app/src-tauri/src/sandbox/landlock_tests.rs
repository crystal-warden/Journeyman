//! Tests for `landlock.rs`.



/// Without a network namespace, a unix socket is a way out: the session D-Bus, for one, can ask systemd
/// to start a process outside the sandbox. A listener the test owns stands in for any host socket; the
/// sandbox must not reach it, while `socketpair` (async runtimes use it for wakeups) keeps working.
#[test]
#[cfg(target_os = "linux")]
fn test_landlock_host_unix_sockets_are_unreachable() {
  if std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false)
    || super::landlock::abi_version() < 1
  {
    return;
  }
  let py = std::path::Path::new("/usr/bin/python3");
  if !py.exists() {
    eprintln!("[skip] /usr/bin/python3 not present");
    return;
  }
  let host_sock = std::env::temp_dir().join(format!("jm_host_{}.sock", std::process::id()));
  let _ = std::fs::remove_file(&host_sock);
  let _listener = std::os::unix::net::UnixListener::bind(&host_sock).unwrap();
  let ws = std::env::temp_dir().join(format!("jm_landlock_unix_{}", std::process::id()));
  let _ = std::fs::create_dir_all(&ws);
  let script = format!(
    "import socket\n\
     try:\n    socket.socket(socket.AF_UNIX).connect({sock:?}); print('host_socket ALLOWED')\n\
     except OSError:\n    print('host_socket denied')\n\
     try:\n    a, b = socket.socketpair(); a.send(b'x'); print('socketpair', b.recv(1).decode())\n\
     except OSError as e:\n    print('socketpair failed', e)\n",
    sock = host_sock.display().to_string()
  );
  let out = super::sandbox::wrap_with_bwrap_in(py, &["-c".into(), script], &ws, &[], &[], &super::sandbox::ResourceLimits::default(), None)
    .output()
    .unwrap();
  let _ = std::fs::remove_file(&host_sock);
  let _ = std::fs::remove_dir_all(&ws);
  let stdout = String::from_utf8_lossy(&out.stdout);
  assert!(stdout.contains("host_socket denied"), "a host unix socket must be unreachable:\n{stdout}");
  assert!(stdout.contains("socketpair x"), "socketpair must keep working:\n{stdout}");
}

/// From Landlock ABI 6 (kernel 6.12) the sandbox cannot signal a process outside it; below it — Ubuntu 24.04 is
/// ABI 4, so all of CI — Landlock does not scope signals and there is no supervisor yet, so a run CAN signal the
/// user's other processes (documented residual, SANDBOX.md). What holds on every ABI is that the run cannot LEAVE its
/// process group or session to outlive the stop that signals the group: `setsid`/`setpgid` are refused by seccomp.
/// This test runs on both paths rather than skipping below ABI 6, so CI exercises the part that protects the stop.
#[test]
#[cfg(target_os = "linux")]
fn test_landlock_signal_scoping_or_its_fallback() {
  if std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false) {
    return;
  }
  let abi = super::landlock::abi_version();
  let ws = std::env::temp_dir().join(format!("jm_landlock_signal_{}", std::process::id()));
  let _ = std::fs::create_dir_all(&ws);

  if abi >= 6 {
    // The strong guarantee: a scoped sandbox cannot even probe an outside process with signal 0.
    let mut outsider = std::process::Command::new("sleep").arg("30").spawn().unwrap();
    let probe = format!("kill -0 {} && echo SIGNAL_ALLOWED || echo signal_denied", outsider.id());
    let out = super::sandbox::wrap_sandboxed_command_in(
      std::path::Path::new("/bin/sh"),
      &["-c".into(), probe],
      &ws,
      &[],
      &[],
      &super::sandbox::ResourceLimits::default(),
      false,
      None,
    )
    .output()
    .unwrap();
    let _ = outsider.kill();
    let _ = outsider.wait();
    let stdout = String::from_utf8_lossy(&out.stdout);
    let _ = std::fs::remove_dir_all(&ws);
    assert!(stdout.contains("signal_denied"), "with ABI {abi}, signalling an outside process must be refused:\n{stdout}");
  } else {
    // The fallback that holds everywhere: the run cannot detach from its process group/session, so the group-kill that
    // stops it reaches everything it started. `python -c 'os.setsid()'` must fail with EPERM.
    let py = std::path::Path::new("/usr/bin/python3");
    if !py.exists() {
      eprintln!("[skip] /usr/bin/python3 not present to probe the setsid fallback");
      let _ = std::fs::remove_dir_all(&ws);
      return;
    }
    let script = "import os
try:
    os.setsid(); print('DETACHED')
except OSError as e:
    print('detach_denied', e.errno)
";
    let out = super::sandbox::wrap_sandboxed_command_in(
      py,
      &["-c".into(), script.into()],
      &ws,
      &[],
      &[],
      &super::sandbox::ResourceLimits::default(),
      false,
      None,
    )
    .output()
    .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    let _ = std::fs::remove_dir_all(&ws);
    assert!(stdout.contains("detach_denied"), "with ABI {abi}, the run must not be able to leave its session:\n{stdout}");
  }
}

#[test]
#[cfg(target_os = "linux")]
fn test_landlock_abi_is_detected_and_reported() {
  let force_bwrap = std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false);
  if force_bwrap {
    return;
  }
  let abi = super::landlock::abi_version();
  assert!(abi >= 1, "Landlock ABI version must be detected on Linux 5.13+");

  let status = super::sandbox::sandbox_status();
  match status {
    super::sandbox::IsolationLevel::Landlocked { abi: status_abi, seccomp } => {
      assert_eq!(status_abi, abi);
      assert!(seccomp);
      assert!(status.as_str().contains("landlocked (Landlock ABI"));
    }
    _ => panic!("sandbox_status() must report Landlocked when Landlock is active"),
  }
}

/// A command that declares `loopback` (a pack's Python tests that start a server and call it) can bind and
/// connect on the learner's ports, and on nothing else; an ordinary run still gets no sockets at all.
#[test]
#[cfg(target_os = "linux")]
fn test_loopback_runs_reach_the_learner_ports_and_nothing_else() {
  if std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false) || super::landlock::abi_version() < 4 {
    return;
  }
  let py = std::path::Path::new("/usr/bin/python3");
  if !py.exists() {
    return;
  }
  let ws = std::env::temp_dir().join(format!("jm_landlock_loopback_{}", std::process::id()));
  let _ = std::fs::create_dir_all(&ws);
  // A port of the learner range nothing else is using: the Landlock sandbox shares the host's loopback, and
  // other tests running alongside may hold a fixed one. Rust's bind sets SO_REUSEADDR, so the script does too: a
  // port with connections in TIME_WAIT (a pack's gate run moments before) passes Rust's probe but refused Python's
  // plain bind with EADDRINUSE.
  let port = super::sandbox::LOOPBACK_PORTS
    .rev()
    .find(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok())
    .expect("a free port in the learner range");
  let script = format!("import socket\n\
     try:\n    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', {port})); s.listen()\n    c = socket.create_connection(('127.0.0.1', {port}), timeout=2); print('learner_port ok'); c.close(); s.close()\n\
     except OSError as e:\n    print('learner_port denied', e)\n\
     try:\n    socket.create_connection(('127.0.0.1', 8080), timeout=2); print('other_port REACHED')\n\
     except OSError as e:\n    print('other_port denied', e.errno)\n");
  let run = |loopback: bool| {
    let out = super::sandbox::wrap_sandboxed_command_in(
      py,
      &["-c".into(), script.clone()],
      &ws,
      &[],
      &[],
      &super::sandbox::ResourceLimits::default(),
      loopback,
      None,
    )
    .output()
    .unwrap();
    String::from_utf8_lossy(&out.stdout).to_string()
  };
  let declared = run(true);
  let ordinary = run(false);
  let _ = std::fs::remove_dir_all(&ws);
  assert!(declared.contains("learner_port ok"), "a loopback run serves and connects on the learner range:\n{declared}");
  assert!(declared.contains("other_port denied"), "a loopback run reaches no other port:\n{declared}");
  assert!(ordinary.contains("learner_port denied"), "an ordinary run has no sockets:\n{ordinary}");
}
