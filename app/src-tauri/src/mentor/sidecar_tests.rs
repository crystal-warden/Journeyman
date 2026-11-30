//! Tests for `sidecar.rs`.

use super::sidecar::{clear_server_port, listening_port, server_port, set_server_port, stopped_port};

/// The mentor test's server listens on a port picked beforehand, which another program could take first; what it is
/// sent must not be the mentor's key (November 2026 review, E2).
#[test]
fn the_mentor_test_server_has_a_key_of_its_own() {
  use super::sidecar::{server_key, test_server_key};
  assert_ne!(server_key(), test_server_key());
  assert_eq!(test_server_key().len(), 64);
  assert_eq!(test_server_key(), test_server_key(), "one key for the whole launch");
  let spawn = include_str!("../mentor_test.rs");
  assert!(spawn.contains("mentor::test_server_key()") && !spawn.contains("mentor::server_key()"), "the test server is given its own key");
  let drive = include_str!("trial.rs");
  assert!(drive.contains("sidecar::test_server_key()") && !drive.contains("sidecar::server_key()"), "the test talks with its own key");
}

/// The server is started on port 0 and the app learns the port from the server's own line on the stderr of the child it
/// started. The old contract (the webview and the server both said 8081, pinned by a test) is gone: any program could
/// hold a fixed port first and receive the launch key and the learner's prompts.
#[test]
fn the_server_is_not_given_a_fixed_port_and_the_webview_does_not_assume_one() {
  let backend = include_str!("../lib.rs");
  let frontend = include_str!("../../../src/features/mentor/useMentor.ts");
  let server = include_str!("../../../src/features/mentor/mentorServer.ts");

  let port = backend
    .split("\"--port\", \"")
    .nth(1)
    .and_then(|s| s.split('"').next())
    .expect("sidecar spawn should pass an explicit --port");
  assert_eq!(port, "0", "the system picks a free port");

  assert!(!frontend.contains("8081"), "useMentor.ts must ask the app for the port");
  assert!(server.contains("mentor_server_port"), "the webview asks the app which port its server reported");
}

#[test]
fn the_port_is_read_only_from_the_servers_own_listening_line() {
  assert_eq!(listening_port("0.01.768.889 I srv  llama_server: listening on http://127.0.0.1:36471"), Some(36471));
  assert_eq!(listening_port("main: server is listening on http://127.0.0.1:8080 - starting the main loop"), Some(8080));
  // Other addresses, other words, and out-of-range numbers are not a port to send a key to.
  assert_eq!(listening_port("listening on http://0.0.0.0:36471"), None);
  assert_eq!(listening_port("listening on http://127.0.0.1:0"), None);
  assert_eq!(listening_port("listening on http://127.0.0.1:99999"), None);
  assert_eq!(listening_port("listening on http://127.0.0.1:"), None);
  assert_eq!(listening_port("srv  load_model: loading model"), None);
  assert_eq!(listening_port("http://127.0.0.1:36471"), None);
}

/// One test drives the shared port, because it is process-wide state.
#[test]
fn the_port_is_offered_only_while_the_server_is_up_and_remembered_when_it_stops() {
  clear_server_port();
  assert_eq!(server_port(), None, "nothing is up yet");
  set_server_port(41234);
  assert_eq!(server_port(), Some(41234));
  clear_server_port();
  assert_eq!(server_port(), None, "no port is offered once the server is gone");
  assert_eq!(stopped_port(), Some(41234), "a restart can wait for that port to be free");
  clear_server_port();
  assert_eq!(stopped_port(), Some(41234), "stopping nothing forgets nothing");
}

/// A second instance (if one ever gets past the single-instance plugin) must not kill the first one's live server:
/// the pidfile names the app that started the server, and a server whose app is still running is left alone, files and all.
#[cfg(unix)]
mod reclaim {
  use super::super::sidecar::{owner_file, reclaim_pidfile_if};
  use std::process::{Child, Command};

  /// A stand-in server: `sleep` under the name `llama-server`, so the reclaim's identity check takes it for one.
  fn fake_server(dir: &std::path::Path) -> Child {
    let exe = dir.join("llama-server");
    std::fs::copy("/bin/sleep", &exe).expect("copy sleep");
    // Another test's fork can briefly hold the fresh copy open for writing (until that child execs), and exec then
    // fails with ETXTBSY ("text file busy"); retry that one error a few times instead of failing the test.
    let mut attempts = 0;
    let child = loop {
      match Command::new(&exe).arg("30").spawn() {
        Ok(child) => break child,
        Err(e) if e.raw_os_error() == Some(libc::ETXTBSY) && attempts < 50 => {
          attempts += 1;
          std::thread::sleep(std::time::Duration::from_millis(20));
        }
        Err(e) => panic!("start the stand-in server: {e}"),
      }
    };
    // Wait until it has exec'd, so its /proc/<pid>/cmdline names "llama-server": a reclaim that runs before exec
    // (more likely under the parallel suite's load) would read an empty cmdline and leave the server alone.
    #[cfg(target_os = "linux")]
    {
      let pid = child.id();
      let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
      while std::time::Instant::now() < deadline {
        if std::fs::read(format!("/proc/{pid}/cmdline")).map(|c| String::from_utf8_lossy(&c).contains("llama-server")).unwrap_or(false) {
          break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
      }
    }
    child
  }

  fn alive(child: &mut Child) -> bool {
    child.try_wait().expect("try_wait").is_none()
  }

  fn files(dir: &std::path::Path, server: &Child, owner: u32) -> std::path::PathBuf {
    let pf = dir.join("llama-server.pid");
    std::fs::write(&pf, server.id().to_string()).unwrap();
    std::fs::write(owner_file(&pf), owner.to_string()).unwrap();
    pf
  }

  #[test]
  fn a_server_whose_app_is_still_running_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let mut server = fake_server(dir.path());
    let pf = files(dir.path(), &server, 424242);
    reclaim_pidfile_if(&pf, |owner| owner == 424242); // that app is running
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(alive(&mut server), "the live instance's server was killed");
    assert!(pf.exists() && owner_file(&pf).exists(), "its files stay");
    let _ = server.kill();
    let _ = server.wait();
  }

  #[test]
  fn a_server_whose_app_is_gone_is_reclaimed_with_its_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut server = fake_server(dir.path());
    let pf = files(dir.path(), &server, 424242);
    reclaim_pidfile_if(&pf, |_| false); // that app is gone
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while alive(&mut server) && std::time::Instant::now() < deadline {
      std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(!alive(&mut server), "the orphan was not reclaimed");
    assert!(!pf.exists() && !owner_file(&pf).exists());
  }

  #[test]
  fn a_pidfile_with_no_owner_is_reclaimed_as_before() {
    let dir = tempfile::tempdir().unwrap();
    let mut server = fake_server(dir.path());
    let pf = dir.path().join("llama-server.pid");
    std::fs::write(&pf, server.id().to_string()).unwrap();
    reclaim_pidfile_if(&pf, |_| true); // no owner file: the answer is never asked
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while alive(&mut server) && std::time::Instant::now() < deadline {
      std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(!alive(&mut server));
  }

  #[test]
  fn this_process_is_not_another_instance_and_a_dead_pid_is_not_one() {
    use super::super::sidecar::is_other_app_instance;
    assert!(!is_other_app_instance(std::process::id()));
    assert!(!is_other_app_instance(0));
    assert!(!is_other_app_instance(u32::MAX));
    let mut done = Command::new("/bin/true").spawn().unwrap();
    let pid = done.id();
    done.wait().unwrap();
    assert!(!is_other_app_instance(pid), "an exited process is not a running instance");
    // A running process that is some other program (this test binary is `app_lib-…`; sleep is not it).
    let mut other = Command::new("/bin/sleep").arg("5").spawn().unwrap();
    assert!(!is_other_app_instance(other.id()), "a recycled pid of another program is not an instance");
    let _ = other.kill();
    let _ = other.wait();
  }
}

/// The single-instance plugin is registered, first, in every desktop build (lib.rs `run`): a test on the source because
/// the plugin itself needs a display and a second process.
#[test]
fn the_single_instance_plugin_is_registered_before_every_other_plugin() {
  let lib = include_str!("../lib.rs");
  let run = &lib[lib.find("pub fn run()").expect("run")..];
  let single = run.find("tauri_plugin_single_instance::init(").expect("the single-instance plugin is registered");
  for other in ["tauri_plugin_shell::init()", "tauri_plugin_dialog::init()", "updater::plugin()"] {
    assert!(single < run.find(other).expect(other), "{other} is registered before the single-instance plugin");
  }
  assert!(run[single..].contains("bring_forward(app)"), "a second launch brings the running window forward");
}
