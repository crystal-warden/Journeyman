use tauri::Manager;
use tauri_plugin_shell::ShellExt;

// The QA bridge drives the app from outside over a local port (tests, model walks). The store build
// must not contain it, and a store binary built with it by mistake would ship a remote control.
#[cfg(all(feature = "app-store", feature = "qa-bridge"))]
compile_error!(
  "the `app-store` and `qa-bridge` features cannot be enabled together: the Mac App Store build \
   must not contain the QA bridge"
);

// The self-updater is a build option for the direct download only. The release build leaves it out. Apple forbids
// an app that updates itself outside the Mac App Store, so the store build must not contain one.
#[cfg(all(feature = "app-store", feature = "updater"))]
compile_error!(
  "the `app-store` and `updater` features cannot be enabled together: the Mac App Store build \
   is updated by the App Store and must not contain a self-updater"
);

#[cfg(test)]
mod test_support;
#[cfg(test)]
mod ipc_security_tests;

mod logs;
mod local_page;
// Crash reports, written on this computer and never sent (crash.rs).
pub mod crash;
// The Work offline switch every outbound request asks first (offline.rs).
pub mod offline;

pub mod execution;
pub mod encoding;
pub mod flavor;
pub mod fsutil;
pub mod ledger;
pub mod records;
pub mod mentor;
mod mentor_test;
// The native menu bar: desktop only (Tauri has no menu bar on mobile).
#[cfg(desktop)]
pub mod menu;
pub mod pack;
pub mod platform;
pub mod toolchain;
pub mod updater;
pub mod workspace;
#[cfg(feature = "prismpath")]
pub mod flows;

/// True in a QA build (the `qa-bridge` feature), whether or not the bridge was started: the terminal's
/// `portfolio checkpoints` and `portfolio adopt`, which hand over the course's reference code, exist only there.
#[tauri::command]
fn qa_build() -> bool {
  cfg!(feature = "qa-bridge")
}

#[cfg(feature = "qa-bridge")]
pub mod qa_bridge;
#[cfg(not(feature = "qa-bridge"))]
pub mod qa_bridge {
  #[tauri::command]
  pub fn qa_bridge_is_active() -> bool { false }
  #[tauri::command]
  pub fn qa_bridge_push_state(req_id: String, state_json: serde_json::Value) { let _ = (req_id, state_json); }
  #[tauri::command]
  pub fn qa_bridge_respond_action(req_id: String, response_json: serde_json::Value) { let _ = (req_id, response_json); }
  #[tauri::command]
  pub fn qa_bridge_emit_event(event_type: String, detail: serde_json::Value) { let _ = (event_type, detail); }
}

/// Kernel-less stubs: the same two commands, answering an explicit refusal. The shell is a
/// harness; routing is a PLUG. Without one, the frontend's probe fails, the UI names the state
/// ("no routing kernel is installed"), and everything native — IDE, terminal, sandbox, ledger,
/// mentor — keeps working. Same command surface, so a different orchestrator can implement it.
#[cfg(not(feature = "prismpath"))]
pub mod flows {
  const NO_KERNEL: &str =
    "no routing kernel installed — this shell was built without the default (PrismPath) kernel";

  #[tauri::command]
  pub fn flow_graph(flow_text: Option<String>) -> Result<serde_json::Value, String> {
    let _ = flow_text;
    Err(NO_KERNEL.into())
  }

  #[tauri::command]
  pub fn flow_advance(
    flow_text: Option<String>,
    current: String,
    event: String,
  ) -> Result<Option<String>, String> {
    let _ = (flow_text, current, event);
    Err(NO_KERNEL.into())
  }
}
pub mod sandbox;

const MAX_OUTPUT_BYTES: usize = 50 * 1024; // 50 KB cap
// The wall-clock and rlimit budget lives in `sandbox::ResourceLimits` (default 15 s wall, 10 s CPU,
// 1 GB address space); a toolchain command may declare more, clamped to the shell's ceiling.

// -------------------------------------------------------------------- readiness instrumentation
// Measurement tooling for acceptance runs of a lesson: turn
// eyeballed responsiveness/resource numbers into captured ones. Cheap, on-demand, no new dependency.

#[derive(serde::Serialize)]
pub struct ReadinessSnapshot {
  pub app_rss_mb: f64,
  pub sidecar_rss_mb: Option<f64>,
  pub app_data_mb: f64,
  pub sidecar_running: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Debug)]
pub struct ToolOutput {
  pub success: bool,
  pub stdout: String,
  pub stderr: String,
  pub code: i32,
  /// The learner stopped the run (Stop, Ctrl+C): not a failure of the program.
  #[serde(default)]
  pub stopped: bool,
}

// ---------------------------------------------------------------------------------------------
// The generic toolchain runner.
//
// The sandbox MECHANICS (bwrap, seccomp, rlimits, `run_sandboxed_command`) are already toolchain-
// agnostic; only the *binary, env, read-only binds, and workspace scaffold* were baked Rust. These
// functions make those spec-driven: a pack's declared `Toolchain` carries them, so the shell runs a
// Rust or a Python pack by reading the pack, with no toolchain-specific branch in the runner. Rust
// is now just the first spec — `rust_toolchain_spec()` — and the cargo entry points delegate here,
// so `cargo_sandbox_invocation` (which the learner_loop gate and serve mode call) and the terminal
// path share ONE assembly. A second assembly is exactly the drift the gate exists to catch.
// ---------------------------------------------------------------------------------------------

/// A command validated, scaffolded, and (when it declares one) compiled by its prepare step, ready to
/// execute; or the prepare step's failing output, which is then the whole answer (a compile error).
pub enum PreparedRun {
  Ready { argv: Vec<String>, limits: sandbox::ResourceLimits, prepared: Option<ToolOutput>, env: std::collections::BTreeMap<String, String> },
  Failed(ToolOutput),
}

/// What starting an interactive run produced: the compile output (shown first), and whether the
/// program is now running (false when the compile failed, whose output is then the whole answer).
#[derive(Debug, serde::Serialize)]
pub struct InteractiveStart {
  pub started: bool,
  pub prepare: Option<ToolOutput>,
}

#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
pub struct MacReadiness {
  pub ready: bool,
  pub missing_reason: Option<String>,
}

/// Holds the mentor sidecar so the app can reap it on exit.
///
/// `tauri-plugin-shell` does NOT kill a spawned child when its `CommandChild` handle drops — the
/// process detaches and outlives us. Without this, every run can leave a `llama-server` behind: a
/// prior dev session left one serving on 8081 for days, reparented to launchd (PPID 1), which then
/// answered a fresh session's mentor while that session's own startup found "no model" and nagged.
/// The handle lives here for the process lifetime and is killed on `RunEvent::Exit`.
#[derive(Default)]
struct SidecarChild(std::sync::Mutex<Option<tauri_plugin_shell::process::CommandChild>>);

pub(crate) fn build_library_paths(app: &tauri::AppHandle) -> String {
  let mut lib_paths = Vec::new();
  if let Ok(r_dir) = app.path().resource_dir() {
    lib_paths.push(r_dir.clone());
    lib_paths.push(r_dir.join("bin"));
  }
  if let Ok(exe_path) = std::env::current_exe() {
    if let Some(exe_dir) = exe_path.parent() {
      lib_paths.push(exe_dir.to_path_buf());
      lib_paths.push(exe_dir.join("bin"));
    }
  }
  // Development runs find the sidecar's libraries beside the source tree; a release build never searches folders
  // relative to wherever it was launched (a learner's ~/bin would land on llama-server's library path, 2026-10-27).
  // Made absolute so a later chdir cannot change what they mean.
  if cfg!(debug_assertions) {
    if let Ok(cwd) = std::env::current_dir() {
      for rel in ["bin", "src-tauri/bin", "app/src-tauri/bin"] {
        lib_paths.push(cwd.join(rel));
      }
    }
  }

  let path_sep = if cfg!(windows) { ";" } else { ":" };
  lib_paths
    .iter()
    .filter(|p| p.exists())
    .map(|p| p.to_string_lossy().into_owned())
    .collect::<Vec<String>>()
    .join(path_sep)
}

// SPAWNING IS NOT WORKING. `spawn()` returning Ok only means fork/exec succeeded —
// the child can still die milliseconds later, and then the mentor is silently dead
// while the log claims success.
//
// That is not hypothetical. On macOS 15.6 the sidecar fetched by
// `scripts/fetch-sidecar.py` (llama.cpp's official macos-arm64 release) aborts
// immediately with:
//
//   dyld: Symbol not found: _posix_spawn_file_actions_addchdir
//     Referenced from: libllama-server-impl.dylib
//     (built for macOS 26.0 which is newer than running OS)
//
// …and the app logged "Successfully spawned" anyway. So the child's own output is
// now drained and surfaced: a dyld failure, a missing model, or a port clash all
// appear here instead of being swallowed.
/// Set when the model server failed to start on the GPU: for the rest of the session it runs on the processor.
pub(crate) static SIDECAR_GPU_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn watch_sidecar_events(
  app: tauri::AppHandle,
  mut rx: tauri::async_runtime::Receiver<tauri_plugin_shell::process::CommandEvent>,
  pid: u32,
  on_gpu: bool,
  model: std::path::PathBuf,
  lib_path: String,
) {
  tauri::async_runtime::spawn(async move {
    use tauri_plugin_shell::process::CommandEvent;
    let mut listening = false;
    while let Some(event) = rx.recv().await {
      match event {
        CommandEvent::Stderr(line) => {
          let text = String::from_utf8_lossy(&line);
          listening |= text.contains("listening on");
          // The port the server was given, from its own words, and only while it is still the server this app started.
          if let Some(port) = mentor::listening_port(&text) {
            let still_ours = app.try_state::<SidecarChild>().is_some_and(|state| {
              state.0.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|child| child.pid() == pid)
            });
            if still_ours {
              mentor::set_server_port(port);
              log::info!("The mentor's server is listening on 127.0.0.1:{port}.");
              emit_mentor_status(&app);
            }
          }
          // dyld/loader failures are the class that looks like "the mentor is broken"
          // and has nothing to do with the mentor, so they are called out by name.
          if text.contains("dyld") || text.contains("Symbol not found") {
            log::warn!(
              "SIDECAR INCOMPATIBLE WITH THIS OS: {}\n                               The bundled llama-server cannot run here. Re-fetch a build that targets                              this macOS version (scripts/fetch-sidecar.py --tag <older-release>), or                              install one for the running OS. The mentor will be unavailable until then.",
              text.trim()
            );
          } else {
            log::warn!("sidecar: {}", text.trim());
          }
        }
        CommandEvent::Terminated(payload) => {
          // It has exited: the reaper must not hold its number for the next process that gets it.
          mentor::release_sidecar(pid);
          // Still in the slot means the app did not stop it (on_app_exit takes it first): it died on its own, so the
          // slot is cleared and a later start_mentor_if_ready may serve again.
          let died_on_its_own = app.try_state::<SidecarChild>().is_some_and(|state| {
            let mut slot = state.0.lock().unwrap_or_else(|e| e.into_inner());
            let ours = slot.as_ref().is_some_and(|child| child.pid() == pid);
            if ours {
              slot.take();
              mentor::clear_server_port();
            }
            ours
          });
          log::warn!(
            "SIDECAR EXITED (code {:?}, signal {:?}) — the mentor is unavailable.                            The other three panels are unaffected.",
            payload.code, payload.signal
          );
          emit_mentor_status(&app);
          // A server that dies on the GPU before it listens is a graphics driver it cannot use (a missing or broken
          // Vulkan driver, a card without the memory): the processor build is in the same files, so it starts again
          // there, once, and stays there for the session.
          if died_on_its_own && on_gpu && !listening {
            SIDECAR_GPU_FAILED.store(true, std::sync::atomic::Ordering::SeqCst);
            mentor::first_run::gpu_start_failed();
            log::warn!("The model server did not start on the GPU; starting it again on the processor.");
            spawn_mentor_sidecar(&app, &model, &lib_path);
          }
          break;
        }
        _ => {}
      }
    }
  });
}

/// Threads for writing the answer (about one per core: hardware threads halved, 2 to 8) and for reading the prompt
/// (every hardware thread), from the machine's hardware thread count.
fn sidecar_threads(hardware_threads: usize) -> (usize, usize) {
  ((hardware_threads / 2).clamp(2, 8), hardware_threads.max(2))
}

/// The folder holding llama.cpp's backend libraries (`ggml-cpu*`, `ggml-base*`), among the places the bundle and a dev
/// checkout put them; None where there are none (builds that link the backend into the server).
pub(crate) fn sidecar_backend_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
  let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
  backend_dir_candidates(app.path().resource_dir().ok(), exe_dir, cfg!(debug_assertions)).into_iter().find(|dir| {
    std::fs::read_dir(dir).is_ok_and(|entries| {
      entries.flatten().any(|e| {
        let name = e.file_name().to_string_lossy().to_ascii_lowercase();
        name.starts_with("ggml-cpu") || name.starts_with("libggml-cpu") || name.starts_with("ggml-base")
      })
    })
  })
}

/// Where the backend libraries may be, in order. The folder found becomes the server's working directory and, on
/// Windows, a place it loads `ggml-cpu-*.dll` from, so outside a development run (`dev`) it is never a folder relative
/// to wherever the app was started: a `src-tauri/bin` left there would have its libraries loaded into the model server.
fn backend_dir_candidates(resource_dir: Option<std::path::PathBuf>, exe_dir: Option<std::path::PathBuf>, dev: bool) -> Vec<std::path::PathBuf> {
  let mut candidates = Vec::new();
  if let Some(res) = resource_dir {
    candidates.push(res.join("bin"));
    candidates.push(res);
  }
  if let Some(exe_dir) = exe_dir {
    candidates.push(exe_dir.join("bin"));
    candidates.push(exe_dir);
  }
  if dev {
    candidates.push(std::path::PathBuf::from("src-tauri").join("bin"));
  }
  candidates
}

/// The mentor's server arguments, for the model file, the origin of the app's own pages, the two thread counts and
/// whether it may use the GPU.
fn mentor_server_args(model: &str, origin: &str, threads: usize, threads_batch: usize, on_gpu: bool) -> Vec<String> {
  let mut args: Vec<String> = [
    // Loopback only, said rather than left to llama.cpp's default: nothing on another computer may reach the mentor
    // (SECURITY.md), and a default can change between releases.
    "--host", "127.0.0.1",
    // Port 0: the operating system picks a free one, and the server says which in its "listening on" line, which
    // watch_sidecar_events reads (mentor::listening_port). Never a fixed port another program could hold first.
    "--port", "0",
    "-m", model,
    // Context window = prompt (+ RAG passages) + the mentor's answer. 2048 left little room
    // once a longer answer (max_tokens=1024 in useMentor) met a RAG-heavy prompt; 4096 gives
    // headroom so the answer is never truncated by the window. Cheap KV cache for a 4B model
    // on a capable tier (the only tier the mentor runs on), well within the model's trained
    // context.
    "-c", "4096",
    "--embedding",
    // No thinking: the mentor shows only the answer, so a model that reasons first (Gemma 4's template does, under
    // llama.cpp) made the learner wait for text nobody sees, about 1,800 characters an answer (measured 2026-10-21).
    "--reasoning", "off",
    // No web page of its own: the mentor panel is the only way in.
    "--no-webui",
  ]
  .iter()
  .map(|a| a.to_string())
  .collect();
  // What the model itself needs (mentor/model.rs): its own chat template where the embedded one cannot load, and the
  // arguments that hold it in its tier's memory. Nothing for a model that needs neither.
  args.extend(mentor::chat_template_args(std::path::Path::new(model)));
  args.extend(mentor::memory_args(std::path::Path::new(model)));
  // Two thread counts, measured on an 8-core, 16-thread Ryzen (2026-10-21): writing the answer is limited by memory
  // speed, not threads (about 14 to 20 tokens a second at 4, 8 or 16), while reading the prompt scales with them. A
  // 1,949-token prompt took 24.3 s on the 4 threads this used to fix and 12.8 s with 16 reading it; the answer took
  // the same either way. So writing uses about one thread per core, and reading the prompt every hardware thread.
  args.extend(["--threads".into(), threads.to_string(), "--threads-batch".into(), threads_batch.to_string()]);
  // The Windows and Linux servers are llama.cpp's Vulkan builds (macOS's uses Metal): they put the model on the
  // graphics card when there is one, sized to its free memory, and on the processor when there is none. Measured
  // 2026-10-21 with the shipped 4B: an RTX 4070 SUPER wrote about 120 tokens a second against 14 to 20 on the
  // processor, the GB10 44 against 18. After a failed start on the GPU it runs on the processor (watch_sidecar_events).
  if !on_gpu {
    args.extend(["--device".into(), "none".into()]);
  }
  // Only the app's own pages may read its answers: a page open in a browser on this computer is refused by CORS, and
  // without this launch's key by the server itself.
  args.extend(mentor::cors_args(origin));
  args
}

fn spawn_mentor_sidecar(app: &tauri::AppHandle, model: &std::path::Path, lib_path_str: &str) {
  log::info!("Resolved model file: {:?}", model);
  // Reap any llama-server a prior crash / force-killed dev run orphaned, before we start another.
  mentor::reclaim_stale_sidecar(app);
  let sidecar = match app.shell().sidecar("llama-server") {
    Ok(s) => s,
    Err(e) => {
      log::warn!("Error locating llama-server sidecar resource: {}", e);
      return;
    }
  };

  // The GPU unless the server failed to start there this session (watch_sidecar_events).
  let on_gpu = !SIDECAR_GPU_FAILED.load(std::sync::atomic::Ordering::SeqCst);
  let (threads, threads_batch) = sidecar_threads(std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4));
  // The model's own chat template is written beside it before the server reads it.
  mentor::ensure_chat_template(model);
  let args = mentor_server_args(model.to_str().unwrap_or(""), &mentor::app_origin(app), threads, threads_batch, on_gpu);
  // The key is this launch's (mentor::server_key), in the server's environment rather than on its command line.
  let mut sidecar_with_args = sidecar.args(args).env(mentor::API_KEY_ENV, mentor::server_key());

  if !lib_path_str.is_empty() {
    sidecar_with_args = sidecar_with_args
      .env("LD_LIBRARY_PATH", lib_path_str)
      .env("DYLD_LIBRARY_PATH", lib_path_str)
      .env("PATH", lib_path_str);
  }
  // llama.cpp's Windows build loads its CPU code as separate libraries (ggml-cpu-*.dll), looked for beside the
  // executable and in the working folder, not on PATH. The bundle puts them in `bin/` while the server itself is
  // installed beside the app, so it found none ("no backends are loaded") and exited: the mentor never ran on
  // Windows (measured 2026-10-21). It starts in the folder that holds them.
  if let Some(dir) = sidecar_backend_dir(app) {
    sidecar_with_args = sidecar_with_args.current_dir(dir);
  }

  mentor::status::set_attempted(true);
  match sidecar_with_args.spawn() {
    Ok((rx, child)) => {
      // Hand the child to managed state so it is reaped on exit rather than orphaned
      // (see SidecarChild). Store before draining events — a fast early exit still leaves
      // a handle whose kill() is a harmless no-op.
      let sidecar_pid = child.pid();
      if let Some(state) = app.try_state::<SidecarChild>() {
        if let Ok(mut slot) = state.0.lock() {
          *slot = Some(child);
        }
      }
      // Record the PID so a crash that skips RunEvent::Exit can be cleaned up next launch, and on Windows end the
      // server with the app however the app ends.
      mentor::write_sidecar_pidfile(app, sidecar_pid);
      mentor::bind_sidecar_to_app(sidecar_pid);
      mentor::first_run::sidecar_started(on_gpu);
      log::info!("Spawned llama-server sidecar on a port the system picks ({}); watching for early exit.", if on_gpu { "GPU where present" } else { "processor only" });
      emit_mentor_status(app);
      watch_sidecar_events(app.clone(), rx, sidecar_pid, on_gpu, model.to_path_buf(), lib_path_str.to_string());
    }
    Err(e) => {
      log::warn!("Error spawning llama-server sidecar: {}", e);
      emit_mentor_status(app);
    }
  }
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
  // First, before anything could go online or crash: the learner's Work offline choice, and the crash report writer.
  let data = workspace::app_data_base(app.handle());
  offline::init(&data);
  crash::init(&data, &app.package_info().version.to_string());
  // Partial downloads an earlier run left behind (a failed or killed model or toolchain download): nothing reads them
  // again, and a model's can be gigabytes. In the background, off the start-up path; only old files the app names.
  {
    let data = data.clone();
    std::thread::spawn(move || {
      // Learner programs an earlier instance left running when it crashed or was killed (its reaper normally ends
      // them; this catches what it could not reach), found by that instance's token.
      let leftovers = sandbox::lifetime::record_and_sweep_previous(&data, mentor::sidecar::is_other_app_instance);
      if leftovers > 0 {
        log::warn!("Stopped {leftovers} learner process(es) an earlier run of the app left running.");
      }
      // Empty learner-run cgroup scopes a crashed or killed earlier instance left behind (Linux + user systemd).
      #[cfg(target_os = "linux")]
      let _ = sandbox::cgroup::sweep_empty_scopes();
      let removed = platform::sweep::sweep_app_data(&data);
      if !removed.is_empty() {
        log::info!("Removed {} leftover partial download(s) at start.", removed.len());
      }
    });
  }
  // Read out of the built binary by the release gate (flavor::BUILD_STAMP); logging it keeps it there.
  log::info!("{}", flavor::BUILD_STAMP);
  // Once at start, what confinement a learner's run gets on this host (on Linux without Landlock or bubblewrap, that
  // every run is refused), so a support log says it without a run having to fail first.
  match sandbox::sandbox_status() {
    sandbox::IsolationLevel::Unavailable | sandbox::IsolationLevel::LimitsOnly => {
      log::warn!("Sandbox: {}", sandbox::sandbox_status().as_str())
    }
    level => log::info!("Sandbox: {}", level.as_str()),
  }
  // No update check at start: the app goes online only when the learner asks, so "Journeyman sends
  // nothing on its own" stays true. In a build with the updater feature, Help > Check for Updates calls
  // updater::update_check. The release build has no such item.
  #[cfg(feature = "qa-bridge")]
  if let Err(e) = qa_bridge::maybe_start_bridge(app.handle()) {
    log::warn!("[qa-bridge] Failed to start QA bridge: {}", e);
  }

  // Every build keeps a log in the app's log folder (logs.rs): the file a learner sends with a problem report.
  app.handle().plugin(logs::plugin())?;

  // The menu bar, built from the table the webview's shortcut list reads (menu.rs).
  #[cfg(desktop)]
  app.set_menu(menu::build(app.handle())?)?;

  // The learner's own choice of mentor model, if they made one after a test (mentor/user_override.rs), before the
  // first-run record and the mentor's start read it.
  if let Ok(dir) = app.path().app_data_dir() {
    mentor::settings::MODEL_CHOICE.init(dir.clone());
    mentor::settings::USER_OVERRIDE.init(dir.clone());
    // Off on a fresh install; on for an install that already holds the model (mentor/enabled.rs).
    mentor::enabled::init(dir, mentor::installed_model_path(app.handle()).is_some());
  }
  record_first_run(app.handle());
  // The mentor's server is not started here: the app has not read the pack yet, and an edition without a mentor must
  // never start the model. The webview says which the open pack is (set_mentor_wanted) as soon as it knows, and a pack
  // with a mentor starts it then; with no pack open the shell has no mentor and nothing starts.


  Ok(())
}

/// Write this launch's first-run record (mentor/first_run.rs) from the probe, before the model server is started.
fn record_first_run(app: &tauri::AppHandle) {
  let Ok(dir) = app.path().app_data_dir() else { return };
  let device = mentor::probe_device();
  let model = mentor::mentor_model_for(
    mentor::budget_params(&device).interactive,
    if device.unified { 0.0 } else { device.vram_gb },
  );
  let present = mentor::installed_model_path(app).is_some();
  let record = mentor::first_run::build(&app.package_info().version.to_string(), device, model.file, present);
  mentor::first_run::begin(dir.join("diagnostics"), record);
}

/// Held while the model server is started or stopped on purpose, so a start and a stop never interleave.
static MENTOR_STARTING: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// What the open pack has said about a mentor: nothing yet (no pack open, or not yet read), no (manifest
/// `mentor: false`), or yes. The server is started only after a yes.
static MENTOR_WANTED: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(PACK_MENTOR_UNKNOWN);
const PACK_MENTOR_UNKNOWN: u8 = 0;
const PACK_MENTOR_NO: u8 = 1;
const PACK_MENTOR_YES: u8 = 2;
/// True while a mentor test runs (mentor_test.rs): the mentor's server is paused and is not started until it ends.
static MENTOR_TESTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// A start asked for during a test (a finished download, a pack that wants the mentor), made when the test ends.
static MENTOR_START_DEFERRED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The mentor may run: the reader has turned it on (mentor/enabled.rs; off on a fresh install) and the open pack
/// wants one (it is not an edition without one).
pub(crate) fn mentor_wanted() -> bool {
  mentor::enabled::is_enabled() && pack_allows_mentor(MENTOR_WANTED.load(std::sync::atomic::Ordering::SeqCst))
}

/// Only a pack that said yes lets the model server start: not one that said no, and not the shell before any pack.
fn pack_allows_mentor(state: u8) -> bool {
  state == PACK_MENTOR_YES
}

/// What a pack's answer does to the model server, from what the app knew before it.
#[derive(Debug, PartialEq, Eq)]
enum MentorChange {
  /// Start it. `after_stop` when an edition without a mentor stopped it earlier, so its port may still be held a moment.
  Start { after_stop: bool },
  Stop,
  Nothing,
}

fn mentor_change(before: u8, wanted: bool) -> MentorChange {
  match (before, wanted) {
    (PACK_MENTOR_YES, true) => MentorChange::Nothing,
    (PACK_MENTOR_NO, true) => MentorChange::Start { after_stop: true },
    (_, true) => MentorChange::Start { after_stop: false },
    (_, false) => MentorChange::Stop,
  }
}

/// Pause the mentor for a test: stop its server, if one is serving, and keep it stopped until
/// `resume_mentor_after_test`, so the test's model never shares the memory with the mentor's. True when one was
/// serving.
pub(crate) fn pause_mentor_for_test(app: &tauri::AppHandle) -> bool {
  let _held = MENTOR_STARTING.lock().unwrap_or_else(|e| e.into_inner());
  MENTOR_TESTING.store(true, std::sync::atomic::Ordering::SeqCst);
  let running = app
    .try_state::<SidecarChild>()
    .is_some_and(|state| state.0.lock().map(|slot| slot.is_some()).unwrap_or(false));
  if running {
    stop_mentor_sidecar(app);
    // Gone, not only told to go: its memory is free once its port is.
    wait_for_mentor_port_free();
  }
  running
}

/// The test is over: the mentor starts again if it was serving before the test or a start was asked for during it.
pub(crate) fn resume_mentor_after_test(app: &tauri::AppHandle, was_serving: bool) {
  MENTOR_TESTING.store(false, std::sync::atomic::Ordering::SeqCst);
  let deferred = MENTOR_START_DEFERRED.swap(false, std::sync::atomic::Ordering::SeqCst);
  if was_serving || deferred {
    start_mentor_if_ready(app);
  }
}

/// The open pack wants a mentor, or does not. The first pack to want one starts the model server, if the device runs
/// a local model; nothing starts it before (setup_app). An edition without one stops a server a pack before it
/// started, so nothing generative runs while it is open, and a pack with one after it starts it again. Under the start
/// lock, so a start under way cannot leave a server running after the pack said no.
#[tauri::command(async)]
fn set_mentor_wanted(app: tauri::AppHandle, wanted: bool) {
  mentor::first_run::pack_mentor(wanted);
  let now = if wanted { PACK_MENTOR_YES } else { PACK_MENTOR_NO };
  let before = MENTOR_WANTED.swap(now, std::sync::atomic::Ordering::SeqCst);
  match mentor_change(before, wanted) {
    MentorChange::Start { after_stop } => {
      if after_stop {
        wait_for_mentor_port_free();
      }
      start_mentor_if_ready(&app);
    }
    MentorChange::Stop => {
      let _held = MENTOR_STARTING.lock().unwrap_or_else(|e| e.into_inner());
      stop_mentor_sidecar(&app);
    }
    MentorChange::Nothing => {}
  }
}

/// Whether the reader has turned the mentor on. Off on a fresh install.
#[tauri::command]
fn get_mentor_enabled() -> bool {
  mentor::enabled::is_enabled()
}

/// The reader turns the mentor on or off. On starts the model server if a model is installed (the download stays a
/// separate, explicit step); off stops it. The choice is saved and applies at the next launch too.
#[tauri::command(async)]
fn set_mentor_enabled(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
  mentor::enabled::set(enabled)?;
  if enabled {
    start_mentor_if_ready(&app);
  } else {
    let _held = MENTOR_STARTING.lock().unwrap_or_else(|e| e.into_inner());
    stop_mentor_sidecar(&app);
  }
  Ok(())
}

/// Start the mentor's model server when it can run and is not running: the open pack wants a mentor, the device tier
/// allows a local model, a model is installed, and no server of ours is up. Called when a pack says it wants a mentor,
/// and again when a model download completes, so a model downloaded in this session is served at once; before, nothing
/// started it until the app was restarted, and the mentor kept offering the download it had just finished.
pub(crate) fn start_mentor_if_ready(app: &tauri::AppHandle) {
  let _one_at_a_time = MENTOR_STARTING.lock().unwrap_or_else(|e| e.into_inner());
  if MENTOR_TESTING.load(std::sync::atomic::Ordering::SeqCst) {
    log::info!("A mentor test is running: the mentor starts when it ends.");
    MENTOR_START_DEFERRED.store(true, std::sync::atomic::Ordering::SeqCst);
    return;
  }
  if !mentor_wanted() {
    log::info!("The mentor is off, or no open pack wants one: the local model is not started.");
    return;
  }
  // The floor tier runs no local model, even when one was downloaded earlier: the device is left to the learner's work.
  if !mentor::local_model_allowed() {
    log::info!("Floor device tier: the local mentor model is not started.");
    return;
  }
  let running = app
    .try_state::<SidecarChild>()
    .is_some_and(|state| state.0.lock().map(|slot| slot.is_some()).unwrap_or(false));
  if running {
    return;
  }
  // Same resolver the presence check uses, so the sidecar serves EXACTLY what the UI reports as
  // present — including a model an earlier version downloaded under a now-retired catalog name.
  match mentor::installed_model_path(app) {
    Some(model) => spawn_mentor_sidecar(app, &model, &build_library_paths(app)),
    None => {
      log::info!("No local model found at JOURNEYMAN_MODEL_PATH or inside app data directory.");
      log::info!("Tutor app will run in model-less offline fallback mode gracefully.");
    }
  }
}

// When the event loop exits (Cmd-Q, window close, app quit): stop the learner's programs, servers and debugger
// session, then the mentor sidecar, so nothing the app started outlives it. A crash or a SIGKILL never gets here: the
// reaper (sandbox/lifetime.rs) ends the learner's processes then, the Windows job ends the cage and the sidecar, and
// the next launch reclaims the sidecar by its pidfile and sweeps learner processes by the instance's token.
fn on_app_exit(app_handle: &tauri::AppHandle) {
  execution::stop_learner_processes_for_exit(Some(&workspace::app_data_base(app_handle)));
  mentor_test::stop_for_exit();
  stop_mentor_sidecar(app_handle);
}

/// Stop the mentor sidecar this app started, if any, and drop its pidfile.
fn stop_mentor_sidecar(app_handle: &tauri::AppHandle) {
  if let Some(state) = app_handle.try_state::<SidecarChild>() {
    if let Ok(mut slot) = state.0.lock() {
      if let Some(child) = slot.take() {
        let pid = child.pid();
        match child.kill() {
          Ok(()) => log::info!("Reaped mentor sidecar (pid {pid}) on exit."),
          Err(e) => log::warn!("Failed to reap mentor sidecar (pid {pid}): {e}"),
        }
        mentor::release_sidecar(pid);
      }
    }
  }
  // No server, no port: the webview stops sending to it at once.
  mentor::clear_server_port();
  // Stopped on purpose, so what follows is a start (or a stop) and not a server that died.
  mentor::status::set_attempted(false);
  // Graceful path cleaned up; drop the pidfile so next launch does not chase a dead PID.
  mentor::remove_sidecar_pidfile(app_handle);
  emit_mentor_status(app_handle);
}

/// Serve the model `installed_model_path` resolves now: after this device's model is downloaded, a sidecar still
/// serving the one an earlier version installed is stopped and started again on the new file, so the learner gets it
/// without restarting the app.
pub(crate) fn restart_mentor(app: &tauri::AppHandle) {
  stop_mentor_sidecar(app);
  wait_for_mentor_port_free();
  start_mentor_if_ready(app);
}

/// The mentor's status now (mentor/status.rs), from the handle of the server this app started, the port it reported,
/// the model on disk, a download under way and whether llama-server is still where the app expects it.
pub(crate) fn current_mentor_status(app: &tauri::AppHandle) -> mentor::status::MentorStatus {
  let running = app
    .try_state::<SidecarChild>()
    .is_some_and(|state| state.0.lock().map(|slot| slot.is_some()).unwrap_or(false));
  let server_path = mentor::status::expected_server_path();
  mentor::status::derive(&mentor::status::Facts {
    downloading: mentor::status::downloading(),
    model: mentor::serving_model(app.clone()),
    running,
    port: mentor::server_port(),
    attempted: mentor::status::attempted(),
    wanted: mentor::local_model_allowed()
      && MENTOR_WANTED.load(std::sync::atomic::Ordering::SeqCst) != PACK_MENTOR_NO
      && !MENTOR_TESTING.load(std::sync::atomic::Ordering::SeqCst),
    server_file_exists: server_path.exists(),
    server_path: server_path.to_string_lossy().into_owned(),
  })
}

/// Tell the webview the mentor's status, at every transition (a start, the port, an exit, a stop, download progress).
pub(crate) fn emit_mentor_status(app: &tauri::AppHandle) {
  use tauri::Emitter;
  let _ = app.emit(mentor::status::STATUS_EVENT, current_mentor_status(app));
}

/// The mentor's status, for a window that opens after the transition happened.
#[tauri::command]
fn mentor_status(app: tauri::AppHandle) -> mentor::status::MentorStatus {
  current_mentor_status(&app)
}

/// Start the mentor's server again: the "Try again" of a stopped mentor. The file and the model are looked for anew, so
/// a llama-server restored from quarantine is found.
#[tauri::command(async)]
fn mentor_restart(app: tauri::AppHandle) {
  restart_mentor(&app);
}

/// A killed server lets go of its port a moment later, and its memory with it. Waits for the port of the server stopped
/// last to be free, so what follows (a test's model, the next server) does not share memory with it.
fn wait_for_mentor_port_free() {
  let Some(port) = mentor::stopped_port() else { return };
  let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
  while std::time::Instant::now() < deadline
    && std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(200)).is_ok()
  {
    std::thread::sleep(std::time::Duration::from_millis(200));
  }
}

macro_rules! generate_app_handler {
  () => {
    tauri::generate_handler![
      logs::reveal_log_folder,
      offline::get_work_offline,
      offline::set_work_offline,
      crash::record_window_crash,
      crash::crash_report_offer,
      crash::crash_report_answered,
      crash::crash_reports_list,
      crash::crash_reports_delete,
      crash::reveal_crash_reports,
      mentor::mentor_will_serve,
      mentor::serving_model,
      mentor_status,
      mentor_restart,
      mentor::mentor_server_key,
      mentor::mentor_model_file,
      mentor::mentor_model_choices,
      mentor::choose_mentor_model,
      mentor::open_model_docs,
      mentor::model_upgrade,
      mentor::first_run::first_run_record,
      mentor::first_run::record_first_answer_speed,
      mentor::provenance::mark_ai_text,
      mentor::provenance::detect_ai_text,
      mentor::watermark::watermark_bias,
      mentor::readiness_snapshot,
      mentor::write_readiness_profile,
      mentor::start_model_download,
      mentor::cancel_model_download,
      mentor_test::mentor_test_estimate,
      mentor_test::start_mentor_test,
      mentor_test::cancel_mentor_test,
      mentor_test::use_tested_model_as_mentor,
      mentor_test::mentor_override,
      mentor_test::clear_mentor_override,
      set_mentor_wanted,
      get_mentor_enabled,
      set_mentor_enabled,
      workspace::init_workspace,
      workspace::read_workspace_file,
      workspace::write_workspace_file,
      workspace::list_workspace_files,
      workspace::create_workspace_file,
      workspace::append_workspace_file,
      workspace::save_last_run,
      workspace::rename_workspace_file,
      workspace::delete_workspace_file,
      workspace::clear_workspace_data,
      workspace::app_data_folder,
      ledger::ledger_state,
      ledger::ledger_append,
      ledger::ledger_adopt,
      ledger::ledger_replace_lineages,
      ledger::ledger_clear,
      ledger::witness_key::witness_public_key,
      ledger::witness_key::witness_sign,
      mentor::mentor_server_port,
      records::records_load_all,
      platform::quarantine::recovery_notices,
      records::records_put,
      records::records_adopt,
      records::records_clear,
      records::snapshots::snapshot_put,
      records::snapshots::snapshot_get,
      records::snapshots::snapshots_clear,
      workspace::create_workspace_dir,
      execution::run_cargo_command,
      execution::run_toolchain,
      execution::tool_version,
      execution::toolchain_origin,
      execution::serve_workspace,
      execution::serve_stop,
      execution::serve_status,
      workspace::materialize_files,
      workspace::rollback::rollback_stage,
      workspace::rollback::rollback_commit,
      workspace::rollback::rollback_discard,
      workspace::rollback::rollback_latest,
      workspace::rollback::rollback_restore,
      qa_build,
      workspace::take_workspace_notice,
      execution::run_interactive,
      execution::interactive_input,
      execution::interactive_eof,
      execution::interactive_stop,
      mentor::resolve_capabilities,
      mentor::embed_texts,
      mentor::embed_query,
      mentor::embedder_identity,
      sandbox::network_filters_status,
      sandbox::network_filters_notice,
      sandbox::network_filters_notice_answered,
      sandbox::install_network_filters,
      flows::flow_graph,
      flows::flow_advance,
      // The step debugger: lldb-dap cannot attach to a process under the App Sandbox.
      #[cfg(not(feature = "app-store"))]
      execution::check_debugger_available,
      #[cfg(not(feature = "app-store"))]
      execution::start_debug_session,
      #[cfg(not(feature = "app-store"))]
      #[cfg(not(feature = "app-store"))]
      execution::debug_continue,
      #[cfg(not(feature = "app-store"))]
      execution::debug_step_over,
      #[cfg(not(feature = "app-store"))]
      execution::debug_step_into,
      #[cfg(not(feature = "app-store"))]
      execution::debug_step_out,
      #[cfg(not(feature = "app-store"))]
      execution::debug_stack_trace,
      #[cfg(not(feature = "app-store"))]
      execution::debug_scopes,
      #[cfg(not(feature = "app-store"))]
      execution::debug_variables,
      #[cfg(not(feature = "app-store"))]
      execution::stop_debug_session,
      workspace::list_workspace_dir,
      workspace::create_workspace_dir_cwd,
      workspace::touch_workspace_file,
      workspace::cat_workspace_file,
      workspace::mv_workspace_file,
      workspace::rm_workspace_file,
      execution::run_workspace_executable,
      execution::run_workspace_executable_direct,
      toolchain::check_mac_readiness,
      // The store build shows how to install the Command Line Tools instead of running the installer.
      #[cfg(not(feature = "app-store"))]
      toolchain::install_mac_clt,
      // Not even the inert stubs in the store build: the webview treats a missing command as "inactive".
      #[cfg(not(feature = "app-store"))]
      qa_bridge::qa_bridge_is_active,
      #[cfg(not(feature = "app-store"))]
      qa_bridge::qa_bridge_push_state,
      #[cfg(not(feature = "app-store"))]
      qa_bridge::qa_bridge_respond_action,
      #[cfg(not(feature = "app-store"))]
      qa_bridge::qa_bridge_emit_event,
      pack::install_pack_from_file,
      pack::previous_pack_version,
      pack::rollback_pack,
      pack::remove::pack_size,
      pack::remove::remove_pack,
      pack::seed::seed_bundled_packs,
      pack::update::check_pack_update,
      pack::update::install_pack_update,
      // Downloads a toolchain, which is executable code: never in the Mac App Store build (App Store Review
      // Guideline 2.5.2). That build carries its toolchains inside the app.
      #[cfg(not(feature = "app-store"))]
      toolchain::fetch_pack_toolchain,
      toolchain::validate_host_rust,
      toolchain::set_toolchain_preference,
      // Paid packs are the `paid-packs` feature, which the release build leaves out. Gumroad licensing is the direct
      // build's storefront and the store build buys through Apple.
      #[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
      pack::activate_pack_online,
      #[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
      pack::activate_pack_offline,
      #[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
      pack::get_pack_activation,
      #[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
      pack::pack_sold_separately,
      #[cfg(all(feature = "paid-packs", feature = "app-store"))]
      pack::store_purchase,
      workspace::workspace_root_status,
      #[cfg(desktop)]
      menu::menu_sync,
      #[cfg(feature = "app-store")]
      workspace::choose_workspace_root,
      #[cfg(feature = "updater")]
      updater::update_check,
      #[cfg(feature = "updater")]
      updater::update_install
    ]
  };
}

/// A second launch was refused: show the window of the instance that is running, restored if it was minimized.
#[cfg(any(target_os = "macos", windows, target_os = "linux"))]
fn bring_forward(app: &tauri::AppHandle) {
  let window = app.get_webview_window("main").or_else(|| app.webview_windows().into_values().next());
  if let Some(window) = window {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // Before anything else, so before the first webview: with no GPU render node WebKit's compositor draws on the
  // processor, and a blinking caret then costs a quarter of a core at rest (platform/render.rs).
  #[cfg(target_os = "linux")]
  platform::render::prefer_cpu_compositing_without_gpu();
  // Next, while the process is still one thread and small: the reaper that ends learners' programs when the app ends,
  // however it ends (sandbox/lifetime.rs).
  sandbox::lifetime::start();
  // Cap each run's aggregate memory and process count in a cgroup where the host has user systemd (Linux); off until
  // now so the unit tests do not create a scope per spawned helper.
  #[cfg(target_os = "linux")]
  sandbox::cgroup::enable();
  let builder = tauri::Builder::default();
  // One Journeyman per user: a second launch exits, and the first comes forward. Two instances shared the app data
  // folder, the ledger's lock (in-process only) and the mentor's pidfile, and the second's start-up reclaim killed the
  // first's live model server. Registered first, as the plugin requires, so a second launch exits before anything of
  // its own starts.
  #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
  let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| bring_forward(app)));
  let builder = builder
    .plugin(tauri_plugin_shell::init())
    .plugin(tauri_plugin_dialog::init())
    .manage(SidecarChild::default())
    // Installed packs (<app data>/packs) are served read-only to the loader as jmpack://localhost/...
    .register_uri_scheme_protocol(pack::serve::PACK_SCHEME, pack::serve::serve_installed_pack);
  // On Windows the Browser tab's pages come through the cage (local_page.rs): Windows keeps the webview off a
  // caged server's loopback. Each fetch starts a caged process, so it runs off the webview's thread.
  #[cfg(windows)]
  let builder = builder.register_asynchronous_uri_scheme_protocol(local_page::LOCAL_PAGE_SCHEME, |ctx, request, responder| {
    let app = ctx.app_handle().clone();
    std::thread::spawn(move || responder.respond(local_page::serve(&app, &request)));
  });
  // The direct download's self-updater (feature `updater`, never with `app-store`).
  #[cfg(feature = "updater")]
  let builder = builder.plugin(updater::plugin());
  let builder = builder
    .invoke_handler(generate_app_handler!())
    .setup(setup_app);
  #[cfg(desktop)]
  let builder = builder.on_menu_event(menu::on_event);
  builder
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      if let tauri::RunEvent::Exit = event {
        on_app_exit(app_handle);
      }
    });
}


#[cfg(test)]
mod sidecar_thread_tests {
  /// One writing thread per core (2 to 8), every hardware thread for reading the prompt (see spawn_mentor_sidecar).
  #[test]
  fn the_model_server_writes_on_the_cores_and_reads_on_every_thread() {
    assert_eq!(super::sidecar_threads(16), (8, 16));
    assert_eq!(super::sidecar_threads(8), (4, 8));
    assert_eq!(super::sidecar_threads(64), (8, 64));
    assert_eq!(super::sidecar_threads(1), (2, 2));
  }

  /// The folder the model server runs in (and loads backend libraries from on Windows) is the app's own; a path
  /// relative to the launch folder is a development convenience only (November 2026 review, E1).
  #[test]
  fn a_release_build_never_looks_for_the_servers_libraries_relative_to_where_it_was_launched() {
    // Under the temp folder so the paths are absolute on every platform (`/app` has no drive letter on Windows).
    let res = Some(std::env::temp_dir().join("app/resources"));
    let exe = Some(std::env::temp_dir().join("app/bin"));
    for dir in super::backend_dir_candidates(res.clone(), exe.clone(), false) {
      assert!(dir.is_absolute(), "{}", dir.display());
    }
    assert!(super::backend_dir_candidates(res, exe, true).iter().any(|d| d.is_relative()), "a development run keeps its source-tree folder");
  }

  /// OLMo 3 7B is served with Ai2's chat template (the embedded one fails to load) and no prompt cache; every model, the
  /// catalogue's or not, is served in one slot with a bounded prompt cache and unloaded after five idle minutes, with
  /// `--reasoning off`. These flags are what keep the server's memory bounded (the shipped llama-server's defaults are
  /// a cache of 8,192 MiB and an automatic slot count): a test that fails if one of them is dropped.
  #[test]
  fn the_mentor_server_gets_the_olmo_template_and_every_model_gets_bounded_memory_and_idle_unloading() {
    let dir = std::path::Path::new("/data");
    let olmo = super::mentor_server_args(&dir.join("Olmo-3-7B-Instruct-Q4_K_M.gguf").to_string_lossy(), "tauri://localhost", 4, 8, true);
    let joined = olmo.join(" ");
    let template = dir.join("olmo-3-7b-instruct.chat-template.jinja");
    assert!(joined.contains(&format!("--chat-template-file {}", template.display())), "{joined}");
    assert!(joined.contains("--parallel 1 --cache-ram 0") && joined.contains("--reasoning off"), "{joined}");
    for other in ["Qwen3-4B-Instruct-2507-Q4_K_M.gguf", "gemma-4-31B_q4_0-it.gguf", "model.gguf", "something-else.gguf"] {
      let joined = super::mentor_server_args(&dir.join(other).to_string_lossy(), "tauri://localhost", 4, 8, true).join(" ");
      assert!(!joined.contains("--chat-template-file"), "{other}: {joined}");
      assert!(joined.contains("--parallel 1") && joined.contains("--cache-ram 512"), "{other}: {joined}");
      assert!(joined.contains("--reasoning off"));
    }
    for model in ["Olmo-3-7B-Instruct-Q4_K_M.gguf", "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", "gemma-4-31B_q4_0-it.gguf", "model.gguf"] {
      let joined = super::mentor_server_args(&dir.join(model).to_string_lossy(), "tauri://localhost", 4, 8, false).join(" ");
      assert!(joined.contains("--sleep-idle-seconds 300"), "{model}: {joined}");
    }
  }

  /// The mentor's server answers only the app: this launch's key goes to it in its environment, never on its command
  /// line, and CORS allows one origin, the app's own, never llama.cpp's default `*`.
  #[test]
  fn the_mentor_server_wants_this_launchs_key_and_allows_only_the_apps_origin() {
    let key = crate::mentor::server_key();
    assert_eq!(key.len(), 64);
    assert!(key.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(crate::mentor::server_key(), key, "one key for the whole launch");
    assert_eq!(crate::mentor::API_KEY_ENV, "LLAMA_API_KEY", "the variable llama-server reads its key from");

    for on_gpu in [true, false] {
      let args = super::mentor_server_args("m.gguf", "tauri://localhost", 4, 8, on_gpu);
      let joined = args.join(" ");
      assert!(!args.iter().any(|a| a.contains('*')), "no wildcard: {joined}");
      assert!(!joined.contains(key), "the key is never on the command line: {joined}");
      assert!(!joined.contains("--api-key"), "{joined}");
      for want in ["--host 127.0.0.1", "--port 0", "--cors-origins tauri://localhost", "--cors-headers Authorization,Content-Type", "--no-cors-credentials"] {
        assert!(joined.contains(want), "{want} in {joined}");
      }
      let origins = args.iter().position(|a| a == "--cors-origins").map(|i| &args[i + 1]).unwrap();
      assert!(!origins.contains(','), "one origin: b10268 echoes a list verbatim, which no browser accepts");
    }

    // The spawn hands the server that key.
    let source = include_str!("lib.rs");
    let spawn = &source[source.find("fn spawn_mentor_sidecar(").unwrap()..];
    let spawn = &spawn[..spawn.find("\n}\n").unwrap()];
    assert!(spawn.contains(".env(mentor::API_KEY_ENV, mentor::server_key())"), "spawn_mentor_sidecar must pass the key");
    assert!(spawn.contains("mentor_server_args("), "spawn_mentor_sidecar must use mentor_server_args");
  }

  #[test]
  fn the_apps_origin_is_read_from_its_page_address() {
    let origin = |u: &str| crate::mentor::origin_of(&tauri::Url::parse(u).unwrap());
    assert_eq!(origin("tauri://localhost/index.html").as_deref(), Some("tauri://localhost"));
    assert_eq!(origin("http://tauri.localhost/").as_deref(), Some("http://tauri.localhost"));
    assert_eq!(origin("http://localhost:5173/lesson?x=1").as_deref(), Some("http://localhost:5173"));
    assert!(!crate::mentor::DEFAULT_APP_ORIGIN.contains('*'));
  }

  /// An edition without a mentor (`mentor: false`) never starts the model. Nothing starts it at launch, before the
  /// pack is read; the pack's no is a stop, never a start; and after it no other path (a finished download, the end of
  /// a mentor test) may start one, since each goes through start_mentor_if_ready and its pack check.
  #[test]
  fn a_pack_without_a_mentor_never_starts_the_model() {
    use super::{mentor_change, pack_allows_mentor, MentorChange, PACK_MENTOR_NO, PACK_MENTOR_UNKNOWN, PACK_MENTOR_YES};
    let source = include_str!("lib.rs");
    let setup = &source[source.find("fn setup_app(").unwrap()..];
    let setup = &setup[..setup.find("\n}\n").unwrap()];
    assert!(!setup.contains("start_mentor_if_ready(") && !setup.contains("spawn_mentor_sidecar("), "setup_app starts no model server");
    let gate = &source[source.find("pub(crate) fn start_mentor_if_ready(").unwrap()..];
    let gate = &gate[..gate.find("spawn_mentor_sidecar(").unwrap()];
    assert!(gate.contains("if !mentor_wanted() {"), "start_mentor_if_ready checks the pack before it spawns");

    // Launch: no pack has answered, so nothing may start.
    assert!(!pack_allows_mentor(PACK_MENTOR_UNKNOWN));
    // The pack says no, at launch or after a pack that said yes: a stop, and no start after it.
    assert_eq!(mentor_change(PACK_MENTOR_UNKNOWN, false), MentorChange::Stop);
    assert_eq!(mentor_change(PACK_MENTOR_YES, false), MentorChange::Stop);
    assert_eq!(mentor_change(PACK_MENTOR_NO, false), MentorChange::Stop);
    assert!(!pack_allows_mentor(PACK_MENTOR_NO));

    // A pack with a mentor starts it as soon as it is known, and only once.
    assert_eq!(mentor_change(PACK_MENTOR_UNKNOWN, true), MentorChange::Start { after_stop: false });
    assert_eq!(mentor_change(PACK_MENTOR_NO, true), MentorChange::Start { after_stop: true });
    assert_eq!(mentor_change(PACK_MENTOR_YES, true), MentorChange::Nothing);
    assert!(pack_allows_mentor(PACK_MENTOR_YES));
  }

  /// A fresh install starts with the mentor off: the start gate asks the reader's choice (mentor/enabled.rs) as well as
  /// the pack, and nothing is enabled before the choice is read.
  #[test]
  fn the_mentor_starts_only_when_the_reader_turned_it_on() {
    let source = include_str!("lib.rs");
    let wanted = &source[source.find("pub(crate) fn mentor_wanted(").unwrap()..];
    let wanted = &wanted[..wanted.find("\n}\n").unwrap()];
    assert!(wanted.contains("mentor::enabled::is_enabled()"), "mentor_wanted reads the reader's choice");
    assert!(!crate::mentor::enabled::is_enabled(), "nothing is on before the choice is read");
    assert!(!crate::mentor::enabled::initial(None, false), "a fresh install is off");
  }
}
