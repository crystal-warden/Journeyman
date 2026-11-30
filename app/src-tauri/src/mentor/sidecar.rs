//! Handles the lifecycle and PID tracking of the llama-server sidecar process.

use tauri::Manager;

/// The environment variable llama-server reads its API key from. The key goes to the server this way rather than as
/// `--api-key` on its command line, which every program on the computer can read (`ps`); a process's environment is
/// readable only by its own user.
pub const API_KEY_ENV: &str = "LLAMA_API_KEY";

static SERVER_KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
static TEST_SERVER_KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// 32 random bytes as hex.
fn random_key() -> String {
  let mut bytes = [0u8; 32];
  if let Err(e) = getrandom::fill(&mut bytes) {
    // The operating system had no random bytes to give: a key is still made, from the clock and the process, rather
    // than leave the server open.
    log::warn!("No random bytes for the model server's key ({e}); making one from the clock.");
    let seed = format!("{:?}{}", std::time::SystemTime::now(), std::process::id());
    use sha2::Digest;
    bytes = sha2::Sha256::digest(seed.as_bytes()).into();
  }
  crate::encoding::hex(&bytes)
}

/// This launch's key for the mentor's model server: 32 random bytes as hex, made the first time it is asked for and
/// held only in this process's memory. Without it llama-server answers every request but /health with 401, so a web
/// page open in a browser on the same computer cannot use the model.
pub fn server_key() -> &'static str {
  SERVER_KEY.get_or_init(random_key)
}

/// The key of the server a mentor test starts (`trial.rs`), never the mentor's own. That server listens on a port the
/// app picked beforehand (`trial::free_port`), which another program could take before the server does and then be
/// sent the key and the test's prompt: what it would learn is a key good for nothing but the test's own server.
pub fn test_server_key() -> &'static str {
  TEST_SERVER_KEY.get_or_init(random_key)
}

/// The key for the app's own webview, which sends it with every request to the mentor's server (useMentor.ts).
#[tauri::command]
pub fn mentor_server_key() -> String {
  server_key().to_string()
}

/// The origin the webview's pages are served from when it cannot be read from a window: `tauri://localhost` on macOS
/// and Linux, `http://tauri.localhost` on Windows (Tauri 2's defaults; tauri.conf.json sets no `useHttpsScheme`).
pub const DEFAULT_APP_ORIGIN: &str = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };

/// The origin of a page the webview shows, as a browser sends it in `Origin`: `tauri://localhost`,
/// `http://tauri.localhost`, `http://localhost:5173` under `tauri dev`. None for a URL with no host.
pub fn origin_of(url: &tauri::Url) -> Option<String> {
  let host = url.host_str()?;
  Some(match url.port() {
    Some(port) => format!("{}://{host}:{port}", url.scheme()),
    None => format!("{}://{host}", url.scheme()),
  })
}

/// The origin of the app's own pages in this build, read from its first webview window, else the platform default.
pub fn app_origin(app: &tauri::AppHandle) -> String {
  app
    .webview_windows()
    .values()
    .find_map(|w| w.url().ok().as_ref().and_then(origin_of))
    .unwrap_or_else(|| DEFAULT_APP_ORIGIN.to_string())
}

/// llama-server's CORS arguments: one allowed origin, the app's own, never its default `*`. One, because the build the
/// app ships (b10268) sends a comma-separated list back verbatim as `Access-Control-Allow-Origin`, which no browser
/// accepts (measured 2026-10-30). `Authorization` is named because a wildcard in `Access-Control-Allow-Headers` does
/// not cover it, and no credentials are allowed since the app sends none.
pub fn cors_args(origin: &str) -> Vec<String> {
  vec![
    "--cors-origins".into(),
    origin.into(),
    "--cors-headers".into(),
    "Authorization,Content-Type".into(),
    "--no-cors-credentials".into(),
  ]
}

/// The loopback port the mentor's server is listening on, as the server itself reported it, or 0 when none is up.
///
/// The server is started on `--port 0`, so the operating system gives it a free port and nothing else can already hold it,
/// and the port is learned only from the server's own "listening on" line on the stderr of the child this app started
/// (`listening_port`, fed by watch_sidecar_events). A fixed port let any program that held it first receive the launch key
/// and the learner's prompts.
static SERVER_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);
/// The port of the server stopped last, so a restart can wait for that server to be gone.
static STOPPED_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

/// The port in a llama-server log line of the form `... listening on http://127.0.0.1:PORT`, and nothing else: only the
/// loopback address the app asked for is accepted.
pub fn listening_port(line: &str) -> Option<u16> {
  let rest = line.split("listening on http://127.0.0.1:").nth(1)?;
  let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
  digits.parse::<u16>().ok().filter(|p| *p != 0)
}

/// The server the app started is listening on `port`.
pub fn set_server_port(port: u16) {
  SERVER_PORT.store(port, std::sync::atomic::Ordering::SeqCst);
}

/// The server is gone (stopped, or it ended): no port is offered, and the one it had is remembered for `stopped_port`.
pub fn clear_server_port() {
  let port = SERVER_PORT.swap(0, std::sync::atomic::Ordering::SeqCst);
  if port != 0 {
    STOPPED_PORT.store(port, std::sync::atomic::Ordering::SeqCst);
  }
}

/// The port the mentor's server listens on now, if one is up.
pub fn server_port() -> Option<u16> {
  Some(SERVER_PORT.load(std::sync::atomic::Ordering::SeqCst)).filter(|p| *p != 0)
}

/// The port of the server stopped last, if it had reported one.
pub fn stopped_port() -> Option<u16> {
  Some(STOPPED_PORT.load(std::sync::atomic::Ordering::SeqCst)).filter(|p| *p != 0)
}

/// The webview asks where the mentor's server is before every request, so a restart (a new port) is followed and a key
/// is only ever sent to the port this app's own server reported. None while it is starting or when none is running.
#[tauri::command]
pub fn mentor_server_port() -> Option<u16> {
  server_port()
}

/// Path to the sidecar pidfile. Records the mentor sidecar's PID so a crash or a force-killed
/// `tauri dev` (neither of which runs `RunEvent::Exit`) does not orphan a `llama-server` that then
/// keeps serving and answers the next session with a stale model.
pub fn sidecar_pidfile(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
  app
    .path()
    .app_data_dir()
    .ok()
    .map(|d| d.join("llama-server.pid"))
}

/// The file beside the pidfile that names the app process that started the server. A launch that finds a pidfile
/// reclaims the server only when that app is gone: a second instance must never kill the first one's live server.
pub fn owner_file(pidfile: &std::path::Path) -> std::path::PathBuf {
  pidfile.with_extension("owner")
}

pub fn write_sidecar_pidfile(app: &tauri::AppHandle, pid: u32) {
  if let Some(pf) = sidecar_pidfile(app) {
    if let Some(parent) = pf.parent() {
      let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&pf, pid.to_string());
    let _ = std::fs::write(owner_file(&pf), std::process::id().to_string());
  }
}

pub fn remove_sidecar_pidfile(app: &tauri::AppHandle) {
  if let Some(pf) = sidecar_pidfile(app) {
    let _ = std::fs::remove_file(owner_file(&pf));
    let _ = std::fs::remove_file(pf);
  }
}

/// Whether `pid` is a running process of this app (not this process, and not a recycled pid that now belongs to another
/// program): alive, and its executable has this executable's file name. Unable to tell, it says yes, because wrongly
/// leaving an orphaned server for one more launch costs memory, and wrongly killing a live instance's server costs the
/// learner their mentor.
#[cfg(unix)]
pub(crate) fn is_other_app_instance(pid: u32) -> bool {
  if pid == 0 || pid > i32::MAX as u32 || pid == std::process::id() {
    return false;
  }
  // SAFETY: kill with integer arguments only, signal 0 delivers nothing; `pid` is a positive single-process pid.
  let alive = unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM);
  if !alive {
    return false;
  }
  let ours = std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()));
  let Some(ours) = ours else { return true };
  let file_name_of = |path: &str| std::path::Path::new(path.trim_end_matches(" (deleted)")).file_name().map(|n| n.to_string_lossy().into_owned());
  if let Ok(exe) = std::fs::read_link(format!("/proc/{pid}/exe")) {
    return file_name_of(&exe.to_string_lossy()).map_or(true, |theirs| theirs == ours);
  }
  if let Ok(out) = std::process::Command::new("ps").args(["-p", &pid.to_string(), "-o", "comm="]).output() {
    let comm = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if comm.is_empty() {
      return false; // ps lists no such process
    }
    return file_name_of(&comm).map_or(true, |theirs| theirs == ours);
  }
  true
}

#[cfg(windows)]
pub(crate) fn is_other_app_instance(pid: u32) -> bool {
  pid != std::process::id() && win::is_running_image(pid, std::env::current_exe().ok().as_deref())
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn is_other_app_instance(_pid: u32) -> bool {
  false
}

/// True only if `pid` is alive AND its command line names `llama-server`, so a reclaim can never kill
/// an unrelated process that happened to recycle the PID.
#[cfg(unix)]
pub(crate) fn stale_sidecar_is_ours(pid: u32) -> bool {
  // A pid read from a file: 0 would mean our own process group to kill(), and a value past i32::MAX would wrap to a
  // negative number, meaning a group or every process. Only an ordinary positive pid is ever signalled.
  if pid == 0 || pid > i32::MAX as u32 {
    return false;
  }
  // Existence: signal 0 tests the PID without delivering a signal.
  // SAFETY: kill with integer arguments only; `pid` is a positive single-process pid (checked above), and signal 0
  // delivers nothing.
  if unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
    return false;
  }
  // Identity: Linux exposes /proc/<pid>/cmdline; macOS/BSD answer `ps -p <pid> -o command=`.
  if let Ok(cmdline) = std::fs::read(format!("/proc/{pid}/cmdline")) {
    return String::from_utf8_lossy(&cmdline).contains("llama-server");
  }
  if let Ok(out) = std::process::Command::new("ps")
    .args(["-p", &pid.to_string(), "-o", "command="])
    .output()
  {
    return String::from_utf8_lossy(&out.stdout).contains("llama-server");
  }
  false
}

/// Before spawning, reap a `llama-server` orphaned by a prior crash or a force-killed dev run (which
/// never reached `RunEvent::Exit`), so the next launch does not talk to a stale process or share the
/// model's memory with it. Identity-checked: only OUR own stale sidecar is killed.
pub fn reclaim_stale_sidecar(app: &tauri::AppHandle) {
  if let Some(pf) = sidecar_pidfile(app) {
    reclaim_pidfile(&pf);
  }
}

/// The app process a pidfile names as its owner, if its `.owner` file is there and holds a pid.
fn pidfile_owner(pf: &std::path::Path) -> Option<u32> {
  std::fs::read_to_string(owner_file(pf)).ok()?.trim().parse().ok()
}

/// A server whose owning app is still running belongs to that instance and is left alone, with its files.
fn owned_by_live_instance(pf: &std::path::Path, is_live_instance: impl Fn(u32) -> bool) -> bool {
  match pidfile_owner(pf) {
    Some(owner) if is_live_instance(owner) => {
      log::warn!("The mentor server in {} belongs to another running Journeyman (pid {owner}); leaving it alone.", pf.display());
      true
    }
    _ => false,
  }
}

/// The pidfile of the server a mentor test starts (mentor_test.rs), apart from the mentor's own.
pub fn test_sidecar_pidfile(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
  app.path().app_data_dir().ok().map(|d| d.join("llama-server-test.pid"))
}

/// End the llama-server a pidfile names, if it is still running and is one, and remove the file.
pub fn reclaim_pidfile(pf: &std::path::Path) {
  reclaim_pidfile_if(pf, is_other_app_instance);
}

/// `reclaim_pidfile` with the test for "that app is still running" supplied, so a test need not start a second app.
#[cfg(unix)]
pub(crate) fn reclaim_pidfile_if(pf: &std::path::Path, is_live_instance: impl Fn(u32) -> bool) {
  if owned_by_live_instance(pf, is_live_instance) {
    return;
  }
  if let Ok(raw) = std::fs::read_to_string(pf) {
    if let Ok(pid) = raw.trim().parse::<u32>() {
      if stale_sidecar_is_ours(pid) {
        // SAFETY: integers only. `pid` is a positive single-process pid that was just confirmed to be a running
        // llama-server (stale_sidecar_is_ours), so it names that process and no group.
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
        log::warn!("Reclaimed a stale mentor sidecar (pid {pid}) left by a prior session.");
      }
    }
  }
  let _ = std::fs::remove_file(owner_file(pf));
  let _ = std::fs::remove_file(pf);
}

/// Windows: the same reclaim, by the process's image name (seen on a Windows machine: two servers from the morning's runs
/// were still holding port 8081 that afternoon, because this was a no-op on Windows and the next launch's server could
/// not bind the port). New servers are also tied to the app by bind_sidecar_to_app, so this is for older ones.
#[cfg(windows)]
pub(crate) fn reclaim_pidfile_if(pf: &std::path::Path, is_live_instance: impl Fn(u32) -> bool) {
  if owned_by_live_instance(pf, is_live_instance) {
    return;
  }
  if let Some(pid) = std::fs::read_to_string(pf).ok().and_then(|raw| raw.trim().parse::<u32>().ok()) {
    if win::terminate_if_llama_server(pid) {
      log::warn!("Reclaimed a stale mentor sidecar (pid {pid}) left by a prior session.");
    }
  }
  let _ = std::fs::remove_file(owner_file(pf));
  let _ = std::fs::remove_file(pf);
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn reclaim_pidfile_if(_pf: &std::path::Path, _is_live_instance: impl Fn(u32) -> bool) {}

/// Windows: put the server in a job object that ends it when the app ends, however the app ends (closed, crashed or
/// killed from Task Manager), so no server outlives the app. Elsewhere on_app_exit and the pidfile reclaim cover it.
#[cfg(windows)]
pub fn bind_sidecar_to_app(pid: u32) {
  if let Err(e) = win::assign_to_kill_on_close_job(pid) {
    log::warn!("Could not tie the mentor sidecar (pid {pid}) to the app: {e}");
  }
}

/// The same app kill-on-close job, for a learner's run (the cage, or a limits-only program): it dies with the app.
#[cfg(windows)]
pub(crate) fn bind_pid_to_app_job(pid: u32) {
  if let Err(e) = win::assign_to_kill_on_close_job(pid) {
    log::warn!("Could not tie a run (pid {pid}) to the app job: {e}");
  }
}

/// Unix: the app's reaper (`sandbox/lifetime.rs`) kills the server if the app ends without stopping it (SIGKILL, a
/// crash, SIGTERM while the event loop is blocked), so no server outlives the app and holds its port and the model's
/// memory until the next launch finds its pidfile. The app's own exit path still stops it first.
#[cfg(unix)]
pub fn bind_sidecar_to_app(pid: u32) {
  crate::sandbox::lifetime::register_pid(pid);
}

/// The server has been stopped or has exited: the reaper forgets its pid, so a number the system hands out again is
/// never killed in its place. Windows' job needs no such step.
#[cfg(unix)]
pub fn release_sidecar(pid: u32) {
  crate::sandbox::lifetime::unregister_pid(pid);
}

#[cfg(windows)]
pub fn release_sidecar(_pid: u32) {}

#[cfg(not(any(unix, windows)))]
pub fn bind_sidecar_to_app(_pid: u32) {}
#[cfg(not(any(unix, windows)))]
pub fn release_sidecar(_pid: u32) {}

#[cfg(windows)]
mod win {
  use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, STILL_ACTIVE};
  use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
  };
  use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
  };

  /// The app's one job: created on first use and never closed, so Windows closes it, and ends every server in it,
  /// only when the app's process ends. Stored as an integer because a raw handle is not Sync.
  static JOB: std::sync::OnceLock<Option<usize>> = std::sync::OnceLock::new();

  fn job() -> Option<HANDLE> {
    let job = JOB.get_or_init(|| {
      // SAFETY: CreateJobObjectW with null attributes and name creates an unnamed job and returns its handle or null;
      // SetInformationJobObject reads exactly size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() bytes from `info`,
      // a zeroed local of that type (all-zero is a valid value of this plain C struct).
      unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
          return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
          job,
          JobObjectExtendedLimitInformation,
          &info as *const _ as *const core::ffi::c_void,
          std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
          CloseHandle(job);
          return None;
        }
        Some(job as usize)
      }
    });
    job.map(|h| h as HANDLE)
  }

  pub(super) fn assign_to_kill_on_close_job(pid: u32) -> Result<(), String> {
    let job = job().ok_or("no job object")?;
    // SAFETY: OpenProcess returns a handle we own or null; it is used for one call and closed here.
    unsafe {
      let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
      if process.is_null() {
        return Err(format!("OpenProcess failed ({})", GetLastError()));
      }
      let ok = AssignProcessToJobObject(job, process);
      let err = GetLastError();
      CloseHandle(process);
      if ok == 0 {
        return Err(format!("AssignProcessToJobObject failed ({err})"));
      }
    }
    Ok(())
  }

  /// Whether `pid` is a running process whose executable has the same file name as `exe` (None: any running process).
  pub(super) fn is_running_image(pid: u32, exe: Option<&std::path::Path>) -> bool {
    if pid == 0 {
      return false;
    }
    // SAFETY: OpenProcess returns a handle we own or null; QueryFullProcessImageNameW writes at most `len` UTF-16
    // units into `buf` and sets `len` to the count written; the handle is closed on every path.
    unsafe {
      let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
      if process.is_null() {
        // Nothing to open: a process of another user would be "access denied" and is not our instance either way.
        return false;
      }
      let mut code = 0u32;
      let running = GetExitCodeProcess(process, &mut code) != 0 && code == STILL_ACTIVE as u32;
      let mut buf = [0u16; 1024];
      let mut len = buf.len() as u32;
      let named = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0;
      let image = String::from_utf16_lossy(&buf[..len.min(buf.len() as u32) as usize]);
      CloseHandle(process);
      if !running {
        return false;
      }
      match (named, exe.and_then(|p| p.file_name())) {
        (true, Some(ours)) => image.rsplit('\\').next().is_some_and(|theirs| theirs.eq_ignore_ascii_case(&ours.to_string_lossy())),
        _ => true,
      }
    }
  }

  /// End `pid` only if it is still running and its executable is a llama-server, so a recycled pid is never touched.
  pub(super) fn terminate_if_llama_server(pid: u32) -> bool {
    if pid == 0 {
      return false;
    }
    // SAFETY: OpenProcess returns a handle we own or null; QueryFullProcessImageNameW writes at most `len` UTF-16
    // units into `buf` and sets `len` to the count written; the handle is closed on every path.
    unsafe {
      let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, 0, pid);
      if process.is_null() {
        return false;
      }
      let mut code = 0u32;
      let running = GetExitCodeProcess(process, &mut code) != 0 && code == STILL_ACTIVE as u32;
      let mut buf = [0u16; 1024];
      let mut len = buf.len() as u32;
      let named = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0;
      let image = String::from_utf16_lossy(&buf[..len.min(buf.len() as u32) as usize]).to_ascii_lowercase();
      let ours = running && named && image.rsplit('\\').next().is_some_and(|f| f.starts_with("llama-server"));
      let ended = ours && TerminateProcess(process, 1) != 0;
      CloseHandle(process);
      ended
    }
  }
}

#[cfg(all(test, unix))]
mod pid_tests {
  /// A corrupt pid file never reaches kill() as 0 (our own group) or a wrapped negative number (a group, or everyone).
  #[test]
  fn a_pid_that_is_not_one_process_is_never_signalled() {
    assert!(!super::stale_sidecar_is_ours(0));
    assert!(!super::stale_sidecar_is_ours(u32::MAX));
    assert!(!super::stale_sidecar_is_ours(i32::MAX as u32 + 1));
    // This test's own process is alive but is not llama-server.
    assert!(!super::stale_sidecar_is_ours(std::process::id()));
  }
}

#[cfg(all(test, windows))]
mod windows_tests {
  /// The reclaim reads a pid from a file, so it must end only a running llama-server: a live process of another name
  /// and a pid that names nothing are left alone. A child joins the app's job (which ends it with the app).
  #[test]
  fn only_a_llama_server_is_reclaimed_and_a_child_joins_the_job() {
    let mut child = std::process::Command::new("ping").args(["-n", "30", "127.0.0.1"]).spawn().expect("ping");
    assert!(!super::win::terminate_if_llama_server(child.id()));
    assert!(child.try_wait().expect("try_wait").is_none(), "a process that is not llama-server was ended");
    assert!(!super::win::terminate_if_llama_server(0));
    super::win::assign_to_kill_on_close_job(child.id()).expect("the child joins the job");
    let _ = child.kill();
  }
}
